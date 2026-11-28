import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import amqp from 'amqplib';
import { config } from './isolation.js';
import { createDiagnostics } from './diagnostics.js';
import { startWorker } from './worker-process.mjs';
import { createPool } from '../db.js';
import { createRepository as reservasRepository } from '../../reservas/repository.js';

const diagnostic = createDiagnostics({ env: process.env });
const now = () => performance.now();
const elapsed = start => Math.round((now() - start) * 10) / 10;
const runId = randomUUID(), roomId = randomUUID(), correlationId = randomUUID();
const participants = [randomUUID(), randomUUID(), randomUUID()];
diagnostic.identifiers({ execucao_id: runId, sala_id: roomId, correlation_id: correlationId, participantes: participants });
let reservas, notices, admin, rabbit, workerR, workerN, reservation, eventId;
let cleanEligible = false, primaryError;
const outcomes = { reservas: [], notificacoes: [] };
const started = now();

function workerEnv(url, cfg) {
  const env = {};
  for (const name of ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP']) if (process.env[name]) env[name] = process.env[name];
  return { ...env, DATABASE_URL: url, PG_CA_CERT_PATH: cfg.ca, AMQP_URL: cfg.amqp, DEMO_MODE: 'true', NODE_ENV: 'development' };
}
function watch(worker, name) {
  createInterface({ input: worker.child.stdout }).on('line', line => {
    try {
      const item = JSON.parse(line);
      if (typeof item.event_id === 'string' && /^(?:[0-9a-f-]{36})$/i.test(item.event_id)) {
        const itemSafe = { event_id: item.event_id, publicado: item.publicado, status: item.status };
        outcomes[name].push(itemSafe);
        diagnostic.log({ tipo: 'worker', worker: name, ...itemSafe, tempo_ms: elapsed(started) });
      }
    } catch { /* Linhas livres não são reproduzidas: podem conter segredos. */ }
  });
  createInterface({ input: worker.child.stderr }).on('line', () => diagnostic.log({ tipo: 'worker_stderr', worker: name, mensagem: 'Saída de erro omitida por segurança' }));
}
async function waitFor(label, check, timeout = 15000) {
  const end = now() + timeout;
  while (now() < end) {
    const value = await check();
    if (value) return value;
    await delay(100);
  }
  throw new Error(`TIMEOUT_${label}`);
}
async function stopWorker(name, worker) {
  if (!worker) return null;
  const start = now();
  let result = await worker.shutdown();
  if (result.status === 'timeout') {
    diagnostic.log({ tipo: 'shutdown', worker: name, status: 'timeout', tempo_ms: elapsed(start) });
    result = await worker.force();
  }
  diagnostic.log({ tipo: 'shutdown', worker: name, ...result, tempo_ms: elapsed(start) });
  return result;
}
try {
  diagnostic.stage('Validação de configuração');
  const cfg = config(process.env);
  assert.ok(cfg.ca, 'CA obrigatória');
  const opt = url => ({ DATABASE_URL: url, PG_CA_CERT_PATH: cfg.ca });
  reservas = createPool(opt(cfg.reservas)); notices = createPool(opt(cfg.notificacoes)); admin = createPool(opt(cfg.admin));
  for (const [name, pool, expected] of [['reservas', reservas, 'reservas_app'], ['notificacoes', notices, 'notificacoes_app']]) {
    diagnostic.stage(`Pré-verificação PostgreSQL ${name}`);
    const { rows: [r] } = await pool.query(`SELECT current_user AS usuario,current_database() AS banco,s.ssl,s.version FROM pg_stat_ssl s WHERE s.pid=pg_backend_pid()`);
    assert.equal(r.usuario, expected); assert.equal(r.banco, 'postgres'); assert.equal(r.ssl, true); assert.equal(r.version, 'TLSv1.3');
  }
  diagnostic.stage('Pré-verificação outbox');
  const { rows: [pending] } = await reservas.query('SELECT count(*)::int AS total FROM reservas.outbox WHERE publicada_em IS NULL');
  assert.equal(pending.total, 0, 'OUTBOX_NAO_VAZIA');
  diagnostic.stage('Pré-verificação conexão RabbitMQ');
  rabbit = await amqp.connect(cfg.amqp, { timeout: 10000 });
  const inspect = await rabbit.createChannel();
  diagnostic.stage('Inicialização Notificações');
  const notificationDir = fileURLToPath(new URL('..', import.meta.url));
  workerN = startWorker(fileURLToPath(new URL('../worker.js', import.meta.url)), { cwd: notificationDir, env: workerEnv(cfg.notificacoes, cfg) });
  watch(workerN, 'notificacoes'); await workerN.ready();
  const queue = await inspect.checkQueue('notificacoes.reservas');
  assert.equal(queue.consumerCount, 1, 'CONSUMIDORES_INESPERADOS');
  assert.equal(queue.messageCount, 0, 'MENSAGENS_INESPERADAS');
  diagnostic.log({ tipo: 'prontidao', worker: 'notificacoes', consumidores: queue.consumerCount, tempo_ms: elapsed(started) });
  diagnostic.stage('Inicialização Reservas');
  const reservasDir = fileURLToPath(new URL('../../reservas/', import.meta.url));
  workerR = startWorker(fileURLToPath(new URL('../../reservas/worker.js', import.meta.url)), { cwd: reservasDir, env: workerEnv(cfg.reservas, cfg) });
  watch(workerR, 'reservas'); await workerR.ready();
  diagnostic.log({ tipo: 'prontidao', worker: 'reservas', observacao: 'PostgreSQL pronto; conexão AMQP ocorre na publicação', tempo_ms: elapsed(started) });
  diagnostic.stage('Criação reserva e outbox');
  const eventStart = now(), start = new Date(Date.UTC(2080, 0, 1));
  reservation = await reservasRepository(reservas).create({ sala_id: roomId, inicio: start.toISOString(), fim: new Date(+start + 3600000).toISOString(), participante_ids: participants }, participants[0], correlationId);
  diagnostic.identifiers({ reserva_id: reservation.reserva_id });
  const { rows: [event] } = await reservas.query('SELECT event_id FROM reservas.outbox WHERE reservation_id=$1 AND event_type=$2', [reservation.reserva_id, 'reserva.confirmada']);
  assert.ok(event); eventId = event.event_id; diagnostic.identifiers({ event_id: eventId });
  diagnostic.log({ tipo: 'reserva_e_outbox', tempo_ms: elapsed(eventStart) });
  diagnostic.stage('Publicação e confirmação');
  const pub = await waitFor('PUBLICACAO', async () => {
    const { rows: [row] } = await reservas.query('SELECT publicada_em,tentativas,falhou_em FROM reservas.outbox WHERE event_id=$1', [eventId]);
    if (row?.falhou_em) throw new Error('OUTBOX_QUARENTENA');
    if (outcomes.reservas.some(x => x.event_id === eventId && x.publicado === false)) throw new Error('PUBLICACAO_FALHOU');
    return row?.publicada_em && outcomes.reservas.some(x => x.event_id === eventId && x.publicado === true) ? row : null;
  });
  diagnostic.log({ tipo: 'publicacao_confirmada', event_id: eventId, tentativas: pub.tentativas, tempo_ms: elapsed(eventStart) });
  diagnostic.stage('Consumo e persistência');
  await waitFor('AVISO', async () => {
    const { rows: [row] } = await notices.query('SELECT count(*)::int AS total FROM notificacoes.avisos WHERE event_id=$1', [eventId]);
    if (row.total > 1) throw new Error('AVISO_DUPLICADO');
    return row.total === 1 && outcomes.notificacoes.some(x => x.event_id === eventId && x.status === 'processado');
  });
  diagnostic.log({ tipo: 'aviso_persistido', event_id: eventId, quantidade: 1, tempo_ms: elapsed(eventStart) });
  diagnostic.stage('Encerramento Reservas');
  const stopR = await stopWorker('reservas', workerR); workerR = null;
  assert.equal(stopR.status, 'gracioso');
  diagnostic.stage('Encerramento Notificações');
  const stopN = await stopWorker('notificacoes', workerN); workerN = null;
  assert.equal(stopN.status, 'gracioso');
  cleanEligible = true;
  diagnostic.stage('Limpeza dos registros sintéticos');
  const client = await admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM notificacoes.avisos WHERE event_id=$1 AND reservation_id=$2', [eventId, reservation.reserva_id]);
    await client.query('DELETE FROM reservas.outbox WHERE event_id=$1 AND reservation_id=$2', [eventId, reservation.reserva_id]);
    await client.query('DELETE FROM reservas.reserva_participantes WHERE reserva_id=$1', [reservation.reserva_id]);
    await client.query('DELETE FROM reservas.reservas WHERE reserva_id=$1', [reservation.reserva_id]);
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  diagnostic.log({ tipo: 'limpeza', estado: 'concluida', event_id: eventId });
  diagnostic.log({ tipo: 'resultado', estado: 'aprovado', tempo_total_ms: elapsed(started) });
} catch (error) {
  primaryError = diagnostic.error('falha_principal', error);
  process.exitCode = 1;
} finally {
  for (const [name, worker] of [['reservas', workerR], ['notificacoes', workerN]]) {
    if (worker) try { await stopWorker(name, worker); } catch (error) { diagnostic.error('falha_encerramento', error); process.exitCode = 1; }
  }
  if (reservation && !cleanEligible) diagnostic.log({ tipo: 'limpeza', estado: 'nao_executada', reserva_id: reservation.reserva_id, event_id: eventId });
  try { await rabbit?.close(); } catch (error) { diagnostic.error('falha_fechamento', error); process.exitCode = 1; }
  await Promise.all([reservas?.end(), notices?.end(), admin?.end()]);
}
if (primaryError) process.exitCode = 1;
