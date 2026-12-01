import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { criarPool } from '../db.js';
import { buildApp } from '../app.js';
import dns from 'node:dns';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

const url = process.env.PORTA_TEST_DATABASE_URL;
const caPath = process.env.PORTA_TEST_CA_CERT_PATH;
const disponivel = Boolean(url && caPath && process.env.PORTA_TEST_ISOLADO === 'true');

test('PostgreSQL isolado: TLS, role e permissões efetivas', { skip: !disponivel }, async (t) => {
  const pool = criarPool({ DATABASE_URL: url, PG_CA_CERT_PATH: caPath });
  t.after(() => pool.end());
  const { rows: [info] } = await pool.query(`SELECT current_user AS usuario, current_database() AS banco,
    (SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()) AS tls,
    has_schema_privilege(current_user,'acesso_porta','USAGE') AS uso,
    has_schema_privilege(current_user,'acesso_porta','CREATE') AS criar_schema,
    has_database_privilege(current_user,current_database(),'CREATE') AS criar_banco,
    has_table_privilege(current_user,'acesso_porta.leitores','SELECT') AS ler,
    has_column_privilege(current_user,'acesso_porta.leitores','credencial_hash','UPDATE') AS atualizar_hash,
    has_column_privilege(current_user,'acesso_porta.leitores','leitor_id','UPDATE') AS alterar_leitor,
    has_column_privilege(current_user,'acesso_porta.leitores','sala_id','UPDATE') AS alterar_sala,
    has_table_privilege(current_user,'acesso_porta.leitores','INSERT,DELETE,TRUNCATE,TRIGGER,REFERENCES') AS modificar_estrutura,
    has_table_privilege(current_user,(SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='reservas' AND c.relname='reservas'),'SELECT,INSERT,UPDATE,DELETE') AS reservas,
    (SELECT rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls FROM pg_roles WHERE rolname=current_user) AS admin`);
  assert.equal(info.usuario, 'acesso_porta_login');
  for (const chave of ['tls', 'uso', 'ler', 'atualizar_hash']) assert.equal(info[chave], true, chave);
  for (const chave of ['criar_schema', 'criar_banco', 'alterar_leitor', 'alterar_sala', 'modificar_estrutura', 'reservas', 'admin']) assert.equal(info[chave], false, chave);
  assert.ok(info.banco);
});

test('operações autorizadas e proibidas são verificadas no banco isolado', { skip: !disponivel }, async () => {
  const pool = criarPool({ DATABASE_URL: url, PG_CA_CERT_PATH: caPath });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    assert.equal((await client.query('SELECT leitor_id FROM acesso_porta.leitores WHERE leitor_id=1')).rowCount, 1);
    assert.equal((await client.query("SELECT codigo_hash FROM acesso_porta.pareamentos WHERE codigo_hash='fixture'")).rowCount, 1);
    assert.equal((await client.query("UPDATE acesso_porta.leitores SET credencial_hash='teste', revogado_em=now(), atualizado_em=now() WHERE leitor_id=1")).rowCount, 1);
    assert.equal((await client.query("UPDATE acesso_porta.pareamentos SET consumido_em=now() WHERE codigo_hash='fixture'")).rowCount, 1);
    for (const sql of [
      'UPDATE acesso_porta.leitores SET leitor_id=2 WHERE leitor_id=1',
      "UPDATE acesso_porta.leitores SET sala_id='20000000-0000-4000-8000-000000000002' WHERE leitor_id=1",
      'SELECT * FROM reservas.reservas',
      "INSERT INTO acesso_porta.leitores (leitor_id,sala_id) VALUES (2,'20000000-0000-4000-8000-000000000002')",
      'DELETE FROM acesso_porta.leitores WHERE leitor_id=1',
      'UPDATE acesso_porta.pareamentos SET leitor_id=1',
      "INSERT INTO acesso_porta.pareamentos (codigo_hash,leitor_id,expira_em) VALUES ('outro',1,now())",
      'DELETE FROM acesso_porta.pareamentos',
      'CREATE TABLE acesso_porta.nao_permitida (id integer)',
      'CREATE ROLE acesso_porta_teste_nao_permitido',
    ]) {
      await client.query('SAVEPOINT verificacao');
      await assert.rejects(client.query(sql), (error) => error.code === '42501', sql);
      await client.query('ROLLBACK TO SAVEPOINT verificacao');
    }
  } finally { await client.query('ROLLBACK'); client.release(); await pool.end(); }
});

test('PostgreSQL isolado: CA incorreta e hostname incorreto são recusados', { skip: !disponivel }, async () => {
  dns.setDefaultResultOrder('ipv4first');
  const errado = new URL(url); errado.hostname = 'localhost';
  for (const env of [{ DATABASE_URL: url, PG_CA_CERT_PATH: process.env.PORTA_TEST_CA_INCORRETA }, { DATABASE_URL: errado.toString(), PG_CA_CERT_PATH: caPath }]) {
    const pool = criarPool(env);
    try {
      await assert.rejects(pool.query('SELECT 1'), (error) => ['SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'ERR_TLS_CERT_ALTNAME_INVALID'].includes(error.code));
    } finally { await pool.end(); }
  }
});

test('PostgreSQL isolado recusa conexão sem TLS', { skip: !disponivel }, async () => {
  const pool = new pg.Pool({ connectionString: url, ssl: false, connectionTimeoutMillis: 5000 });
  try { await assert.rejects(pool.query('SELECT 1'), (error) => error.code === '28000'); }
  finally { await pool.end(); }
});

test('prontidão usa PostgreSQL real e encerramento fecha o pool', { skip: !disponivel }, async () => {
  const pool = criarPool({ DATABASE_URL: url, PG_CA_CERT_PATH: caPath });
  const app = buildApp({ persistencePool: pool });
  assert.equal((await app.inject({ url: '/ready' })).statusCode, 200);
  await app.close();
  await assert.rejects(pool.query('SELECT 1'));
  const indisponivel = buildApp({ persistencePool: { query: (...args) => pool.query(...args), end: async () => {} } });
  assert.equal((await indisponivel.inject({ url: '/ready' })).statusCode, 503);
  await indisponivel.close();
});

test('server.js inicia em modo deploy e responde prontidão com PostgreSQL real', { skip: !disponivel }, async () => {
  const listener = createServer();
  await new Promise((resolve, reject) => { listener.once('error', reject); listener.listen(0, '127.0.0.1', resolve); });
  const port = listener.address().port;
  await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  const env = { ...process.env, NODE_ENV: 'production', DEPLOY_MODE: 'true', PORT: String(port), DATABASE_URL: url, PG_CA_CERT_PATH: caPath,
    USUARIOS_API_URL: 'http://127.0.0.1:1', SALAS_API_URL: 'http://127.0.0.1:2', RESERVAS_API_URL: 'http://127.0.0.1:3',
    QR_SIGNING_SECRET: 'q'.repeat(64), PORTA_RESERVAS_TOKEN: 'r'.repeat(64), PORTA_SALAS_TOKEN: 's'.repeat(64), PORTA_TERMINAL_TOKEN: 't'.repeat(64) };
  const child = spawn(process.execPath, ['server.js'], { cwd: new URL('..', import.meta.url), env, stdio: 'ignore' });
  try {
    let status;
    for (let i = 0; i < 50; i++) {
      if (child.exitCode !== null) throw new Error(`Serviço encerrou antes de ficar pronto (${child.exitCode})`);
      try { status = (await fetch(`http://127.0.0.1:${port}/ready`)).status; if (status === 200) break; } catch { /* ainda iniciando */ }
      await sleep(100);
    }
    assert.equal(status, 200);
  } finally {
    if (child.exitCode === null) { child.kill(); await new Promise((resolve) => child.once('exit', resolve)); }
  }
});
