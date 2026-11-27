import assert from 'node:assert/strict';
import test from 'node:test';
import { createDiagnostics, runInstrumented } from '../integration/diagnostics.js';
import { isolatedConnect } from '../integration/isolation.js';

function fixture() {
  const records = [];
  const diagnostic = createDiagnostics({ env: {
    INTEGRATION_ADMIN_DATABASE_URL: 'postgresql://postgres:senha%40privada@127.0.0.1:55432/postgres',
    INTEGRATION_AMQP_URL: 'amqp://usuario:amqpsegredo@127.0.0.1:5672/teste',
    DEMO_TOKEN: 'token-privado',
  }, write: line => records.push(JSON.parse(line)) });
  return { diagnostic, records };
}

test('registra etapa, IDs e erro PostgreSQL com stack sanitizada', async () => {
  const { diagnostic, records } = fixture();
  const error = new Error('senha@privada postgresql://postgres:senha%40privada@127.0.0.1:55432/postgres token-privado');
  error.code = '28P01';
  error.stack = `Error: ${error.message}\n    at teste (arquivo.js:42:3)`;
  await assert.rejects(runInstrumented(diagnostic, async () => {
    diagnostic.identifiers({ execucao_id: 'run', reserva_id: 'id-sintetico' });
    diagnostic.stage('Conexão com PostgreSQL de Reservas');
    throw error;
  }, async () => {}), e => e.code === '28P01' && e.stack.includes('arquivo.js:42:3'));
  const record = records.find(r => r.tipo === 'falha_principal');
  assert.equal(record.etapa, 'Conexão com PostgreSQL de Reservas');
  assert.equal(record.identificadores.reserva_id, 'id-sintetico');
  assert.equal(record.nome, 'Error');
  assert.equal(record.codigo, '28P01');
  assert.doesNotMatch(JSON.stringify(records), /senha@privada|senha%40privada|token-privado|postgresql:\/\//);
});

test('preserva e sanitiza a causa AMQP e etapa do publicador', () => {
  const { diagnostic, records } = fixture();
  const cause = Object.assign(new TypeError('falha com amqpsegredo'), { code: 'ECONNREFUSED' });
  cause.stack = 'TypeError: amqpsegredo\n    at origem.js:12:4';
  const error = Object.assign(new Error('publicação falhou', { cause }), { stage: 'conexao' });
  diagnostic.error('falha_principal', error);
  const record = records[0];
  assert.equal(record.etapa_publicacao, 'conexao');
  assert.equal(record.causa.nome, 'TypeError');
  assert.equal(record.causa.codigo, 'ECONNREFUSED');
  assert.match(record.causa.stack, /origem\.js:12:4/);
  assert.doesNotMatch(JSON.stringify(record), /amqpsegredo/);
});

test('preserva falha RabbitMQ principal e registra falha independente de limpeza', async () => {
  const { diagnostic, records } = fixture();
  const main = Object.assign(new Error('falha amqp://usuario:amqpsegredo@127.0.0.1:5672/teste'), { code: 'ECONNREFUSED' });
  const cleanup = Object.assign(new Error('Authorization: Bearer token-privado'), { code: '42501' });
  await assert.rejects(runInstrumented(diagnostic, async () => {
    diagnostic.stage('Conexão com RabbitMQ'); throw main;
  }, async () => { diagnostic.stage('Limpeza dos registros sintéticos'); throw cleanup; }), e => e.code === 'ECONNREFUSED');
  const failures = records.filter(r => r.tipo.startsWith('falha_'));
  assert.deepEqual(failures.map(r => [r.tipo, r.etapa, r.codigo]), [
    ['falha_principal', 'Conexão com RabbitMQ', 'ECONNREFUSED'],
    ['falha_limpeza', 'Limpeza dos registros sintéticos', '42501'],
  ]);
  assert.doesNotMatch(JSON.stringify(records), /amqpsegredo|token-privado|amqp:\/\//);
});

test('falha apenas na limpeza é propagada e identificadores acumulam', async () => {
  const { diagnostic, records } = fixture();
  await assert.rejects(runInstrumented(diagnostic, async () => {
    diagnostic.identifiers({ execucao_id: 'e', sala_id: 's', participantes: ['p'], correlation_id: 'c', filas: ['f'] });
    diagnostic.identifiers({ reserva_id: 'r', event_id: 'v' });
  }, async () => { diagnostic.stage('Limpeza dos registros sintéticos'); throw new Error('limpeza falhou'); }), /limpeza falhou/);
  assert.deepEqual(records.find(r => r.tipo === 'falha_limpeza').identificadores,
    { execucao_id: 'e', sala_id: 's', participantes: ['p'], correlation_id: 'c', filas: ['f'], reserva_id: 'r', event_id: 'v' });
});

test('adaptador identifica conexão, topologia e publicação usando canal simulado', async () => {
  const stages = [];
  const channel = { assertExchange() {}, assertQueue() {}, bindQueue() {}, publish() {} };
  const connect = isolatedConnect(async () => ({ createChannel: async () => channel }), undefined, stage => stages.push(stage));
  const wrapped = await (await connect()).createChannel();
  wrapped.assertExchange('reservas.eventos', 'topic', {});
  wrapped.assertQueue('notificacoes.reservas', {});
  wrapped.bindQueue('notificacoes.reservas', 'reservas.eventos', 'reserva.confirmada');
  wrapped.publish('reservas.eventos', 'reserva.confirmada', Buffer.from('{}'));
  assert.deepEqual(stages, ['Conexão com RabbitMQ', 'Preparação da topologia isolada', 'Preparação da topologia isolada', 'Preparação da topologia isolada', 'Publicação AMQP']);
});
