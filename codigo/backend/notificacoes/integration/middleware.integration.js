import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import amqp from 'amqplib';
import { createPool } from '../db.js';
import { createRepository } from '../repository.js';
import { buildApp } from '../app.js';
import { createDemoAdapter } from '../demo.js';
import { startConsumer, notificationQueue } from '../consumer.js';
import { createRepository as reservasRepository } from '../../reservas/repository.js';
import { createChavesClient } from '../../reservas/chaves-client.js';
import { dispatchOne } from '../../reservas/outbox.js';
import { createPublisher } from '../../reservas/messaging.js';

test('reserva/outbox → RabbitMQ → aviso persistente e API autorizada', { timeout: 60000 }, async () => {
  const env = parseEnv(await readFile('.env.demo', 'utf8'));
  const pool = createPool({ ...process.env, ...parseEnv(await readFile('.env.app', 'utf8')) });
  const reservasEnv = parseEnv(await readFile('../reservas/.env.app', 'utf8'));
  if (reservasEnv.PG_CA_CERT_PATH) reservasEnv.PG_CA_CERT_PATH = resolve('../reservas', reservasEnv.PG_CA_CERT_PATH);
  const reservas = createPool({ ...process.env, ...reservasEnv });
  const repository = reservasRepository(reservas);
  const blockCancellation = createChavesClient(parseEnv(await readFile('../reservas/.env.demo', 'utf8'))).blockCancellation;
  const publisher = createPublisher(env.AMQP_URL);
  const app = buildApp({ pool, directory: createDemoAdapter(env) });
  let consumer, reservation;
  const outcomes = [];
  async function waitFor(eventId, status) {
    const end = Date.now() + 15000;
    while (Date.now() < end) {
      if (outcomes.some(o => o.event_id === eventId && o.status === status)) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('Evento não observado no prazo');
  }
  async function event(type) {
    const { rows: [row] } = await reservas.query('SELECT event_id,payload FROM reservas.outbox WHERE reservation_id=$1 AND event_type=$2', [reservation.reserva_id, type]);
    await dispatchOne(reservas, publisher, row.event_id);
    return row;
  }
  try {
    const check = await amqp.connect(env.AMQP_URL);
    try {
      const ch = await check.createChannel();
      const queue = await ch.assertQueue(notificationQueue, { durable: true });
      assert.equal(queue.consumerCount, 0, 'Pare outros consumidores da fila antes do ensaio');
    } finally { await check.close(); }
    const start = new Date(Date.UTC(2080, 0, 1) + Math.floor(Math.random() * 1000000) * 60000);
    reservation = await repository.create({ sala_id: '20000000-0000-4000-8000-000000000001', inicio: start.toISOString(), fim: new Date(+start + 3600000).toISOString(),
      participante_ids: [1, 2, 3].map(n => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`) }, '10000000-0000-4000-8000-000000000001', randomUUID());
    // Publicar antes de iniciar o consumidor verifica recuperação de mensagem pendente.
    const confirmed = await event('reserva.confirmada');
    consumer = await startConsumer({ amqpUrl: env.AMQP_URL, repository: createRepository(pool), onEvent: outcome => outcomes.push(outcome) });
    await waitFor(confirmed.event_id, 'processado');
    await publisher.publish(confirmed.payload);
    await waitFor(confirmed.event_id, 'duplicado_ignorado');
    await repository.cancel(reservation.reserva_id, { id: reservation.responsavel_id, perfil: 'discente' }, randomUUID(), blockCancellation);
    const cancelled = await event('reserva.cancelada');
    await waitFor(cancelled.event_id, 'processado');
    const headers = { authorization: `Bearer ${env.DEMO_TOKEN_DISCENTE_A}` };
    const response = await app.inject({ method: 'GET', url: '/avisos?limite=100', headers });
    assert.equal(response.statusCode, 200);
    const notices = response.json().avisos.filter(n => n.reservation_id === reservation.reserva_id);
    assert.equal(notices.length, 2);
    const notice = notices.find(n => n.event_id === confirmed.event_id);
    const other = { authorization: `Bearer ${env.DEMO_TOKEN_DISCENTE_D}` };
    assert.equal((await app.inject({ method: 'GET', url: '/avisos?limite=100', headers: other })).json().avisos.some(n => n.event_id === confirmed.event_id), false);
    assert.equal((await app.inject({ method: 'POST', url: `/avisos/${notice.id}/leitura`, headers: other })).statusCode, 403);
    assert.equal((await app.inject({ method: 'POST', url: `/avisos/${notice.id}/leitura`, headers })).statusCode, 200);
    assert.equal((await pool.query('SELECT count(*)::int AS total FROM notificacoes.avisos WHERE event_id=$1', [confirmed.event_id])).rows[0].total, 1);
    console.log(JSON.stringify({ reservation_id: reservation.reserva_id, confirmacao: confirmed.event_id, cancelamento: cancelled.event_id, avisos: 2, duplicado_ignorado: true }));
  } finally {
    if (reservation) await repository.cancel(reservation.reserva_id, { id: reservation.responsavel_id, perfil: 'discente' }, randomUUID(), blockCancellation).catch(() => {});
    await consumer?.close();
    await publisher.close();
    await app.close();
    await Promise.all([pool.end(), reservas.end()]);
  }
});
