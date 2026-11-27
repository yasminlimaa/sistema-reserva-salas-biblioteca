import assert from 'node:assert/strict';
import test from 'node:test';
import { dispatchOne } from '../outbox.js';

function fixture() {
  const calls = [];
  const client = { async query(sql) { calls.push(sql); if (sql.includes('SELECT e.event_id')) return { rows: [{ event_id: 'id', payload: { event_id: 'id' } }] }; return { rows: [] }; }, release() { calls.push('RELEASE'); } };
  return { calls, pool: { async connect() { return client; } } };
}

test('falha publica retry e só informa causa após commit sem mudar resultado', async () => {
  const { pool, calls } = fixture();
  const original = Object.assign(new Error('erro fictício'), { code: 'ECONNREFUSED' });
  let observed;
  const result = await dispatchOne(pool, { async publish() { throw original; } }, 'id', { onPublishError(error) { assert.equal(calls.at(-1), 'COMMIT'); observed = error; } });
  assert.deepEqual(result, { event_id: 'id', publicado: false });
  assert.equal(observed, original);
  assert.ok(calls.some(sql => sql.includes('tentativas = tentativas + 1')));
  assert.equal(calls.at(-1), 'RELEASE');
});

test('observador falho não altera o resultado após commit', async () => {
  const { pool } = fixture();
  const result = await dispatchOne(pool, { async publish() { throw new Error('falha'); } }, 'id', { onPublishError() { throw new Error('observador'); } });
  assert.equal(result.publicado, false);
});

test('sucesso registra publicação sem notificar erro', async () => {
  const { pool, calls } = fixture();
  let called = false;
  const result = await dispatchOne(pool, { async publish() {} }, 'id', { onPublishError() { called = true; } });
  assert.equal(result.publicado, true);
  assert.equal(called, false);
  assert.ok(calls.some(sql => sql.includes('publicada_em = now()')));
});
