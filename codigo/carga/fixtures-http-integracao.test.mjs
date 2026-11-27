import test from 'node:test';
import assert from 'node:assert/strict';
import { makeFixture, createFixture, cleanupFixture } from './fixtures-http-integracao.mjs';

function mockClient() {
  const calls = [];
  return { calls, async query(sql, args = []) { calls.push({ sql, args }); return { rows: sql.startsWith('SELECT') ? [{ sessoes: 0, usuarios: 0, salas: 0, usuario_exato: 0, sessao_exata: 0 }] : [], rowCount: sql.startsWith('DELETE') ? 1 : 0 }; } };
}
test('fixtures geram salas, sessão persistente e IDs exclusivos', () => {
  const a = makeFixture(), b = makeFixture();
  assert.notEqual(a.runId, b.runId);
  assert.equal(new Set(a.rooms.map(r => r.id)).size, 3);
  assert.ok(a.rooms.every(r => r.nome.includes(a.runId)));
  assert.match(a.matricula, /^\d{15}$/);
  assert.notEqual(a.token, a.tokenHash);
});
test('criação é transacional e verifica supervisor antes do commit', async () => {
  const fixture = makeFixture(), client = mockClient();
  let checks = 0;
  await createFixture(client, fixture, () => checks++);
  assert.equal(checks, 2);
  assert.deepEqual(client.calls.map(x => x.sql.split(/\s+/)[0]), ['BEGIN', 'SELECT', 'INSERT', 'INSERT', 'INSERT', 'INSERT', 'INSERT', 'COMMIT']);
  assert.ok(!JSON.stringify(client.calls).includes(fixture.token));
});
test('perda do supervisor antes do commit provoca rollback', async () => {
  const client = mockClient();
  let checks = 0;
  await assert.rejects(createFixture(client, makeFixture(), () => { if (++checks === 2) throw new Error('supervisor encerrado'); }));
  assert.equal(client.calls.at(-1).sql, 'ROLLBACK');
});
test('limpeza só usa IDs e marcadores da execução e é idempotente', async () => {
  const fixture = makeFixture(), client = mockClient();
  await cleanupFixture(client, fixture, () => {});
  const deletes = client.calls.filter(x => x.sql.startsWith('DELETE'));
  assert.equal(deletes.length, 5);
  assert.deepEqual(deletes[0].args, [fixture.sessionId, fixture.userId, fixture.tokenHash]);
  assert.deepEqual(deletes.at(-1).args, [fixture.userId, fixture.nome, fixture.email]);
  const empty = { query: async sql => ({ rowCount: 0, rows: sql.startsWith('SELECT') ? [{ sessoes: 0, usuarios: 0, salas: 0 }] : [] }) };
  await cleanupFixture(empty, fixture, () => {});
});
