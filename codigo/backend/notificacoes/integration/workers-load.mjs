import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import amqp from 'amqplib';
import { config } from './isolation.js';
import { createDiagnostics } from './diagnostics.js';
import { startWorker } from './worker-process.mjs';
import { createPool } from '../db.js';
import { createRepository as reservasRepository } from '../../reservas/repository.js';

export const NOTIFICATION_EXCHANGE = 'reservas.eventos';
export const NOTIFICATION_QUEUE = 'notificacoes.reservas';
export const ERROR_QUEUE = 'notificacoes.reservas.erros';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_STATUSES = new Set(['processado', 'duplicado_ignorado', 'retry_agendado', 'quarentena', 'erro_consumidor']);
const ALLOWED_REASONS = new Set(['JSON_INVALIDO', 'EVENTO_INVALIDO', 'TENTATIVAS_ESGOTADAS']);

const round1 = value => Math.round(value * 10) / 10;
const round2 = value => Math.round(value * 100) / 100;

export function parseArgs(argv = process.argv.slice(2)) {
  let events = 10;
  let timeoutMs = 30000;
  let pollMs = 50;
  let dedup = true;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--no-dedup') { dedup = false; continue; }
    const readValue = prefix => {
      if (arg.startsWith(`${prefix}=`)) return arg.slice(prefix.length + 1);
      if (arg === prefix && i + 1 < argv.length) return argv[++i];
      return null;
    };
    const ev = readValue('--events');
    if (ev !== null) { events = Number(ev); continue; }
    const to = readValue('--timeout-ms');
    if (to !== null) { timeoutMs = Number(to); continue; }
    const pl = readValue('--poll-ms');
    if (pl !== null) { pollMs = Number(pl); continue; }
    throw new Error(`Argumento desconhecido: ${arg}`);
  }

  if (!Number.isInteger(events) || events < 1 || events > 1000) throw new Error('EVENTOS_INVALIDOS');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 600000) throw new Error('TIMEOUT_INVALIDO');
  if (!Number.isInteger(pollMs) || pollMs < 10 || pollMs > 5000) throw new Error('POLL_INVALIDO');
  return { events, timeoutMs, pollMs, dedup };
}

export function buildLoadCases(count, { baseIso = '2081-01-01T00:00:00.000Z', uuid = randomUUID } = {}) {
  if (!Number.isInteger(count) || count < 1) throw new Error('QUANTIDADE_INVALIDA');
  const baseMs = Date.parse(baseIso);
  assert.ok(Number.isFinite(baseMs), 'DATA_BASE_INVALIDA');
  const seenRooms = new Set();
  const seenParticipants = new Set();
  const cases = [];

  for (let i = 0; i < count; i++) {
    const salaId = uuid();
    const participanteIds = [uuid(), uuid(), uuid()];
    const responsavelId = participanteIds[0];
    const correlationId = uuid();
    assert.ok(!seenRooms.has(salaId), 'SALA_DUPLICADA');
    seenRooms.add(salaId);
    assert.equal(new Set(participanteIds).size, 3, 'PARTICIPANTES_NAO_DISTINTOS');
    assert.ok(participanteIds.includes(responsavelId), 'RESPONSAVEL_FORA_DOS_PARTICIPANTES');
    for (const participant of participanteIds) {
      assert.ok(!seenParticipants.has(participant), 'PARTICIPANTE_COMPARTILHADO_ENTRE_RESERVAS');
      seenParticipants.add(participant);
    }
    const startMs = baseMs + i * 3_600_000;
    cases.push({
      indice: i + 1,
      sala_id: salaId,
      responsavel_id: responsavelId,
      participante_ids: participanteIds,
      correlation_id: correlationId,
      inicio: new Date(startMs).toISOString(),
      fim: new Date(startMs + 3_600_000).toISOString(),
    });
  }
  return cases;
}

export function percentileNearestRank(sortedValues, percentile) {
  if (!sortedValues.length) return null;
  const rank = Math.ceil((percentile / 100) * sortedValues.length);
  const index = Math.min(sortedValues.length - 1, Math.max(0, rank - 1));
  return round1(sortedValues[index]);
}

export function summarizeSeries(rawValues) {
  const valid = rawValues.filter(v => typeof v === 'number' && Number.isFinite(v));
  const individual = valid.map(round1);
  if (!valid.length) {
    return {
      amostra: 0,
      metodo_percentil: 'nearest-rank',
      nota_percentil: null,
      media_ms: null,
      min_ms: null,
      p50_ms: null,
      p95_ms: null,
      p99_ms: null,
      max_ms: null,
      valores_individuais_ms: [],
    };
  }
  const sorted = [...valid].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const note = sorted.length <= 10
    ? `Com ${sorted.length} amostras pelo método nearest-rank, p95 e p99 coincidem com o maior valor observado (máximo).`
    : null;
  return {
    amostra: sorted.length,
    metodo_percentil: 'nearest-rank',
    nota_percentil: note,
    media_ms: round1(sum / sorted.length),
    min_ms: round1(sorted[0]),
    p50_ms: percentileNearestRank(sorted, 50),
    p95_ms: percentileNearestRank(sorted, 95),
    p99_ms: percentileNearestRank(sorted, 99),
    max_ms: round1(sorted[sorted.length - 1]),
    valores_individuais_ms: individual,
  };
}

export function computeThroughput(count, durationMs) {
  if (!count || !Number.isFinite(durationMs) || durationMs <= 0) return null;
  return round2((count / durationMs) * 1000);
}

export function validateManagementUrl(value) {
  const message = 'Configuração RABBITMQ_MGMT inválida ou fora do ambiente local autorizado';
  try {
    if (typeof value !== 'string') throw new Error();
    if (!/^http:\/\/(?:[^/:@?#]+:[^/@?#]+@)?127\.0\.0\.1:15672\/?$/i.test(value)) throw new Error();
    const url = new URL(value);
    if (
      url.protocol !== 'http:'
      || url.hostname !== '127.0.0.1'
      || url.port !== '15672'
      || url.pathname !== '/'
      || url.search
      || url.hash
    ) throw new Error();
    const hasAt = value.includes('@');
    if (hasAt && (!url.username || !url.password)) throw new Error();
    if (Boolean(url.username) !== Boolean(url.password)) throw new Error();
    return url;
  } catch { throw new Error(message); }
}

export function createQueueInspector({ connection, inspectChannel, amqpUrl, mgmtUrl = '', fetchImpl = fetch }) {
  const parsedAmqp = new URL(amqpUrl);
  const vhost = decodeURIComponent(parsedAmqp.pathname.slice(1) || '/');
  const baseMgmt = 'http://127.0.0.1:15672';
  let authHeader = null;

  if (mgmtUrl) {
    const parsedMgmt = validateManagementUrl(mgmtUrl);
    const user = parsedMgmt.username ? decodeURIComponent(parsedMgmt.username) : decodeURIComponent(parsedAmqp.username);
    const pass = parsedMgmt.password ? decodeURIComponent(parsedMgmt.password) : decodeURIComponent(parsedAmqp.password);
    authHeader = `Basic ${Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')}`;
  } else {
    const user = decodeURIComponent(parsedAmqp.username);
    const pass = decodeURIComponent(parsedAmqp.password);
    authHeader = `Basic ${Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')}`;
  }

  async function queryManagement(queueName) {
    if (typeof fetchImpl !== 'function') return { ok: false, reason: 'FETCH_INDISPONIVEL' };
    try {
      const endpoint = `${baseMgmt}/api/queues/${encodeURIComponent(vhost)}/${encodeURIComponent(queueName)}`;
      const response = await fetchImpl(endpoint, {
        headers: { authorization: authHeader },
        signal: AbortSignal.timeout(1500),
      });
      if (!response?.ok) {
        return { ok: false, reason: response?.status ? `HTTP_${response.status}` : 'HTTP_ERRO' };
      }
      const body = await response.json();
      if (typeof body?.messages_ready !== 'number' || typeof body?.messages_unacknowledged !== 'number') {
        return { ok: false, reason: 'PAYLOAD_INVALIDO' };
      }
      return {
        ok: true,
        data: {
          messages_ready: body.messages_ready,
          messages_unacknowledged: body.messages_unacknowledged,
          messages_total: typeof body.messages === 'number' ? body.messages : body.messages_ready + body.messages_unacknowledged,
          consumers: typeof body.consumers === 'number' ? body.consumers : null,
        },
      };
    } catch {
      return { ok: false, reason: 'ERRO_REDE_OU_TIMEOUT' };
    }
  }

  async function checkQueueSafe(queueName, { allowMissing = false } = {}) {
    if (!allowMissing) {
      const amqpState = await inspectChannel.checkQueue(queueName);
      return { exists: true, messageCount: amqpState.messageCount, consumerCount: amqpState.consumerCount };
    }
    const probe = connection ? await connection.createChannel() : inspectChannel;
    if (probe !== inspectChannel && typeof probe.on === 'function') probe.on('error', () => {});
    try {
      const amqpState = await probe.checkQueue(queueName);
      return { exists: true, messageCount: amqpState.messageCount, consumerCount: amqpState.consumerCount };
    } catch (error) {
      if (error?.code === 404 || /NOT_FOUND/i.test(String(error?.message || ''))) {
        return { exists: false, messageCount: 0, consumerCount: 0 };
      }
      throw error;
    } finally {
      if (probe !== inspectChannel) {
        try { await probe.close(); } catch { /* canal já fechado em 404 */ }
      }
    }
  }

  async function inspectQueue(queueName, { allowMissing = false } = {}) {
    const amqpState = await checkQueueSafe(queueName, { allowMissing });
    if (!amqpState.exists) {
      return {
        fila: queueName,
        existe: false,
        fonte: 'amqp_check_queue',
        fonte_messages_ready: 'amqp_check_queue',
        fonte_consumidores: 'amqp_check_queue',
        messages_ready: 0,
        messages_unacknowledged: 0,
        messages_total: 0,
        consumers: 0,
        unacknowledged_verificado: true,
        amqp_check_queue_ready: 0,
        amqp_check_queue_consumers: 0,
        management_http_ready: null,
        management_http_unacknowledged: null,
        management_http_consumers: null,
        divergencia_consumidores: false,
        divergencia_messages_ready: false,
        observacao_consumidores: null,
        observacao_messages_ready: null,
        observacao_unacknowledged: 'fila_inexistente_antes_da_inicializacao',
      };
    }
    const mgmt = await queryManagement(queueName);
    if (mgmt.ok) {
      const consumersDivergent = mgmt.data.consumers !== null && mgmt.data.consumers !== amqpState.consumerCount;
      const readyDivergent = mgmt.data.messages_ready !== amqpState.messageCount;
      return {
        fila: queueName,
        existe: true,
        fonte: 'management_http',
        fonte_messages_ready: 'amqp_check_queue',
        fonte_consumidores: 'amqp_check_queue',
        // AMQP checkQueue consulta diretamente o processo da fila e é autoritativo para
        // messageCount (messages_ready) e consumerCount; Management HTTP fornece
        // messages_unacknowledged e pode refletir contagens com atraso de agregação.
        messages_ready: amqpState.messageCount,
        messages_unacknowledged: mgmt.data.messages_unacknowledged,
        messages_total: amqpState.messageCount + mgmt.data.messages_unacknowledged,
        consumers: amqpState.consumerCount,
        unacknowledged_verificado: true,
        amqp_check_queue_ready: amqpState.messageCount,
        amqp_check_queue_consumers: amqpState.consumerCount,
        management_http_ready: mgmt.data.messages_ready,
        management_http_unacknowledged: mgmt.data.messages_unacknowledged,
        management_http_consumers: mgmt.data.consumers,
        divergencia_consumidores: consumersDivergent,
        divergencia_messages_ready: readyDivergent,
        observacao_consumidores: consumersDivergent
          ? 'divergencia_entre_amqp_check_queue_e_management_http_usando_amqp_como_referencia'
          : null,
        observacao_messages_ready: readyDivergent
          ? 'divergencia_entre_amqp_check_queue_e_management_http_usando_amqp_como_referencia'
          : null,
      };
    }
    // AMQP 0-9-1 checkQueue nunca informa messages_unacknowledged; não inventar zero.
    return {
      fila: queueName,
      existe: true,
      fonte: 'amqp_check_queue',
      fonte_messages_ready: 'amqp_check_queue',
      fonte_consumidores: 'amqp_check_queue',
      messages_ready: amqpState.messageCount,
      messages_unacknowledged: null,
      messages_total: null,
      consumers: amqpState.consumerCount,
      unacknowledged_verificado: false,
      amqp_check_queue_ready: amqpState.messageCount,
      amqp_check_queue_consumers: amqpState.consumerCount,
      management_http_ready: null,
      management_http_unacknowledged: null,
      management_http_consumers: null,
      divergencia_consumidores: false,
      divergencia_messages_ready: false,
      observacao_consumidores: null,
      observacao_messages_ready: null,
      motivo_fallback_management: mgmt.reason,
      observacao_unacknowledged: 'nao_verificado_amqp_check_queue_nao_informa_messages_unacknowledged',
    };
  }

  return {
    async snapshot(checkpoint, opts = {}) {
      const principal = await inspectQueue(NOTIFICATION_QUEUE, opts);
      const erros = await inspectQueue(ERROR_QUEUE, opts);
      return { checkpoint, [NOTIFICATION_QUEUE]: principal, [ERROR_QUEUE]: erros };
    },
  };
}

export function sanitizeWorkerLine(line) {
  try {
    const item = JSON.parse(line);
    if (!item || typeof item !== 'object') return null;
    const safe = {};
    if (typeof item.event_id === 'string' && UUID_RE.test(item.event_id)) safe.event_id = item.event_id;
    if (typeof item.aviso_id === 'string' && UUID_RE.test(item.aviso_id)) safe.aviso_id = item.aviso_id;
    if (typeof item.publicado === 'boolean') safe.publicado = item.publicado;
    if (typeof item.status === 'string' && ALLOWED_STATUSES.has(item.status)) safe.status = item.status;
    if (Number.isInteger(item.tentativa) && item.tentativa >= 0) safe.tentativa = item.tentativa;
    if (typeof item.motivo === 'string' && ALLOWED_REASONS.has(item.motivo)) safe.motivo = item.motivo;
    if (item.code === 'REINICIAR_CONSUMIDOR') safe.code = item.code;
    return Object.keys(safe).length ? safe : null;
  } catch {
    return null;
  }
}

export async function cleanupSyntheticRecords(
  adminPool,
  { reservationIds = [], knownEventIds = [], salaIds = [], responsavelIds = [] } = {},
) {
  const uniqueRes = [...new Set(reservationIds.filter(id => typeof id === 'string' && UUID_RE.test(id)))];
  const uniqueSalas = [...new Set(salaIds.filter(id => typeof id === 'string' && UUID_RE.test(id)))];
  const uniqueResp = [...new Set(responsavelIds.filter(id => typeof id === 'string' && UUID_RE.test(id)))];
  const uniqueEvents = new Set(knownEventIds.filter(id => typeof id === 'string' && UUID_RE.test(id)));

  if (!uniqueRes.length && (!uniqueSalas.length || !uniqueResp.length) && !uniqueEvents.size) {
    return {
      estado: 'nao_necessaria',
      motivo: 'nenhuma_tentativa_de_criacao',
      reservas_alvo: 0,
      reservas_ambiguas_recuperadas: 0,
      eventos_alvo: 0,
      removidos: { avisos: 0, outbox: 0, reserva_participantes: 0, reservas: 0 },
      residuais: { avisos: 0, outbox: 0, reserva_participantes: 0, reservas: 0 },
    };
  }

  const client = await adminPool.connect();
  try {
    await client.query('BEGIN');

    // Reconcilia reservas conhecidas e eventuais COMMITs ambíguos usando exclusivamente UUIDs sintéticos desta execução.
    const { rows: foundReservations } = await client.query(`
      SELECT reserva_id FROM reservas.reservas
      WHERE (cardinality($1::uuid[]) > 0 AND reserva_id = ANY($1::uuid[]))
         OR (cardinality($2::uuid[]) > 0 AND cardinality($3::uuid[]) > 0
             AND sala_id = ANY($2::uuid[]) AND responsavel_id = ANY($3::uuid[]))
    `, [uniqueRes, uniqueSalas, uniqueResp]);

    const knownResSet = new Set(uniqueRes);
    const allResSet = new Set(uniqueRes);
    let ambiguousRecovered = 0;
    for (const row of foundReservations) {
      if (typeof row.reserva_id === 'string' && UUID_RE.test(row.reserva_id)) {
        if (!knownResSet.has(row.reserva_id)) ambiguousRecovered++;
        allResSet.add(row.reserva_id);
      }
    }
    const allResIds = [...allResSet];

    if (!allResIds.length && !uniqueEvents.size) {
      await client.query('COMMIT');
      return {
        estado: 'nao_necessaria',
        motivo: 'nenhuma_reserva_persistida',
        reservas_alvo: 0,
        reservas_ambiguas_recuperadas: 0,
        eventos_alvo: 0,
        removidos: { avisos: 0, outbox: 0, reserva_participantes: 0, reservas: 0 },
        residuais: { avisos: 0, outbox: 0, reserva_participantes: 0, reservas: 0 },
      };
    }

    if (allResIds.length) {
      const { rows: outboxRows } = await client.query(
        'SELECT event_id FROM reservas.outbox WHERE reservation_id = ANY($1::uuid[])',
        [allResIds],
      );
      for (const row of outboxRows) {
        if (typeof row.event_id === 'string' && UUID_RE.test(row.event_id)) uniqueEvents.add(row.event_id);
      }
    }
    const eventArray = [...uniqueEvents];

    const delAvisos = await client.query(`
      DELETE FROM notificacoes.avisos
      WHERE (cardinality($1::uuid[]) > 0 AND reservation_id = ANY($1::uuid[]))
         OR (cardinality($2::uuid[]) > 0 AND event_id = ANY($2::uuid[]))
    `, [allResIds, eventArray]);

    const delOutbox = allResIds.length
      ? await client.query('DELETE FROM reservas.outbox WHERE reservation_id = ANY($1::uuid[])', [allResIds])
      : { rowCount: 0 };
    const delPart = allResIds.length
      ? await client.query('DELETE FROM reservas.reserva_participantes WHERE reserva_id = ANY($1::uuid[])', [allResIds])
      : { rowCount: 0 };
    const delRes = allResIds.length
      ? await client.query('DELETE FROM reservas.reservas WHERE reserva_id = ANY($1::uuid[])', [allResIds])
      : { rowCount: 0 };

    const { rows: [residual] } = await client.query(`
      SELECT
        (SELECT count(*)::int FROM notificacoes.avisos
          WHERE (cardinality($1::uuid[]) > 0 AND reservation_id = ANY($1::uuid[]))
             OR (cardinality($2::uuid[]) > 0 AND event_id = ANY($2::uuid[]))) AS avisos,
        (SELECT count(*)::int FROM reservas.outbox
          WHERE (cardinality($1::uuid[]) > 0 AND reservation_id = ANY($1::uuid[]))
             OR (cardinality($2::uuid[]) > 0 AND event_id = ANY($2::uuid[]))) AS outbox,
        (SELECT count(*)::int FROM reservas.reserva_participantes
          WHERE cardinality($1::uuid[]) > 0 AND reserva_id = ANY($1::uuid[])) AS reserva_participantes,
        (SELECT count(*)::int FROM reservas.reservas
          WHERE (cardinality($1::uuid[]) > 0 AND reserva_id = ANY($1::uuid[]))
             OR (cardinality($3::uuid[]) > 0 AND cardinality($4::uuid[]) > 0
                 AND sala_id = ANY($3::uuid[]) AND responsavel_id = ANY($4::uuid[]))) AS reservas
    `, [allResIds, eventArray, uniqueSalas, uniqueResp]);

    await client.query('COMMIT');
    assert.equal(residual.avisos, 0, 'RESIDUAL_AVISOS_APOS_LIMPEZA');
    assert.equal(residual.outbox, 0, 'RESIDUAL_OUTBOX_APOS_LIMPEZA');
    assert.equal(residual.reserva_participantes, 0, 'RESIDUAL_PARTICIPANTES_APOS_LIMPEZA');
    assert.equal(residual.reservas, 0, 'RESIDUAL_RESERVAS_APOS_LIMPEZA');

    return {
      estado: 'concluida',
      reservas_alvo: allResIds.length,
      reservas_ambiguas_recuperadas: ambiguousRecovered,
      eventos_alvo: eventArray.length,
      removidos: {
        avisos: delAvisos.rowCount ?? 0,
        outbox: delOutbox.rowCount ?? 0,
        reserva_participantes: delPart.rowCount ?? 0,
        reservas: delRes.rowCount ?? 0,
      },
      residuais: residual,
    };
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* rollback secundário */ }
    throw error;
  } finally {
    client.release();
  }
}

export function buildSummaryReport({
  runId,
  options,
  records,
  timings,
  failures,
  queueSnapshots,
  shutdownResults,
  cleanupResult,
  approved,
}) {
  const createSeries = summarizeSeries(records.map(r => r.create_ms));
  const submitToPubLogSeries = summarizeSeries(records.map(r => r.submissao_ate_log_publicacao_ms));
  const returnToPubLogSeries = summarizeSeries(records.map(r => r.retorno_criacao_ate_log_publicacao_ms));
  const returnToConsLogSeries = summarizeSeries(records.map(r => r.retorno_criacao_ate_log_consumo_ms));
  const pubLogToConsLogSeries = summarizeSeries(records.map(r => r.delta_log_publicacao_para_log_consumo_ms));
  const e2eSeries = summarizeSeries(records.map(r => r.ponta_a_ponta_ms));
  const dedupSeries = summarizeSeries(records.map(r => r.deduplicacao_envio_ate_log_ms));
  const dbOutboxSeries = summarizeSeries(records.map(r => r.banco_outbox_ate_publicada_ms));

  const createdCount = records.filter(r => r.reserva_id).length;
  const publishedCount = records.filter(r => r.publicado_ok).length;
  const consumedCount = records.filter(r => r.consumido_ok).length;
  const dedupCount = records.filter(r => r.dedup_ok).length;
  const failedEventsCount = records.filter(r => !r.criado_ok || !r.publicado_ok || !r.consumido_ok || (options.dedup && !r.dedup_ok)).length;

  const unverifiedCheckpoints = queueSnapshots
    .filter(s => !s[NOTIFICATION_QUEUE]?.unacknowledged_verificado || !s[ERROR_QUEUE]?.unacknowledged_verificado)
    .map(s => s.checkpoint);
  const allUnackedVerified = queueSnapshots.length > 0 && unverifiedCheckpoints.length === 0;
  const queueDivergences = [];
  const distribution = {};
  for (const record of records) {
    if (record.consumidor) distribution[record.consumidor] = (distribution[record.consumidor] || 0) + 1;
  }
  for (const snap of queueSnapshots) {
    for (const queueName of [NOTIFICATION_QUEUE, ERROR_QUEUE]) {
      const q = snap[queueName];
      if (q?.divergencia_consumidores || q?.divergencia_messages_ready) {
        queueDivergences.push({
          checkpoint: snap.checkpoint,
          fila: queueName,
          divergencia_consumidores: Boolean(q.divergencia_consumidores),
          amqp_check_queue_consumers: q.amqp_check_queue_consumers ?? null,
          management_http_consumers: q.management_http_consumers ?? null,
          divergencia_messages_ready: Boolean(q.divergencia_messages_ready),
          amqp_check_queue_ready: q.amqp_check_queue_ready ?? null,
          management_http_ready: q.management_http_ready ?? null,
        });
      }
    }
  }

  return {
    tipo: 'relatorio_carga',
    estado: approved ? 'aprovado' : 'reprovado',
    execucao_id: runId,
    eventos_planejados: options.events,
    deduplicacao_habilitada: options.dedup,
    perfil_execucao: {
      submissao_criacoes: `concorrente via Promise.allSettled (${options.events} promessas simultâneas)`,
      pool_postgresql_orquestrador_max: 2,
      pool_postgresql_cada_worker_max: 2,
      publicacao_worker_reservas: 'sequencial em 1 processo worker (polling até 2000ms, lotes de até 100 via dispatchOne com FOR UPDATE SKIP LOCKED)',
      consumo_worker_notificacoes: `sequencial por processo (prefetch=1, 1 mensagem em voo); ${options.consumers} processo(s) competem na mesma fila`,
      consumidores_simultaneos: options.consumers,
      esclarecimento: `O ensaio submete ${options.events} criações concorrentes com escrita limitada pelo pool PostgreSQL (max=2), publicação sequencial por 1 worker de Reservas e ${options.consumers} worker(s) independentes de Notificações na mesma fila. Não representa ${options.events} consumidores simultâneos.`,
    },
    definicoes_metricas: {
      marcos_temporais: {
        t_create_start: 'Instante de submissão da chamada repository.create() no orquestrador (antes de adquirir conexão no pool max=2).',
        t_created: 'Instante de retorno da promessa repository.create() no orquestrador (após COMMIT no PostgreSQL, retorno de rede e release do client).',
        t_pub_log: 'Instante de leitura no orquestrador da linha JSON emitida em codigo/backend/reservas/worker.js:24 (após polling, SELECT FOR UPDATE SKIP LOCKED, publisher.publish() com confirm, UPDATE publicada_em + COMMIT e stdout).',
        t_cons_log: 'Instante de leitura no orquestrador da linha JSON emitida em codigo/backend/notificacoes/worker.js:25 (após repository.recordEvent() com COMMIT, chamada síncrona a channel.ack() e stdout).',
        t_dedup_sent: 'Instante de início da chamada de republicação controlada no confirm channel compartilhado.',
        t_dedup_cons_log: 'Instante de leitura no orquestrador da linha JSON status=duplicado_ignorado emitida pelo worker de Notificações.',
      },
      aviso_corrida_retorno_create: 'Como o registro da outbox fica visível ao worker de Reservas no COMMIT do PostgreSQL antes do retorno de repository.create() ao orquestrador, retorno_criacao_ate_log_publicacao_ms e retorno_criacao_ate_log_consumo_ms podem apresentar valores negativos em caso de corrida. Use submissao_ate_log_publicacao_ms e ponta_a_ponta_ms para medidas monotonicamente não negativas ancoradas em t_create_start.',
      aviso_interpretacao_logs: 'delta_log_publicacao_para_log_consumo_ms compara instantes de observação de stdout entre dois processos independentes; não representa exclusivamente latência do broker nem tempo de ACK, podendo ser negativo quando o worker de Notificações persiste e emite log antes de o worker de Reservas concluir o COMMIT da outbox e o orquestrador ler seu stdout.',
      aviso_timestamp_banco: 'referencia_banco_outbox_ate_publicada usa criada_em e publicada_em gravados por now() (transaction_timestamp()) no PostgreSQL, refletindo a diferença entre o BEGIN de create e o BEGIN de dispatchOne, não o instante após o publisher confirm.',
      aviso_percentis: options.events <= 10
        ? `Percentis calculados pelo método nearest-rank (ceil(p/100 * N)). Com ${options.events} amostras, p95 e p99 coincidem com o valor máximo.`
        : 'Percentis calculados pelo método nearest-rank (ceil(p/100 * N)).',
    },
    contagens: {
      planejados: options.events,
      criados: createdCount,
      publicados: publishedCount,
      consumidos_e_persistidos: consumedCount,
      deduplicados_ignorados: dedupCount,
    },
    distribuicao_por_consumidor: distribution,
    tempos_processamento_ms: {
      criacao_lote_ms: timings.criacao_lote_ms,
      drenagem_outbox_ativa_ms: timings.drenagem_outbox_ativa_ms,
      drenagem_consumo_ativa_ms: timings.drenagem_consumo_ativa_ms,
      processamento_principal_total_ms: timings.processamento_principal_total_ms,
      deduplicacao_total_ms: timings.deduplicacao_total_ms,
      execucao_completa_ms: timings.execucao_completa_ms,
    },
    throughput_eventos_por_segundo: {
      ponta_a_ponta_lote: computeThroughput(consumedCount, timings.processamento_principal_total_ms),
      publicacao_janela_ativa: computeThroughput(publishedCount, timings.drenagem_outbox_ativa_ms),
      consumo_janela_ativa: computeThroughput(consumedCount, timings.drenagem_consumo_ativa_ms),
      deduplicacao_lote: options.dedup ? computeThroughput(dedupCount, timings.deduplicacao_total_ms) : null,
    },
    latencias_ms: {
      criacao: createSeries,
      submissao_ate_log_publicacao: submitToPubLogSeries,
      retorno_criacao_ate_log_publicacao: returnToPubLogSeries,
      retorno_criacao_ate_log_consumo: returnToConsLogSeries,
      delta_log_publicacao_para_log_consumo: pubLogToConsLogSeries,
      ponta_a_ponta: e2eSeries,
      deduplicacao_envio_ate_log: dedupSeries,
      referencia_banco_outbox_ate_publicada: dbOutboxSeries,
    },
    falhas: {
      ...failures,
      eventos_com_falha: failedEventsCount,
      taxa_falha_pct: round2((failedEventsCount / options.events) * 100),
    },
    verificacao_filas: {
      fonte_autoritativa_messages_ready: 'amqp_check_queue',
      fonte_autoritativa_consumidores: 'amqp_check_queue',
      unacknowledged_verificado_em_todos_checkpoints: allUnackedVerified,
      checkpoints_sem_verificacao_unacknowledged: unverifiedCheckpoints,
      divergencias_fontes: queueDivergences,
      nota: allUnackedVerified
        ? 'Mensagens prontas e consumidores verificados diretamente via AMQP checkQueue; mensagens não confirmadas verificadas em todos os checkpoints (Management HTTP ou fila inexistente no pré-check).'
        : 'A API Management HTTP do RabbitMQ não esteve disponível em um ou mais checkpoints; nesses pontos messages_unacknowledged permanece null e não foi verificado (AMQP checkQueue informa apenas messages_ready e consumers).',
    },
    filas: queueSnapshots,
    encerramento_workers: shutdownResults,
    limpeza: cleanupResult,
    eventos: records.map(r => ({
      indice: r.indice,
      reserva_id: r.reserva_id,
      event_id: r.event_id,
      criado_ok: r.criado_ok,
      publicado_ok: r.publicado_ok,
      tentativas_outbox: r.tentativas_outbox,
      quarentena_outbox: r.quarentena_outbox,
      consumido_ok: r.consumido_ok,
      consumidor: r.consumidor,
      avisos_no_banco: r.avisos_no_banco,
      dedup_ok: r.dedup_ok,
      create_ms: r.create_ms,
      submissao_ate_log_publicacao_ms: r.submissao_ate_log_publicacao_ms,
      retorno_criacao_ate_log_publicacao_ms: r.retorno_criacao_ate_log_publicacao_ms,
      retorno_criacao_ate_log_consumo_ms: r.retorno_criacao_ate_log_consumo_ms,
      delta_log_publicacao_para_log_consumo_ms: r.delta_log_publicacao_para_log_consumo_ms,
      ponta_a_ponta_ms: r.ponta_a_ponta_ms,
      deduplicacao_envio_ate_log_ms: r.deduplicacao_envio_ate_log_ms,
      banco_outbox_ate_publicada_ms: r.banco_outbox_ate_publicada_ms,
    })),
  };
}

function defaultWorkerEnv(url, cfg, env) {
  const safe = {};
  for (const name of ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP']) {
    if (env[name]) safe[name] = env[name];
  }
  return { ...safe, DATABASE_URL: url, PG_CA_CERT_PATH: cfg.ca, AMQP_URL: cfg.amqp, DEMO_MODE: 'true', NODE_ENV: 'development' };
}

export function createConfirmPublisher(connection) {
  let channelPromise = null;
  let state = null;
  let stopped = false;

  function detach(s) {
    s.channel.off('return', s.onReturn);
    s.channel.off('drain', s.onDrain);
    s.channel.off('error', s.onError);
    s.channel.off('close', s.onClose);
  }

  function finish(s, entry, error) {
    if (s.pending.get(entry.id) !== entry) return;
    s.pending.delete(entry.id);
    clearTimeout(entry.timer);
    if (error) entry.reject(error);
    else entry.resolve();
  }

  function failChannel(s, error) {
    if (s.failed) return;
    s.failed = error;
    for (const entry of s.pending.values()) finish(s, entry, error);
  }

  function setup(channel) {
    const s = { channel, pending: new Map(), failed: null };
    s.onReturn = message => {
      const entry = s.pending.get(message?.properties?.messageId);
      if (entry) entry.returned = true;
    };
    s.onDrain = () => {
      for (const entry of s.pending.values()) {
        entry.drained = true;
        if (entry.confirmed) finish(s, entry, entry.returned ? new Error('MENSAGEM_NAO_ROTEADA') : null);
      }
    };
    s.onError = error => failChannel(s, error);
    s.onClose = () => { failChannel(s, new Error('CANAL_CONFIRM_CLOSED')); detach(s); };
    channel.on('return', s.onReturn);
    channel.on('drain', s.onDrain);
    channel.on('error', s.onError);
    channel.on('close', s.onClose);
    return s;
  }

  async function getChannel() {
    if (stopped) throw new Error('PUBLICADOR_ENCERRADO');
    if (!channelPromise) {
      channelPromise = Promise.resolve()
        .then(() => connection.createConfirmChannel())
        .then(ch => {
          state = setup(ch);
          if (stopped) failChannel(state, new Error('PUBLICADOR_ENCERRADO'));
          return state;
        })
        .catch(error => {
          channelPromise = null;
          throw error;
        });
    }
    return channelPromise;
  }
  return {
    async publish(payload) {
      const s = await getChannel();
      if (s.failed) throw s.failed;
      const id = payload.event_id;
      if (typeof id !== 'string' || !id || s.pending.has(id)) throw new Error('MESSAGE_ID_INVALIDO_OU_PENDENTE');
      return new Promise((resolve, reject) => {
        const entry = { id, resolve, reject, returned: false, confirmed: false, drained: false };
        s.pending.set(id, entry);
        entry.timer = setTimeout(() => {
          const error = new Error('TEMPO_LIMITE_REPUBLICACAO');
          // Depois de timeout, retornos/confirm tardios não podem ser atribuídos a outra publicação.
          failChannel(s, error);
        }, 10000);
        try {
          const accepted = s.channel.publish(
            NOTIFICATION_EXCHANGE,
            payload.event_type,
            Buffer.from(JSON.stringify(payload)),
            {
              persistent: true,
              mandatory: true,
              contentType: 'application/json',
              messageId: payload.event_id,
            },
            error => {
              if (error) finish(s, entry, error);
              else if (entry.returned) finish(s, entry, new Error('MENSAGEM_NAO_ROTEADA'));
              else { entry.confirmed = true; if (entry.drained) finish(s, entry); }
            },
          );
          if (accepted) { entry.drained = true; if (entry.confirmed) finish(s, entry); }
        } catch (error) { finish(s, entry, error); }
      });
    },
    async close() {
      stopped = true;
      if (!channelPromise) return;
      const pending = channelPromise;
      try {
        const s = await pending;
        failChannel(s, new Error('PUBLICADOR_ENCERRADO'));
        try { await s.channel.close(); } finally { detach(s); }
      } catch { /* canal não foi aberto ou já fechou */ }
    },
  };
}

export async function runWorkersLoad(options, deps = {}) {
  if (!Number.isInteger(options.consumers ?? 1) || (options.consumers ?? 1) < 1 || (options.consumers ?? 1) > 16) {
    throw new Error('CONSUMIDORES_INVALIDOS');
  }
  options = { ...options, consumers: options.consumers ?? 1 };
  const env = deps.env ?? process.env;
  const now = deps.now ?? (() => performance.now());
  const sleep = deps.sleep ?? delay;
  const uuid = deps.uuid ?? randomUUID;
  const configFn = deps.config ?? config;
  const createPoolFn = deps.createPool ?? createPool;
  const createReservasRepo = deps.createReservasRepository ?? reservasRepository;
  const createDedupPublisher = deps.createPublisher ?? (connection => createConfirmPublisher(connection));
  const startWorkerFn = deps.startWorker ?? startWorker;
  const connectAmqp = deps.connectAmqp ?? (url => amqp.connect(url, { timeout: 10000 }));
  const fetchImpl = deps.fetchImpl ?? fetch;
  const diagnostic = deps.diagnostic ?? createDiagnostics({ env, write: deps.write });

  const elapsed = start => round1(now() - start);
  const runId = uuid();
  const cases = buildLoadCases(options.events, { uuid });
  const records = cases.map(c => ({
    ...c,
    reserva_id: null,
    event_id: null,
    payload: null,
    criado_ok: false,
    publicado_ok: false,
    pub_stdout_ok: false,
    tentativas_outbox: null,
    quarentena_outbox: false,
    consumido_ok: false,
    cons_stdout_ok: false,
    cons_processed_count: 0,
    consumidor: null,
    avisos_no_banco: 0,
    dedup_ok: false,
    dedup_stdout_count: 0,
    t_create_start: null,
    t_created: null,
    t_pub_log: null,
    t_cons_log: null,
    t_dedup_sent: null,
    t_dedup_cons_log: null,
    create_ms: null,
    submissao_ate_log_publicacao_ms: null,
    retorno_criacao_ate_log_publicacao_ms: null,
    retorno_criacao_ate_log_consumo_ms: null,
    delta_log_publicacao_para_log_consumo_ms: null,
    ponta_a_ponta_ms: null,
    deduplicacao_envio_ate_log_ms: null,
    banco_outbox_ate_publicada_ms: null,
  }));
  const recordByEventId = new Map();
  const observedPubByEventId = new Map();
  const observedConsByEventId = new Map();
  const createdReservationIds = [];
  const knownEventIds = [];

  const failures = {
    falhas_criacao: 0,
    falhas_publicacao: 0,
    retries_outbox: 0,
    quarentena_outbox: 0,
    retries_consumo: 0,
    quarentena_broker: 0,
    erros_consumidor: 0,
    duplicatas_db: 0,
    duplicatas_reprocessadas: 0,
    perdas: 0,
    nao_processados_por_aborto: 0,
    falhas_deduplicacao: 0,
    reservas_ambiguas_recuperadas_na_limpeza: 0,
  };

  const timings = {
    criacao_lote_ms: null,
    drenagem_outbox_ativa_ms: null,
    drenagem_consumo_ativa_ms: null,
    processamento_principal_total_ms: null,
    deduplicacao_total_ms: null,
    execucao_completa_ms: null,
  };

  const queueSnapshots = [];
  const shutdownResults = { reservas: null, notificacoes: options.consumers === 1 ? null : {} };
  let cleanupResult = null;
  let reservas, notices, admin, rabbit, inspectChannel, queueInspector, dedupPublisher;
  let workerR = null, workerNs = [];
  let workersStarted = { reservas: false, notificacoes: false };
  let workersStopped = { reservas: true, notificacoes: true };
  let creationAttempted = false;
  let enteredProcessingStage = false;
  let primaryError = null;
  let failureDiagnostic = null;
  const started = now();

  diagnostic.identifiers({ execucao_id: runId, eventos_planejados: options.events });

  function applyObservedLogs(rec) {
    const pubObs = observedPubByEventId.get(rec.event_id);
    if (pubObs) {
      if (pubObs.publicadoOk && !rec.pub_stdout_ok) {
        rec.pub_stdout_ok = true;
        rec.t_pub_log = pubObs.ts;
      }
      if (pubObs.failures > pubObs.countedFailures) {
        failures.falhas_publicacao += pubObs.failures - pubObs.countedFailures;
        pubObs.countedFailures = pubObs.failures;
      }
    }
    const consObs = observedConsByEventId.get(rec.event_id);
    if (consObs) {
      if (consObs.processedCount > rec.cons_processed_count) {
        const previous = rec.cons_processed_count;
        rec.cons_processed_count = consObs.processedCount;
        if (!rec.cons_stdout_ok) {
          rec.cons_stdout_ok = true;
          rec.t_cons_log = consObs.tsProcessed;
        }
        if (consObs.processedCount > 1) {
          failures.duplicatas_reprocessadas += consObs.processedCount - Math.max(1, previous);
        }
      }
      if (consObs.dedupCount > rec.dedup_stdout_count) {
        rec.dedup_stdout_count = consObs.dedupCount;
        if (rec.t_dedup_cons_log === null) rec.t_dedup_cons_log = consObs.tsDedup;
      }
    }
  }

  function watch(worker, name) {
    if (worker.child?.stdout) {
      createInterface({ input: worker.child.stdout }).on('line', line => {
        const safe = sanitizeWorkerLine(line);
        if (!safe) return;
        const ts = now();
        diagnostic.log({ tipo: 'worker', worker: name, ...safe, tempo_ms: round1(ts - started) });
        if (name === 'reservas' && safe.event_id) {
          const entry = observedPubByEventId.get(safe.event_id) || { publicadoOk: false, ts: null, failures: 0, countedFailures: 0 };
          if (safe.publicado === true && !entry.publicadoOk) {
            entry.publicadoOk = true;
            entry.ts = ts;
          } else if (safe.publicado === false) {
            entry.failures++;
          }
          observedPubByEventId.set(safe.event_id, entry);
          const rec = recordByEventId.get(safe.event_id);
          if (rec) applyObservedLogs(rec);
        }
        if (name.startsWith('notificacoes')) {
          if (safe.status === 'retry_agendado') failures.retries_consumo++;
          if (safe.status === 'quarentena') failures.quarentena_broker++;
          if (safe.status === 'erro_consumidor') failures.erros_consumidor++;
          if (safe.event_id) {
            const entry = observedConsByEventId.get(safe.event_id) || { processedCount: 0, tsProcessed: null, dedupCount: 0, tsDedup: null };
            if (safe.status === 'processado') {
              entry.processedCount++;
              const record = recordByEventId.get(safe.event_id);
              if (record && !record.consumidor) record.consumidor = name;
              if (entry.tsProcessed === null) entry.tsProcessed = ts;
            } else if (safe.status === 'duplicado_ignorado') {
              entry.dedupCount++;
              if (entry.tsDedup === null) entry.tsDedup = ts;
            }
            observedConsByEventId.set(safe.event_id, entry);
            const rec = recordByEventId.get(safe.event_id);
            if (rec) applyObservedLogs(rec);
          }
        }
      });
    }
    if (worker.child?.stderr) {
      createInterface({ input: worker.child.stderr }).on('line', () => {
        diagnostic.log({ tipo: 'worker_stderr', worker: name, mensagem: 'Saída de erro omitida por segurança' });
      });
    }
  }

  async function waitFor(label, check) {
    const deadline = now() + options.timeoutMs;
    while (now() < deadline) {
      const value = await check();
      if (value) return value;
      await sleep(options.pollMs);
    }
    throw new Error(`TIMEOUT_${label}`);
  }

  async function stopWorker(name, worker) {
    if (!worker) return null;
    const start = now();
    try {
      let result = await worker.shutdown();
      if (result.status === 'timeout') {
        diagnostic.log({ tipo: 'shutdown', worker: name, status: 'timeout', tempo_ms: elapsed(start) });
        result = await worker.force();
      }
      const validStatus = result.status === 'gracioso' || result.status === 'incompleto' || result.status === 'forcado';
      const resultHasExit = result.code !== null || result.signal !== null || result.error === 'SPAWN_ERROR';
      const childHasExit = !worker.child || !('exitCode' in worker.child)
        || worker.child.exitCode !== null || worker.child.signalCode !== null;
      const confirmedStopped = validStatus && resultHasExit && childHasExit;
      if (name.startsWith('notificacoes')) workersStopped.notificacoes = workersStopped.notificacoes && confirmedStopped;
      else workersStopped[name] = confirmedStopped;
      const summary = { ...result, saida_confirmada: confirmedStopped, tempo_ms: elapsed(start) };
      if (name.startsWith('notificacoes')) {
        if (options.consumers === 1) shutdownResults.notificacoes = summary;
        else shutdownResults.notificacoes[name] = summary;
      }
      else shutdownResults[name] = summary;
      diagnostic.log({ tipo: 'shutdown', worker: name, ...summary });
      return summary;
    } catch (error) {
      if (name.startsWith('notificacoes')) workersStopped.notificacoes = false;
      else workersStopped[name] = false;
      const summary = { status: 'falha_encerramento', saida_confirmada: false, tempo_ms: elapsed(start) };
      if (name.startsWith('notificacoes')) {
        if (options.consumers === 1) shutdownResults.notificacoes = summary;
        else shutdownResults.notificacoes[name] = summary;
      }
      else shutdownResults[name] = summary;
      diagnostic.log({ tipo: 'shutdown', worker: name, ...summary });
      throw error;
    }
  }

  function refreshDerivedLatencies() {
    for (const r of records) {
      if (r.t_created !== null && r.t_create_start !== null) r.create_ms = round1(r.t_created - r.t_create_start);
      if (r.t_pub_log !== null && r.t_create_start !== null) r.submissao_ate_log_publicacao_ms = round1(r.t_pub_log - r.t_create_start);
      if (r.t_pub_log !== null && r.t_created !== null) r.retorno_criacao_ate_log_publicacao_ms = round1(r.t_pub_log - r.t_created);
      if (r.t_cons_log !== null && r.t_created !== null) r.retorno_criacao_ate_log_consumo_ms = round1(r.t_cons_log - r.t_created);
      if (r.t_cons_log !== null && r.t_pub_log !== null) r.delta_log_publicacao_para_log_consumo_ms = round1(r.t_cons_log - r.t_pub_log);
      if (r.t_cons_log !== null && r.t_create_start !== null) r.ponta_a_ponta_ms = round1(r.t_cons_log - r.t_create_start);
      if (r.t_dedup_cons_log !== null && r.t_dedup_sent !== null) r.deduplicacao_envio_ate_log_ms = round1(r.t_dedup_cons_log - r.t_dedup_sent);
    }
  }

  function assertQueueClean(queueSnapshot, { expectedConsumers, errorPrefix }) {
    const authoritativeConsumers = typeof queueSnapshot.amqp_check_queue_consumers === 'number'
      ? queueSnapshot.amqp_check_queue_consumers
      : queueSnapshot.consumers;
    const authoritativeReady = typeof queueSnapshot.amqp_check_queue_ready === 'number'
      ? queueSnapshot.amqp_check_queue_ready
      : queueSnapshot.messages_ready;
    assert.equal(authoritativeConsumers, expectedConsumers, `${errorPrefix}_CONSUMIDORES_INESPERADOS`);
    assert.equal(authoritativeReady, 0, `${errorPrefix}_MENSAGENS_PRONTAS_INESPERADAS`);
    if (queueSnapshot.unacknowledged_verificado) {
      assert.equal(queueSnapshot.messages_unacknowledged, 0, `${errorPrefix}_MENSAGENS_NAO_CONFIRMADAS_INESPERADAS`);
    }
  }

  try {
    diagnostic.stage('Validação de configuração');
    const cfg = configFn(env);
    assert.ok(cfg.ca, 'CA obrigatória');
    const opt = url => ({ DATABASE_URL: url, PG_CA_CERT_PATH: cfg.ca });
    reservas = createPoolFn(opt(cfg.reservas));
    notices = createPoolFn(opt(cfg.notificacoes));
    admin = createPoolFn(opt(cfg.admin));

    for (const [name, pool, expected] of [['reservas', reservas, 'reservas_app'], ['notificacoes', notices, 'notificacoes_app']]) {
      diagnostic.stage(`Pré-verificação PostgreSQL ${name}`);
      const { rows: [r] } = await pool.query('SELECT current_user AS usuario,current_database() AS banco,s.ssl,s.version FROM pg_stat_ssl s WHERE s.pid=pg_backend_pid()');
      assert.equal(r.usuario, expected);
      assert.equal(r.banco, 'postgres');
      assert.equal(r.ssl, true);
      assert.equal(r.version, 'TLSv1.3');
    }

    diagnostic.stage('Pré-verificação outbox');
    const { rows: [pending] } = await reservas.query('SELECT count(*)::int AS total FROM reservas.outbox WHERE publicada_em IS NULL');
    assert.equal(pending.total, 0, 'OUTBOX_NAO_VAZIA');

    diagnostic.stage('Pré-verificação conexão e filas RabbitMQ');
    rabbit = await connectAmqp(cfg.amqp);
    inspectChannel = await rabbit.createChannel();
    queueInspector = createQueueInspector({
      connection: rabbit,
      inspectChannel,
      amqpUrl: cfg.amqp,
      mgmtUrl: env.INTEGRATION_RABBITMQ_MGMT_URL || '',
      fetchImpl,
    });

    // Inspeciona filas ANTES de iniciar qualquer worker para impedir consumo de mensagens preexistentes.
    const preInitQueues = await queueInspector.snapshot('pre_inicializacao', { allowMissing: true });
    queueSnapshots.push(preInitQueues);
    diagnostic.log({ tipo: 'filas', ...preInitQueues });
    assertQueueClean(preInitQueues[NOTIFICATION_QUEUE], { expectedConsumers: 0, errorPrefix: 'PRE_INIT_PRINCIPAL' });
    assertQueueClean(preInitQueues[ERROR_QUEUE], { expectedConsumers: 0, errorPrefix: 'PRE_INIT_ERROS' });

    diagnostic.stage('Inicialização Notificações');
    const notificationDir = fileURLToPath(new URL('..', import.meta.url));
    workersStarted.notificacoes = true;
    workersStopped.notificacoes = false;
    for (let index = 1; index <= options.consumers; index++) {
      const name = `notificacoes-${index}`;
      const worker = startWorkerFn(fileURLToPath(new URL('../worker.js', import.meta.url)), {
        cwd: notificationDir,
        env: defaultWorkerEnv(cfg.notificacoes, cfg, env),
      });
      workerNs.push({ name, worker });
      watch(worker, name);
      await worker.ready();
    }

    const initialQueues = await queueInspector.snapshot('inicial');
    queueSnapshots.push(initialQueues);
    diagnostic.log({ tipo: 'filas', ...initialQueues });
    assertQueueClean(initialQueues[NOTIFICATION_QUEUE], { expectedConsumers: options.consumers, errorPrefix: 'INICIAL_PRINCIPAL' });
    assertQueueClean(initialQueues[ERROR_QUEUE], { expectedConsumers: 0, errorPrefix: 'INICIAL_ERROS' });

    diagnostic.stage('Inicialização Reservas');
    const reservasDir = fileURLToPath(new URL('../../reservas/', import.meta.url));
    workerR = startWorkerFn(fileURLToPath(new URL('../../reservas/worker.js', import.meta.url)), {
      cwd: reservasDir,
      env: defaultWorkerEnv(cfg.reservas, cfg, env),
    });
    workersStarted.reservas = true;
    workersStopped.reservas = false;
    watch(workerR, 'reservas');
    await workerR.ready();

    diagnostic.stage(`Submissão concorrente de ${options.events} criações`);
    const repo = createReservasRepo(reservas);
    creationAttempted = true;
    const batchStart = now();
    const settled = await Promise.allSettled(records.map(async rec => {
      rec.t_create_start = now();
      const created = await repo.create({
        sala_id: rec.sala_id,
        inicio: rec.inicio,
        fim: rec.fim,
        participante_ids: rec.participante_ids,
      }, rec.responsavel_id, rec.correlation_id);
      rec.t_created = now();
      rec.reserva_id = created.reserva_id;
      rec.criado_ok = true;
      createdReservationIds.push(created.reserva_id);
      return created;
    }));
    const batchCreatedEnd = now();
    timings.criacao_lote_ms = round1(batchCreatedEnd - batchStart);

    for (const outcome of settled) {
      if (outcome.status === 'rejected') failures.falhas_criacao++;
    }
    diagnostic.identifiers({ reserva_ids: [...createdReservationIds] });

    if (createdReservationIds.length > 0) {
      const { rows: outboxEvents } = await reservas.query(
        'SELECT event_id, reservation_id, payload FROM reservas.outbox WHERE reservation_id = ANY($1::uuid[]) AND event_type = $2',
        [createdReservationIds, 'reserva.confirmada'],
      );
      const byRes = new Map(outboxEvents.map(row => [row.reservation_id, row]));
      for (const rec of records) {
        if (!rec.reserva_id) continue;
        const ev = byRes.get(rec.reserva_id);
        if (ev) {
          rec.event_id = ev.event_id;
          rec.payload = ev.payload;
          recordByEventId.set(ev.event_id, rec);
          knownEventIds.push(ev.event_id);
          applyObservedLogs(rec);
        }
      }
      diagnostic.identifiers({ event_ids: [...knownEventIds] });
    }

    if (failures.falhas_criacao > 0) {
      throw new Error(`FALHA_PARCIAL_CRIACAO_${failures.falhas_criacao}_DE_${options.events}`);
    }
    assert.equal(knownEventIds.length, options.events, 'OUTBOX_INCOMPLETA');

    enteredProcessingStage = true;
    diagnostic.stage('Publicação e confirmação via worker de Reservas');
    await waitFor('PUBLICACAO', async () => {
      const { rows } = await reservas.query(
        'SELECT event_id, criada_em, publicada_em, tentativas, falhou_em FROM reservas.outbox WHERE event_id = ANY($1::uuid[])',
        [knownEventIds],
      );
      let allPublished = rows.length === knownEventIds.length;
      let anyQuarantined = false;
      for (const row of rows) {
        const rec = recordByEventId.get(row.event_id);
        if (!rec) continue;
        rec.tentativas_outbox = row.tentativas;
        if (row.falhou_em) {
          rec.quarentena_outbox = true;
          anyQuarantined = true;
          allPublished = false;
        }
        if (row.publicada_em && row.criada_em) {
          const dbDelta = Date.parse(row.publicada_em) - Date.parse(row.criada_em);
          if (Number.isFinite(dbDelta)) rec.banco_outbox_ate_publicada_ms = round1(dbDelta);
        }
        if (row.publicada_em && rec.pub_stdout_ok) {
          rec.publicado_ok = true;
        } else {
          allPublished = false;
        }
      }
      if (anyQuarantined) throw new Error('OUTBOX_QUARENTENA');
      return allPublished;
    });

    const pubTimes = records.map(r => r.t_pub_log).filter(Number.isFinite);
    if (pubTimes.length >= 2) timings.drenagem_outbox_ativa_ms = round1(Math.max(...pubTimes) - Math.min(...pubTimes));

    diagnostic.stage('Consumo e persistência via worker de Notificações');
    await waitFor('CONSUMO_E_PERSISTENCIA', async () => {
      if (failures.erros_consumidor > 0) throw new Error('ERRO_CONSUMIDOR');
      if (failures.quarentena_broker > 0) throw new Error('EVENTO_EM_QUARENTENA');
      const { rows } = await notices.query(
        'SELECT event_id, count(*)::int AS total FROM notificacoes.avisos WHERE event_id = ANY($1::uuid[]) GROUP BY event_id',
        [knownEventIds],
      );
      const countMap = new Map(rows.map(r => [r.event_id, r.total]));
      let allConsumed = true;
      let anyDuplicate = false;
      for (const rec of records) {
        const total = countMap.get(rec.event_id) ?? 0;
        rec.avisos_no_banco = total;
        if (total > 1) {
          anyDuplicate = true;
          allConsumed = false;
        } else if (total === 1 && rec.cons_stdout_ok) {
          rec.consumido_ok = true;
        } else {
          allConsumed = false;
        }
      }
      if (anyDuplicate) throw new Error('AVISO_DUPLICADO');
      return allConsumed;
    });

    const consTimes = records.map(r => r.t_cons_log).filter(Number.isFinite);
    if (consTimes.length >= 2) timings.drenagem_consumo_ativa_ms = round1(Math.max(...consTimes) - Math.min(...consTimes));
    if (consTimes.length) timings.processamento_principal_total_ms = round1(Math.max(...consTimes) - batchStart);

    const afterConsumeQueues = await waitFor('DRENAGEM_FILA_CONSUMO', async () => {
      const snap = await queueInspector.snapshot('apos_consumo');
      const readyZero = snap[NOTIFICATION_QUEUE].messages_ready === 0;
      const unackedZero = !snap[NOTIFICATION_QUEUE].unacknowledged_verificado
        || snap[NOTIFICATION_QUEUE].messages_unacknowledged === 0;
      return readyZero && unackedZero ? snap : null;
    });
    queueSnapshots.push(afterConsumeQueues);
    diagnostic.log({ tipo: 'filas', ...afterConsumeQueues });
    assertQueueClean(afterConsumeQueues[ERROR_QUEUE], { expectedConsumers: 0, errorPrefix: 'APOS_CONSUMO_ERROS' });

    if (options.dedup) {
      diagnostic.stage(`Deduplicação sob republicação simultânea de ${options.events} eventos`);
      for (const rec of records) {
        assert.ok(rec.payload && typeof rec.payload === 'object', 'PAYLOAD_ORIGINAL_AUSENTE');
        assert.equal(rec.payload.event_id, rec.event_id, 'PAYLOAD_EVENT_ID_DIVERGENTE');
        assert.equal(rec.payload.reservation_id, rec.reserva_id, 'PAYLOAD_RESERVATION_ID_DIVERGENTE');
        assert.equal(rec.payload.event_type, 'reserva.confirmada', 'PAYLOAD_EVENT_TYPE_DIVERGENTE');
      }

      dedupPublisher = createDedupPublisher(rabbit, cfg.amqp);
      const dedupStart = now();
      const repubSettled = await Promise.allSettled(records.map(async rec => {
        rec.t_dedup_sent = now();
        await dedupPublisher.publish(rec.payload);
      }));
      for (const outcome of repubSettled) {
        if (outcome.status === 'rejected') failures.falhas_deduplicacao++;
      }
      assert.equal(failures.falhas_deduplicacao, 0, 'FALHA_REPUBLICACAO_DEDUP');

      await waitFor('DEDUPLICACAO', async () => {
        if (failures.erros_consumidor > 0) throw new Error('ERRO_CONSUMIDOR');
        if (failures.quarentena_broker > 0) throw new Error('EVENTO_EM_QUARENTENA');
        if (failures.duplicatas_reprocessadas > 0) throw new Error('DUPLICATA_REPROCESSADA_COMO_NOVA');
        return records.every(r => r.dedup_stdout_count >= 1);
      });

      const { rows: afterDedupRows } = await notices.query(
        'SELECT event_id, count(*)::int AS total FROM notificacoes.avisos WHERE event_id = ANY($1::uuid[]) GROUP BY event_id',
        [knownEventIds],
      );
      const afterDedupMap = new Map(afterDedupRows.map(r => [r.event_id, r.total]));
      for (const rec of records) {
        const total = afterDedupMap.get(rec.event_id) ?? 0;
        rec.avisos_no_banco = total;
        if (total !== 1 || rec.dedup_stdout_count !== 1) {
          failures.falhas_deduplicacao++;
        } else {
          rec.dedup_ok = true;
        }
      }
      assert.equal(failures.falhas_deduplicacao, 0, 'DEDUPLICACAO_INCONSISTENTE');
      const dedupTimes = records.map(r => r.t_dedup_cons_log).filter(Number.isFinite);
      if (dedupTimes.length) timings.deduplicacao_total_ms = round1(Math.max(...dedupTimes) - dedupStart);

      await dedupPublisher.close();
      dedupPublisher = null;

      const afterDedupQueues = await waitFor('DRENAGEM_FILA_DEDUP', async () => {
        const snap = await queueInspector.snapshot('apos_deduplicacao');
        const readyZero = snap[NOTIFICATION_QUEUE].messages_ready === 0;
        const unackedZero = !snap[NOTIFICATION_QUEUE].unacknowledged_verificado
          || snap[NOTIFICATION_QUEUE].messages_unacknowledged === 0;
        return readyZero && unackedZero ? snap : null;
      });
      queueSnapshots.push(afterDedupQueues);
      diagnostic.log({ tipo: 'filas', ...afterDedupQueues });
      assertQueueClean(afterDedupQueues[ERROR_QUEUE], { expectedConsumers: 0, errorPrefix: 'APOS_DEDUP_ERROS' });
    }

    diagnostic.stage('Encerramento Reservas');
    const pendingR = workerR;
    workerR = null;
    const stopR = await stopWorker('reservas', pendingR);
    assert.equal(stopR.status, 'gracioso');
    assert.equal(stopR.saida_confirmada, true);

    diagnostic.stage('Encerramento Notificações');
    const pendingNs = workerNs;
    workerNs = [];
    workersStopped.notificacoes = true;
    for (const { name, worker } of pendingNs) {
      const stopN = await stopWorker(name, worker);
      assert.equal(stopN.status, 'gracioso');
      assert.equal(stopN.saida_confirmada, true);
    }

    diagnostic.stage('Verificação final das filas sem consumidores');
    const finalQueues = await queueInspector.snapshot('apos_encerramento_workers');
    queueSnapshots.push(finalQueues);
    diagnostic.log({ tipo: 'filas', ...finalQueues });
    assertQueueClean(finalQueues[NOTIFICATION_QUEUE], { expectedConsumers: 0, errorPrefix: 'FINAL_PRINCIPAL' });
    assertQueueClean(finalQueues[ERROR_QUEUE], { expectedConsumers: 0, errorPrefix: 'FINAL_ERROS' });
  } catch (error) {
    const etapa = diagnostic.currentStage();
    primaryError = diagnostic.error('falha_principal', error);
    failureDiagnostic = { etapa, mensagem: primaryError.message, codigo: primaryError.code ?? null };
  } finally {
    try { await dedupPublisher?.close(); } catch (error) { diagnostic.error('falha_fechamento_publisher', error); }

    if (workerNs.length) workersStopped.notificacoes = true;
    for (const [name, worker] of [['reservas', workerR], ...workerNs.map(({ name, worker }) => [name, worker])]) {
      if (worker) {
        if (name === 'reservas') workerR = null;
        if (name.startsWith('notificacoes')) workerNs = workerNs.filter(entry => entry.worker !== worker);
        try { await stopWorker(name, worker); }
        catch (error) {
          if (name.startsWith('notificacoes')) workersStopped.notificacoes = false;
          else workersStopped[name] = false;
          diagnostic.error('falha_encerramento', error);
        }
      }
    }

    const safeToClean = (!workersStarted.reservas || workersStopped.reservas)
      && (!workersStarted.notificacoes || workersStopped.notificacoes);

    if (admin) {
      diagnostic.stage('Limpeza dos registros sintéticos');
      if (!creationAttempted && createdReservationIds.length === 0) {
        cleanupResult = {
          estado: 'nao_necessaria',
          motivo: 'nenhuma_tentativa_de_criacao',
          reservas_alvo: 0,
          reservas_ambiguas_recuperadas: 0,
          eventos_alvo: 0,
          removidos: { avisos: 0, outbox: 0, reserva_participantes: 0, reservas: 0 },
          residuais: { avisos: 0, outbox: 0, reserva_participantes: 0, reservas: 0 },
        };
        diagnostic.log({ tipo: 'limpeza', ...cleanupResult });
      } else if (safeToClean) {
        try {
          cleanupResult = await cleanupSyntheticRecords(admin, {
            reservationIds: createdReservationIds,
            knownEventIds,
            salaIds: records.map(r => r.sala_id),
            responsavelIds: records.map(r => r.responsavel_id),
          });
          diagnostic.log({ tipo: 'limpeza', ...cleanupResult });
        } catch (error) {
          const safeErr = diagnostic.error('falha_limpeza', error);
          cleanupResult = { estado: 'falhou', erro: safeErr.message, reserva_ids: createdReservationIds, event_ids: knownEventIds };
          if (!primaryError) {
            primaryError = safeErr;
            failureDiagnostic = { etapa: diagnostic.currentStage(), mensagem: safeErr.message, codigo: safeErr.code ?? null };
          }
        }
      } else {
        cleanupResult = {
          estado: 'nao_executada_workers_ativos',
          reserva_ids: createdReservationIds,
          event_ids: knownEventIds,
          sala_ids: records.map(r => r.sala_id),
        };
        diagnostic.log({ tipo: 'limpeza', ...cleanupResult });
      }
    }

    try { await inspectChannel?.close(); } catch { /* canal já fechado */ }
    try { await rabbit?.close(); } catch (error) { diagnostic.error('falha_fechamento_amqp', error); }
    await Promise.allSettled([reservas?.end(), notices?.end(), admin?.end()]);
  }

  failures.retries_outbox = records.reduce((acc, r) => acc + Math.max(0, (r.tentativas_outbox ?? 0) - 1), 0);
  failures.quarentena_outbox = records.filter(r => r.quarentena_outbox).length;
  failures.duplicatas_db = records.filter(r => r.avisos_no_banco > 1).length;
  failures.perdas = enteredProcessingStage ? records.filter(r => r.criado_ok && !r.consumido_ok).length : 0;
  failures.nao_processados_por_aborto = enteredProcessingStage ? 0 : records.filter(r => r.criado_ok).length;
  failures.reservas_ambiguas_recuperadas_na_limpeza = cleanupResult?.reservas_ambiguas_recuperadas ?? 0;

  refreshDerivedLatencies();
  timings.execucao_completa_ms = elapsed(started);

  const report = buildSummaryReport({
    runId,
    options,
    records,
    timings,
    failures,
    queueSnapshots,
    shutdownResults,
    cleanupResult,
    approved: !primaryError,
  });
  report.diagnostico_falha = failureDiagnostic;
  diagnostic.log(report);
  return { report, error: primaryError };
}

export function sanitizeReport(value, env = process.env) {
  const secrets = [];
  for (const [key, item] of Object.entries(env)) {
    if (!/(?:URL|PASSWORD|SENHA|TOKEN|SECRET|AUTH)/i.test(key) || typeof item !== 'string' || !item) continue;
    secrets.push(item);
    try {
      const url = new URL(item);
      if (url.password) secrets.push(url.password, decodeURIComponent(url.password));
      if (url.username && url.password) secrets.push(`${url.username}:${url.password}`);
    } catch { /* A variável pode não ser uma URL. */ }
  }
  secrets.sort((a, b) => b.length - a.length);
  function clean(item, key = '') {
    if (/(?:password|passwd|senha|token|secret|authorization|credencial|credential|database_url|amqp_url)/i.test(key)) return '[REDACTED]';
    if (typeof item === 'string') {
      let text = item;
      for (const secret of secrets) if (secret) text = text.split(secret).join('[REDACTED]');
      return text.replace(/\b(?:postgres(?:ql)?|amqps?|https?):\/\/[^\s"'<>]+/gi, '[URL REDACTED]')
        .replace(/(authorization\s*["']?\s*[:=]\s*["']?)(?:bearer|basic)\s+[^\s,;"']+/gi, '$1[REDACTED]')
        .replace(/\b(password|passwd|senha|token|secret)\s*["']?\s*[:=]\s*["']?[^\s,;"']+/gi, '$1=[REDACTED]');
    }
    if (Array.isArray(item)) return item.map(entry => clean(entry));
    if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item).map(([name, entry]) => [name, clean(entry, name)]));
    return item;
  }
  return clean(value);
}

export async function persistLoadReport(report, { env = process.env, directory = fileURLToPath(new URL('../../../../documentos/evidencias-middleware/', import.meta.url)), date = new Date(), uuid = randomUUID } = {}) {
  const timestamp = date.toISOString().replace(/[:.]/g, '-');
  const filename = `workers-load-${report.eventos_planejados}-${timestamp}-${uuid()}.json`;
  const path = join(directory, filename);
  await mkdir(directory, { recursive: true });
  await writeFile(path, `${JSON.stringify(sanitizeReport(report, env), null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
  return path;
}

export function compactLoadSummary(report, path) {
  const latency = report.latencias_ms?.ponta_a_ponta ?? {};
  return {
    estado: report.estado,
    diagnostico_falha: report.diagnostico_falha ?? null,
    criados: report.contagens?.criados,
    publicados: report.contagens?.publicados,
    consumidos: report.contagens?.consumidos_e_persistidos,
    deduplicados: report.contagens?.deduplicados_ignorados,
    falhas: report.falhas,
    throughput_eventos_por_segundo: report.throughput_eventos_por_segundo,
    ponta_a_ponta_ms: { p50: latency.p50_ms ?? null, p95: latency.p95_ms ?? null, p99: latency.p99_ms ?? null },
    relatorio: path,
  };
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  const options = parseArgs(process.argv.slice(2));
  const failures = [];
  const { report, error } = await runWorkersLoad(options, { write(line) {
    try {
      const item = JSON.parse(line);
      if (typeof item.tipo === 'string' && item.tipo.startsWith('falha_')) failures.push(item);
    } catch { /* Diagnóstico inválido não é exibido como texto livre. */ }
  } });
  report.diagnostico_falhas = failures;
  let path;
  try { path = await persistLoadReport(report); }
  catch (writeError) {
    const code = typeof writeError?.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(writeError.code) ? writeError.code : 'ERRO_GRAVACAO';
    console.error(`Relatório não foi persistido (código ${code}).`);
    process.exitCode = 1;
  }
  console.log(JSON.stringify(compactLoadSummary(sanitizeReport(report), path ?? null)));
  if (error) process.exitCode = 1;
}
