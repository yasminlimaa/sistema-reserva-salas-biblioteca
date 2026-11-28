import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { integrationAdminConfig } from '../backend/integration-admin-config.mjs';
import { createPool } from '../backend/notificacoes/db.js';

// Não há entrada CLI: operações são chamadas pelo supervisor que controla os três filhos.
export function makeFixture() {
  const runId = randomUUID();
  const token = randomBytes(32).toString('hex');
  const userId = randomUUID(), sessionId = randomUUID();
  const rooms = Array.from({ length: 3 }, (_, index) => ({ id: randomUUID(), nome: `CARGA_HTTP_${runId}_${index + 1}` }));
  const matricula = String(BigInt(`0x${randomBytes(6).toString('hex')}`)).padStart(15, '0').slice(-15);
  return { runId, userId, sessionId, token, tokenHash: createHash('sha256').update(token).digest('hex'), rooms, matricula,
    nome: `CARGA_HTTP_${runId}`, email: `${runId}@discente.ufma.br`, inicio: '2088-01-01T00:00:00.000Z', fim: '2088-01-01T01:00:00.000Z' };
}

export async function withAdmin(env, operation) {
  const cfg = integrationAdminConfig(env);
  const pool = createPool({ DATABASE_URL: cfg.databaseUrl, PG_CA_CERT_PATH: cfg.caPath });
  let client;
  try {
    client = await pool.connect();
    const stream = client.connection?.stream;
    if (stream?.remoteAddress !== '127.0.0.1' || stream?.remotePort !== 55432) throw new Error('SOCKET_ADMIN_INVALIDO');
    const { rows: [identity] } = await client.query('SELECT current_user AS usuario,current_database() AS banco,s.ssl FROM pg_stat_ssl s WHERE s.pid=pg_backend_pid()');
    if (identity?.usuario !== 'postgres' || identity.banco !== 'postgres' || identity.ssl !== true) throw new Error('IDENTIDADE_ADMIN_INVALIDA');
    return await operation(client);
  } finally { client?.release(); await pool.end(); }
}

export async function createFixture(client, fixture, assertLive) {
  assertLive();
  await client.query('BEGIN');
  try {
    const { rows: [existing] } = await client.query(`SELECT
      (SELECT count(*)::int FROM usuarios.usuarios WHERE usuario_id=$1) AS usuarios,
      (SELECT count(*)::int FROM usuarios.sessoes WHERE sessao_id=$2) AS sessoes,
      (SELECT count(*)::int FROM salas.salas WHERE sala_id=ANY($3::uuid[])) AS salas,
      (SELECT count(*)::int FROM usuarios.usuarios WHERE usuario_id=$1 AND nome=$4 AND email=$5 AND perfil='discente' AND ativo) AS usuario_exato,
      (SELECT count(*)::int FROM usuarios.sessoes WHERE sessao_id=$2 AND usuario_id=$1 AND token_sha256=$6 AND revogada_em IS NULL AND expira_em>now()) AS sessao_exata`,
    [fixture.userId, fixture.sessionId, fixture.rooms.map(room => room.id), fixture.nome, fixture.email, fixture.tokenHash]);
    if (!existing) throw new Error('VERIFICACAO_FIXTURE_INVALIDA');
    if (existing.usuarios || existing.sessoes || existing.salas) {
      const { rows: rooms } = await client.query('SELECT sala_id,nome,ativa FROM salas.salas WHERE sala_id=ANY($1::uuid[])', [fixture.rooms.map(room => room.id)]);
      const exactRooms = rooms.length === fixture.rooms.length && fixture.rooms.every(room => rooms.some(row => row.sala_id === room.id && row.nome === room.nome && row.ativa));
      if (existing.usuario_exato !== 1 || existing.sessao_exata !== 1 || !exactRooms) throw new Error('FIXTURE_EXISTENTE_DIVERGENTE');
      assertLive(); await client.query('COMMIT'); return;
    }
    await client.query('INSERT INTO usuarios.usuarios (usuario_id,nome,email,matricula,unidade,perfil,senha_hash) VALUES ($1,$2,$3,$4,$5,$6,$7)', [fixture.userId, fixture.nome, fixture.email, fixture.matricula, 'Carga sintética', 'discente', 'login-desabilitado']);
    await client.query("INSERT INTO usuarios.sessoes (sessao_id,usuario_id,token_sha256,expira_em) VALUES ($1,$2,$3,now()+interval '1 day')", [fixture.sessionId, fixture.userId, fixture.tokenHash]);
    for (const room of fixture.rooms) await client.query('INSERT INTO salas.salas (sala_id,nome,capacidade,bloco) VALUES ($1,$2,$3,$4)', [room.id, room.nome, 6, 'Carga sintética']);
    assertLive();
    await client.query('COMMIT');
  } catch (error) { try { await client.query('ROLLBACK'); } catch {} throw error; }
}

export async function cleanupFixture(client, fixture, assertAuthorized) {
  assertAuthorized();
  await client.query('BEGIN');
  try {
    const session = await client.query('DELETE FROM usuarios.sessoes WHERE sessao_id=$1 AND usuario_id=$2 AND token_sha256=$3', [fixture.sessionId, fixture.userId, fixture.tokenHash]);
    for (const room of fixture.rooms) {
      const deleted = await client.query('DELETE FROM salas.salas WHERE sala_id=$1 AND nome=$2', [room.id, room.nome]);
      if (deleted.rowCount > 1) throw new Error('LIMPEZA_INCONSISTENTE');
    }
    const user = await client.query('DELETE FROM usuarios.usuarios WHERE usuario_id=$1 AND nome=$2 AND email=$3', [fixture.userId, fixture.nome, fixture.email]);
    if (session.rowCount > 1 || user.rowCount > 1) throw new Error('LIMPEZA_INCONSISTENTE');
    const { rows: [remaining] } = await client.query(`SELECT
      (SELECT count(*)::int FROM usuarios.sessoes WHERE sessao_id=$1) AS sessoes,
      (SELECT count(*)::int FROM usuarios.usuarios WHERE usuario_id=$2) AS usuarios,
      (SELECT count(*)::int FROM salas.salas WHERE sala_id=ANY($3::uuid[])) AS salas`, [fixture.sessionId, fixture.userId, fixture.rooms.map(room => room.id)]);
    if (!remaining || remaining.sessoes !== 0 || remaining.usuarios !== 0 || remaining.salas !== 0) throw new Error('RESIDUOS_OU_IDENTIDADE_DIVERGENTE');
    assertAuthorized();
    await client.query('COMMIT');
  } catch (error) { try { await client.query('ROLLBACK'); } catch {} throw error; }
}

export async function saveManifest(fixture) {
  const directory = fileURLToPath(new URL('../.carga-local/', import.meta.url));
  await mkdir(directory, { recursive: true });
  const path = join(directory, `http-fixture-${fixture.runId}.json`);
  const { token, ...safe } = fixture;
  await writeFile(path, `${JSON.stringify(safe, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  return path;
}
