import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { createPool } from '../db.js';
import { createDemoAdapter } from '../demo.js';
import { buildApp } from '../app.js';
import { hashPassword } from '../domain.js';
import { serviceConfig, verifyConnection } from '../../../carga/http-integracao-config.mjs';
import { withAdmin } from '../../../carga/fixtures-http-integracao.mjs';

// Uso explícito somente com variáveis INTEGRATION_* locais; não lê arquivos .env.
test('perfil persistido e revogação em PostgreSQL local com role restrita', async t => {
  const cfg = serviceConfig('usuarios', process.env);
  const runtime = createPool({ DATABASE_URL: cfg.database, PG_CA_CERT_PATH: cfg.ca });
  const tokens = () => randomBytes(32).toString('hex');
  const directory = createDemoAdapter({ DEMO_MODE: 'true', NODE_ENV: 'test', DEMO_TOKEN_DISCENTE_A: tokens(), DEMO_TOKEN_DISCENTE_D: tokens(), DEMO_TOKEN_FUNCIONARIO: tokens() });
  const app = buildApp({ pool: runtime, directory });
  const ids = [randomUUID(), randomUUID()];
  const inserted = [];
  const suffix = randomUUID();
  const users = [
    { id: ids[0], perfil: 'discente', email: `${suffix}@discente.ufma.br`, matricula: String(BigInt(`0x${randomBytes(6).toString('hex')}`)).padStart(15, '0').slice(-15) },
    { id: ids[1], perfil: 'funcionario', email: `${suffix}@ufma.br`, matricula: String(1000000 + randomBytes(4).readUInt32BE() % 9000000) },
  ];
  t.after(async () => {
    try {
      await withAdmin(process.env, async client => {
        await client.query('BEGIN');
        try {
          await client.query('DELETE FROM usuarios.sessoes WHERE usuario_id=ANY($1::uuid[])', [inserted.map(u => u.id)]);
          for (const u of inserted) await client.query('DELETE FROM usuarios.usuarios WHERE usuario_id=$1 AND email=$2', [u.id, u.email]);
          await client.query('COMMIT');
        } catch (e) { await client.query('ROLLBACK'); throw e; }
      });
    } finally { await app.close(); await runtime.end(); }
  });

  const client = await runtime.connect();
  try {
    const { rows: [identity] } = await client.query('SELECT current_user AS usuario,current_database() AS banco,s.ssl FROM pg_stat_ssl s WHERE s.pid=pg_backend_pid()');
    verifyConnection(client.connection?.stream, identity, cfg.roles);
    const { rows: [permissions] } = await client.query("SELECT has_table_privilege(current_user,'usuarios.usuarios','SELECT') AND has_table_privilege(current_user,'usuarios.usuarios','UPDATE') AS usuarios, has_table_privilege(current_user,'usuarios.sessoes','SELECT') AND has_table_privilege(current_user,'usuarios.sessoes','INSERT') AND has_table_privilege(current_user,'usuarios.sessoes','UPDATE') AS sessoes");
    assert(permissions.usuarios && permissions.sessoes, 'PERMISSOES_INSUFICIENTES');
  } finally { client.release(); }

  await withAdmin(process.env, async c => {
    for (const u of users) {
      await c.query('INSERT INTO usuarios.usuarios (usuario_id,nome,email,matricula,unidade,perfil,senha_hash) VALUES ($1,$2,$3,$4,$5,$6,$7)', [u.id, 'Pessoa Sintética', u.email, u.matricula, 'Unidade teste', u.perfil, hashPassword('senhaInicialTeste')]);
      inserted.push(u);
    }
  });
  for (const u of users) {
    const login = senha => app.inject({ method: 'POST', url: '/auth/login', payload: { email: u.email, perfil: u.perfil, senha } });
    const a = await login('senhaInicialTeste'), b = await login('senhaInicialTeste');
    assert.equal(a.statusCode, 200); assert.equal(b.statusCode, 200);
    const token = a.json().token, other = b.json().token;
    const headers = { authorization: `Bearer ${token}` };
    const update = await app.inject({ method: 'PATCH', url: '/auth/me', headers, payload: { nome: 'Perfil Atualizado', telefone: '(98) 98888-7777' } });
    assert.equal(update.statusCode, 200); assert.equal(update.json().senha_hash, undefined);
    const me = await app.inject({ url: '/auth/me', headers });
    assert.equal(me.json().nome, 'Perfil Atualizado'); assert.equal(me.json().telefone, '98988887777');
    assert.equal((await app.inject({ method: 'PATCH', url: '/auth/me', headers, payload: { perfil: 'funcionario' } })).statusCode, 400);
    assert.equal((await app.inject({ method: 'POST', url: '/auth/me/senha', headers, payload: { senha_atual: 'incorreta', nova_senha: 'novaSenhaTeste' } })).statusCode, 403);
    assert.equal((await app.inject({ method: 'POST', url: '/auth/me/senha', headers, payload: { senha_atual: 'senhaInicialTeste', nova_senha: 'novaSenhaTeste' } })).statusCode, 200);
    assert.equal((await app.inject({ url: '/auth/me', headers })).statusCode, 200);
    assert.equal((await app.inject({ url: '/auth/me', headers: { authorization: `Bearer ${other}` } })).statusCode, 401);
    assert.equal((await login('senhaInicialTeste')).statusCode, 401);
    assert.equal((await login('novaSenhaTeste')).statusCode, 200);
  }
});
