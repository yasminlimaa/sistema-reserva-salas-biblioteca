import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { startWorker } from '../integration/worker-process.mjs';

const script = fileURLToPath(new URL('../integration/fixtures/synthetic-worker.mjs', import.meta.url));
function start(mode, timeoutMs = 2000) {
  return startWorker(script, { env: { ...process.env, SYNTHETIC_MODE: mode }, timeoutMs });
}

test('controlador espera prontidão, confirmação e saída sem sinal', { timeout: 5000 }, async () => {
  const worker = start('normal'); await worker.ready();
  assert.deepEqual(await worker.shutdown(), { status: 'gracioso', code: 0, signal: null });
});

test('shutdown durante inicialização recebe confirmação após recursos', { timeout: 5000 }, async () => {
  const worker = start('init');
  assert.deepEqual(await worker.shutdown(), { status: 'gracioso', code: 0, signal: null });
});

test('timeout e encerramento forçado são resultados distintos', { timeout: 5000 }, async () => {
  const worker = start('hang', 250); await worker.ready();
  assert.equal((await worker.shutdown()).status, 'timeout');
  assert.equal((await worker.force()).status, 'forcado');
});

test('confirmação de falha não é considerada graciosa', { timeout: 5000 }, async () => {
  const worker = start('fail'); await worker.ready();
  assert.deepEqual(await worker.shutdown(), { status: 'incompleto', code: 1, signal: null });
});
