import test from 'node:test';
import assert from 'node:assert/strict';
import { scramVerifier, bootstrap } from './bootstrap-http-integracao.mjs';

const secret = 'a'.repeat(64);
const env = { BOOTSTRAP_SALAS_PASSWORD: secret, BOOTSTRAP_USUARIOS_PASSWORD: 'b'.repeat(64) };
const sources = { salas: ['001', '002', '003'].map(name => ({ name, sql: `SQL salas ${name}`, hashes: [`hash-${name}`] })), usuarios: ['001', '002', '003'].map(name => ({ name, sql: `SQL usuarios ${name}`, hashes: [`hash-${name}`] })) };
test('SCRAM é aleatório, tem formato válido e não contém a senha', () => {
  const a = scramVerifier(secret), b = scramVerifier(secret);
  assert.notEqual(a, b);
  assert.match(a, /^SCRAM-SHA-256\$4096:[A-Za-z0-9+/]+=*\$[A-Za-z0-9+/]+=*:[A-Za-z0-9+/]+=*$/);
  assert.doesNotMatch(a, new RegExp(secret));
  assert.throws(() => scramVerifier('curta'));
});
test('aplica migrations em transação e cria apenas roles ausentes sem expor senha', async () => {
  const calls = [];
  const client = { async query(sql) { calls.push(sql); if (sql.includes('FROM pg_roles')) return { rows: [] }; if (sql.includes('to_regclass')) return { rows: [{ principal: false, sessoes: false }] }; if (sql.includes('SELECT sha256')) return { rows: [] }; return { rows: [] }; } };
  assert.deepEqual(await bootstrap(client, env, sources), ['salas_app', 'usuarios_app_local']);
  assert.equal(calls[0], 'BEGIN');
  assert.equal(calls.at(-1), 'COMMIT');
  assert.equal(calls.filter(sql => sql.includes('SQL salas') || sql.includes('SQL usuarios')).length, 6);
  assert.doesNotMatch(calls.join('\n'), /a{64}|b{64}|reservas_app/);
});
test('não altera role preexistente quando falta registro da migration e faz rollback', async () => {
  const calls = [];
  const client = { async query(sql) { calls.push(sql); if (sql.includes('FROM pg_roles')) return { rows: [{ rolname: 'salas_app', rolcanlogin: true }] }; if (sql.includes('to_regclass')) return { rows: [{ principal: false, sessoes: false }] }; if (sql.includes('SELECT sha256')) return { rows: [] }; return { rows: [] }; } };
  await assert.rejects(bootstrap(client, env, sources), /ROLE_EXISTE_MIGRACAO_NAO_REGISTRADA/);
  assert.equal(calls.at(-1), 'ROLLBACK');
  assert.ok(!calls.some(sql => sql.startsWith('ALTER ROLE')));
});
