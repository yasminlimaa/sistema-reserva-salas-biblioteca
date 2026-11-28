import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import amqp from 'amqplib';
import { createPool } from '../db.js';
import { createRepository } from '../repository.js';
import { startConsumer } from '../consumer.js';
import { createRepository as reservasRepository } from '../../reservas/repository.js';
import { dispatchOne } from '../../reservas/outbox.js';
import { createPublisher } from '../../reservas/messaging.js';
import { config, isolatedConnect } from './isolation.js';
import { createDiagnostics, runInstrumented } from './diagnostics.js';

test('reserva/outbox → broker → aviso persistente e deduplicado', { timeout: 60000 }, async t => {
  const diagnostic = createDiagnostics({ env: process.env });
  const runId = randomUUID(), roomId = randomUUID(), correlationId = randomUUID();
  const participants = [randomUUID(), randomUUID(), randomUUID()];
  diagnostic.identifiers({ execucao_id: runId, sala_id: roomId, participantes: participants, correlation_id: correlationId,
    filas: [`ensaio.${runId}.notificacoes.reservas`, `ensaio.${runId}.notificacoes.reservas.erros`] });
  let cfg, admin, pool, reservas, publisher, consumer, reservation;
  let publicationStage = 'Publicação do evento';
  const outcomes = [];
  async function waitFor(eventId, status) {
    const end = Date.now() + 15000;
    while (Date.now() < end) {
      if (outcomes.some(o => o.event_id === eventId && o.status === status)) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('Evento não observado no prazo');
  }
  await runInstrumented(diagnostic, async () => {
    diagnostic.stage('Validação das configurações');
    cfg = config(process.env);
    const reservasAmqp = createRequire(new URL('../../reservas/messaging.js', import.meta.url))('amqplib');
    const onStage = stage => diagnostic.stage(stage === 'Publicação AMQP' ? publicationStage : stage);
    t.mock.method(amqp, 'connect', isolatedConnect(amqp.connect.bind(amqp), runId, onStage));
    if (reservasAmqp !== amqp) t.mock.method(reservasAmqp, 'connect', isolatedConnect(reservasAmqp.connect.bind(reservasAmqp), runId, onStage));
    const options = url => ({ DATABASE_URL: url, PG_CA_CERT_PATH: cfg.ca });
    admin = createPool(options(cfg.admin));
    pool = createPool(options(cfg.notificacoes));
    reservas = createPool(options(cfg.reservas));
    const repository = reservasRepository(reservas);
    publisher = createPublisher(cfg.amqp);
    diagnostic.stage('Conexão com PostgreSQL de Reservas');
    await reservas.query('SELECT 1');
    diagnostic.stage('Conexão com PostgreSQL de Notificações');
    await pool.query('SELECT 1');
    diagnostic.stage('Criação da reserva sintética');
    const start = new Date(Date.UTC(2080, 0, 1));
    reservation = await repository.create({ sala_id: roomId, inicio: start.toISOString(), fim: new Date(+start + 3600000).toISOString(), participante_ids: participants }, participants[0], correlationId);
    diagnostic.identifiers({ reserva_id: reservation.reserva_id });
    diagnostic.stage('Verificação da outbox');
    const { rows: [event] } = await reservas.query('SELECT event_id,payload FROM reservas.outbox WHERE reservation_id=$1 AND event_type=$2', [reservation.reserva_id, 'reserva.confirmada']);
    assert.ok(event);
    diagnostic.identifiers({ event_id: event.event_id });
    diagnostic.stage('Publicação do evento');
    let publicationError;
    const dispatched = await dispatchOne(reservas, publisher, event.event_id, { onPublishError: error => { publicationError = error; } });
    if (!dispatched?.publicado && publicationError) throw publicationError;
    assert.equal(dispatched?.publicado, true);
    diagnostic.stage('Consumo da mensagem');
    consumer = await startConsumer({ amqpUrl: cfg.amqp, repository: createRepository(pool), onEvent: o => outcomes.push(o) });
    diagnostic.stage('Consumo da mensagem');
    await waitFor(event.event_id, 'processado');
    diagnostic.stage('Persistência do aviso');
    assert.equal((await pool.query('SELECT count(*)::int AS total FROM notificacoes.avisos WHERE event_id=$1', [event.event_id])).rows[0].total, 1);
    diagnostic.stage('Republicação do mesmo evento');
    publicationStage = 'Republicação do mesmo evento';
    await publisher.publish(event.payload);
    diagnostic.stage('Verificação da deduplicação');
    await waitFor(event.event_id, 'duplicado_ignorado');
    assert.equal((await pool.query('SELECT count(*)::int AS total FROM notificacoes.avisos WHERE event_id=$1', [event.event_id])).rows[0].total, 1);
    diagnostic.stage('Verificação final da outbox');
    const { rows: [finalEvent] } = await reservas.query('SELECT publicada_em,tentativas,falhou_em FROM reservas.outbox WHERE event_id=$1', [event.event_id]);
    assert.ok(finalEvent?.publicada_em);
    assert.equal(finalEvent.falhou_em, null);
    diagnostic.log({ tipo: 'resultado', outbox_publicada: true, tentativas: finalEvent.tentativas, avisos: 1 });
  }, async () => {
    let cleanupFailure, cleanupStage;
    try {
      diagnostic.stage('Fechamento das conexões');
      await consumer?.close();
      await publisher?.close();
      diagnostic.stage('Limpeza dos registros sintéticos');
      if (reservation) {
        const client = await admin.connect();
        try {
          await client.query('BEGIN');
          await client.query('DELETE FROM notificacoes.avisos WHERE reservation_id=$1', [reservation.reserva_id]);
          await client.query('DELETE FROM reservas.outbox WHERE reservation_id=$1', [reservation.reserva_id]);
          await client.query('DELETE FROM reservas.reserva_participantes WHERE reserva_id=$1', [reservation.reserva_id]);
          await client.query('DELETE FROM reservas.reservas WHERE reserva_id=$1', [reservation.reserva_id]);
          await client.query('COMMIT');
        } catch (error) {
          try { await client.query('ROLLBACK'); }
          catch (rollbackError) { diagnostic.error('falha_rollback_limpeza', rollbackError); }
          throw error;
        }
        finally { client.release(); }
      }
      diagnostic.log({ tipo: 'limpeza', estado: reservation ? 'concluída' : 'não necessária: reserva não disponível' });
    } catch (error) {
      cleanupFailure = error;
      cleanupStage = diagnostic.currentStage();
    } finally {
      diagnostic.stage('Fechamento das conexões PostgreSQL');
      try { await Promise.all([pool?.end(), reservas?.end(), admin?.end()]); }
      catch (error) {
        if (cleanupFailure) diagnostic.error('falha_fechamento_adicional', error);
        else { cleanupFailure = error; cleanupStage = diagnostic.currentStage(); }
      }
    }
    if (cleanupFailure) { diagnostic.stage(cleanupStage); throw cleanupFailure; }
  });
});
