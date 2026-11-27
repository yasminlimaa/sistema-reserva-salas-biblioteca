import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate as nextTurn } from 'node:timers/promises';
import amqp from 'amqplib';
import { startConsumer } from '../consumer.js';

function fixture() {
  const connection = new EventEmitter(), channel = new EventEmitter();
  const state = { ack: 0, closed: 0, cancelled: 0, returned: 0 };
  connection.connection = { stream: { destroy() { state.closed++; state.returned++; } } };
  connection.createConfirmChannel = async () => channel;
  connection.close = async () => { state.closed++; if (!state.ack) state.returned++; };
  channel.assertExchange = channel.assertQueue = channel.bindQueue = channel.prefetch = async () => {};
  channel.consume = async (_q, cb) => { state.deliver = cb; return { consumerTag: 'tag' }; };
  channel.cancel = async () => { state.cancelled++; };
  channel.ack = () => { state.ack++; };
  return { connection, state };
}

test('cancelamento impede novas entregas e aguarda transação antes de ACK e fechamento', async t => {
  const { connection, state } = fixture();
  t.mock.method(amqp, 'connect', async () => connection);
  let commit;
  const consumer = await startConsumer({ amqpUrl: 'amqp://ficticio', repository: { recordEvent: () => new Promise(resolve => { commit = resolve; }) } });
  state.deliver({ content: Buffer.from('{}'), properties: {} });
  const close = consumer.close();
  await nextTurn();
  assert.equal(state.cancelled, 1); assert.equal(state.ack, 0); assert.equal(state.closed, 0);
  commit({ duplicado: false, aviso: { event_id: 'e', aviso_id: 'a' } });
  await close;
  assert.equal(state.ack, 1); assert.equal(state.closed, 1);
  await consumer.close(); assert.equal(state.closed, 1);
});

test('timeout fecha conexão e impede ACK tardio; mensagem sem ACK fica para reentrega', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { connection, state } = fixture();
  t.mock.method(amqp, 'connect', async () => connection);
  let commit;
  const consumer = await startConsumer({ amqpUrl: 'amqp://ficticio', repository: { recordEvent: () => new Promise(resolve => { commit = resolve; }) } });
  state.deliver({ content: Buffer.from('{}'), properties: {} });
  const rejected = assert.rejects(consumer.close(), /TIMEOUT_DRENAGEM/);
  await nextTurn(); t.mock.timers.tick(10000); await rejected;
  assert.equal(state.returned, 1); assert.equal(state.ack, 0);
  commit({ duplicado: false, aviso: { event_id: 'e', aviso_id: 'a' } });
  await nextTurn(); assert.equal(state.ack, 0);
});

test('falha no fechamento é reportada e transporte é destruído', async t => {
  const { connection, state } = fixture();
  connection.close = async () => { throw new Error('FECHAMENTO_FALHOU'); };
  t.mock.method(amqp, 'connect', async () => connection);
  const consumer = await startConsumer({ amqpUrl: 'amqp://ficticio', repository: {} });
  await assert.rejects(consumer.close(), /FECHAMENTO_FALHOU/);
  assert.equal(state.closed, 1);
});

test('falha ao cancelar fecha a conexão sem ACK para permitir reentrega', async t => {
  const { connection, state } = fixture();
  const create = connection.createConfirmChannel;
  connection.createConfirmChannel = async () => {
    const channel = await create();
    channel.cancel = async () => { throw new Error('CANCELAMENTO_FALHOU'); };
    return channel;
  };
  t.mock.method(amqp, 'connect', async () => connection);
  const consumer = await startConsumer({ amqpUrl: 'amqp://ficticio', repository: {} });
  await assert.rejects(consumer.close(), /CANCELAMENTO_FALHOU/);
  assert.equal(state.ack, 0); assert.equal(state.returned, 1);
});

test('shutdown durante inicialização evita registrar consumidor', async t => {
  const { connection, state } = fixture();
  t.mock.method(amqp, 'connect', async () => connection);
  const consumer = await startConsumer({ amqpUrl: 'amqp://ficticio', repository: {}, shouldStop: () => true });
  assert.equal(state.deliver, undefined);
  await consumer.close();
  assert.equal(state.cancelled, 0);
});
