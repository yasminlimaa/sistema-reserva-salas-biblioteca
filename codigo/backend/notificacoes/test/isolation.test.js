import test from 'node:test';
import assert from 'node:assert/strict';
import { config, isolatedConnect, validateUrl } from '../integration/isolation.js';

const env = {
  INTEGRATION_RESERVAS_DATABASE_URL: 'postgresql://reservas_app:segredo@127.0.0.1:55432/postgres',
  INTEGRATION_NOTIFICACOES_DATABASE_URL: 'postgresql://notificacoes_app:segredo@127.0.0.1:55432/postgres',
  INTEGRATION_ADMIN_DATABASE_URL: 'postgresql://postgres:segredo@127.0.0.1:55432/postgres',
  INTEGRATION_AMQP_URL: 'amqp://biblioteca_integracao:segredo@127.0.0.1:5672/biblioteca-integracao-local',
};

test('aceita apenas destinos e identidades explícitos autorizados', () => {
  assert.equal(config(env).amqp, env.INTEGRATION_AMQP_URL);
  for (const value of [
    env.INTEGRATION_AMQP_URL.replace('127.0.0.1', 'localhost'),
    env.INTEGRATION_AMQP_URL.replace('127.0.0.1', '127.1'),
    env.INTEGRATION_AMQP_URL.replace('5672', '5673'),
    env.INTEGRATION_AMQP_URL.replace('biblioteca-integracao-local', '%2F'),
    env.INTEGRATION_AMQP_URL.replace('biblioteca-integracao-local', 'outro'),
    env.INTEGRATION_AMQP_URL + '?host=externo',
    env.INTEGRATION_AMQP_URL.replace('biblioteca_integracao', 'biblioteca'),
    env.INTEGRATION_AMQP_URL.replace('biblioteca_integracao:', ':'),
    'não é uma URL',
    'amqp://teste:segredo@externo:5672/biblioteca-integracao-local',
  ]) assert.throws(() => validateUrl(value, 'AMQP'), e => !e.message.includes('segredo'));
  for (const value of [
    env.INTEGRATION_RESERVAS_DATABASE_URL.replace('55432', '5432'),
    env.INTEGRATION_RESERVAS_DATABASE_URL.replace('127.0.0.1', 'externo'),
    env.INTEGRATION_RESERVAS_DATABASE_URL + '?host=externo',
    env.INTEGRATION_RESERVAS_DATABASE_URL.replace('/postgres', '/outro'),
    env.INTEGRATION_RESERVAS_DATABASE_URL.replace('reservas_app', 'postgres'),
  ]) assert.throws(() => validateUrl(value, 'RESERVAS'), e => !e.message.includes('segredo'));
  assert.throws(() => config({ ...env, INTEGRATION_ADMIN_DATABASE_URL: '' }));
});

test('cada execução mapeia topologia fixa para nomes distintos e sem purge', async () => {
  const calls = [];
  const channel = { assertQueue: (...args) => calls.push(args), bindQueue: (...args) => calls.push(args) };
  const connect = async () => ({ createChannel: async () => channel });
  const first = await (await isolatedConnect(connect)()).createChannel();
  const second = await (await isolatedConnect(connect)()).createChannel();
  first.assertQueue('notificacoes.reservas', { durable: true });
  first.bindQueue('notificacoes.reservas', 'reservas.eventos', 'reserva.confirmada');
  second.assertQueue('notificacoes.reservas', { durable: true });
  assert.notEqual(calls[0][0], calls[2][0]);
  assert.equal(calls[0][0], calls[1][0]);
  assert.match(calls[1][1], /^ensaio\./);
  assert.equal(calls[0][1].arguments['x-expires'], 60000);
});

test('encaminhamento instrumentado não chama recursivamente o adaptador', async () => {
  const calls = [];
  const channel = { sendToQueue: (...args) => calls.push(args) };
  const wrapped = await (await isolatedConnect(async () => ({ createChannel: async () => channel }))()).createChannel();
  const original = wrapped.sendToQueue.bind(wrapped);
  wrapped.sendToQueue = (...args) => original(...args);
  wrapped.sendToQueue('notificacoes.reservas', Buffer.from('x'));
  assert.equal(calls.length, 1);
  assert.match(calls[0][0], /^ensaio\./);
});
