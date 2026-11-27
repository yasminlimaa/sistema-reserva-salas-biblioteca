import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createWorkerLifecycle } from '../../worker-lifecycle.mjs';

function fixture() {
  const proc = new EventEmitter();
  proc.connected = true; proc.messages = [];
  proc.send = value => { proc.messages.push(value); };
  proc.disconnect = () => { proc.connected = false; };
  return proc;
}

test('shutdown na inicialização é idempotente e impede prontidão', async () => {
  const proc = fixture(), lifecycle = createWorkerLifecycle(proc);
  proc.emit('message', { type: 'integration_shutdown' });
  proc.emit('message', { type: 'integration_shutdown' });
  proc.emit('SIGTERM');
  await lifecycle.stopped;
  assert.equal(lifecycle.requested, true);
  lifecycle.ready(); assert.deepEqual(proc.messages, []);
  lifecycle.complete(true); lifecycle.complete(true);
  assert.deepEqual(proc.messages, [{ type: 'worker_shutdown_complete', ok: true }]);
});

test('confirmação só é enviada após concluir publicação e fechar recursos simulados', async () => {
  const proc = fixture(), lifecycle = createWorkerLifecycle(proc);
  let finishPublication, finishClose;
  const publication = new Promise(resolve => { finishPublication = resolve; });
  const closure = new Promise(resolve => { finishClose = resolve; });
  const job = (async () => { await publication; await closure; lifecycle.complete(true); })();
  proc.emit('message', { type: 'integration_shutdown' });
  assert.deepEqual(proc.messages, []);
  finishPublication(); await Promise.resolve(); assert.deepEqual(proc.messages, []);
  finishClose(); await job;
  assert.deepEqual(proc.messages, [{ type: 'worker_shutdown_complete', ok: true }]);
});
