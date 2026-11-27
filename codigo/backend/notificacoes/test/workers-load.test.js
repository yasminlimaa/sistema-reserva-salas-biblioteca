import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtemp, readFile, writeFile, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  NOTIFICATION_QUEUE,
  ERROR_QUEUE,
  parseArgs,
  buildLoadCases,
  percentileNearestRank,
  summarizeSeries,
  computeThroughput,
  validateManagementUrl,
  createQueueInspector,
  sanitizeWorkerLine,
  cleanupSyntheticRecords,
  createConfirmPublisher,
  runWorkersLoad,
  sanitizeReport,
  persistLoadReport,
  compactLoadSummary,
} from '../integration/workers-load.mjs';

const VALID_ENV = {
  INTEGRATION_RESERVAS_DATABASE_URL: 'postgresql://reservas_app:segredo1@127.0.0.1:55432/postgres',
  INTEGRATION_NOTIFICACOES_DATABASE_URL: 'postgresql://notificacoes_app:segredo2@127.0.0.1:55432/postgres',
  INTEGRATION_ADMIN_DATABASE_URL: 'postgresql://postgres:segredo3@127.0.0.1:55432/postgres',
  INTEGRATION_AMQP_URL: 'amqp://biblioteca_integracao:segredo4@127.0.0.1:5672/biblioteca-integracao-local',
  INTEGRATION_PG_CA_CERT_PATH: 'C:\\certs\\fake-ca.pem',
};

function makeCleanHarness({
  events = 10,
  dedup = true,
  mgmtAvailable = true,
  preInitQueues = null,
  amqpCheckQueueHook = null,
  mgmtFetchHook = null,
  createHook = null,
  outboxPollHook = null,
  avisosPollHook = null,
  workerRHook = null,
  workerNHook = null,
  dedupPublishHook = null,
} = {}) {
  const state = {
    reservas: new Map(),
    participantes: new Map(),
    outbox: new Map(),
    avisos: new Map(),
    republishedPayloads: [],
    workerRRunning: false,
    workerNRunning: false,
    workerNStarted: false,
    clock: 1000,
    seq: 0,
  };
  const nextUuid = () => {
    state.seq++;
    return `00000000-0000-4000-8000-${String(state.seq).padStart(12, '0')}`;
  };
  const now = () => { state.clock += 5; return state.clock; };

  function makeWorker(name) {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const base = {
      child: { stdout, stderr, exitCode: null, signalCode: null },
      async ready() {
        if (name === 'reservas') state.workerRRunning = true;
        if (name === 'notificacoes') { state.workerNRunning = true; state.workerNStarted = true; }
      },
      async shutdown() {
        if (name === 'reservas') state.workerRRunning = false;
        if (name === 'notificacoes') state.workerNRunning = false;
        base.child.exitCode = 0;
        stdout.end();
        stderr.end();
        return { status: 'gracioso', code: 0, signal: null };
      },
      async force() {
        if (name === 'reservas') state.workerRRunning = false;
        if (name === 'notificacoes') state.workerNRunning = false;
        base.child.signalCode = 'SIGKILL';
        stdout.end();
        stderr.end();
        return { status: 'forcado', code: null, signal: 'SIGKILL' };
      },
      emitLine(obj) { stdout.write(`${JSON.stringify(obj)}\n`); },
    };
    return base;
  }

  let workerR, workerN;
  const pools = {
    reservas: {
      async query(sql, params) {
        if (sql.includes('pg_stat_ssl')) return { rows: [{ usuario: 'reservas_app', banco: 'postgres', ssl: true, version: 'TLSv1.3' }] };
        if (sql.includes('count(*)')) {
          const pending = [...state.outbox.values()].filter(r => !r.publicada_em).length;
          return { rows: [{ total: pending }] };
        }
        if (sql.includes('FROM reservas.outbox WHERE reservation_id = ANY')) {
          const ids = new Set(params[0]);
          return { rows: [...state.outbox.values()].filter(r => ids.has(r.reservation_id)) };
        }
        if (sql.includes('FROM reservas.outbox WHERE event_id = ANY')) {
          const ids = new Set(params[0]);
          const rows = [...state.outbox.values()].filter(r => ids.has(r.event_id));
          if (outboxPollHook) return outboxPollHook({ rows, state, workerR, workerN });
          for (const row of rows) {
            if (!row.publicada_em) {
              row.publicada_em = new Date(Date.parse(row.criada_em) + 15).toISOString();
              row.tentativas = 1;
              workerR.emitLine({ event_id: row.event_id, publicado: true });
            }
          }
          return { rows };
        }
        throw new Error(`SQL reservas inesperado: ${sql}`);
      },
      async end() {},
    },
    notificacoes: {
      async query(sql, params) {
        if (sql.includes('pg_stat_ssl')) return { rows: [{ usuario: 'notificacoes_app', banco: 'postgres', ssl: true, version: 'TLSv1.3' }] };
        if (sql.includes('FROM notificacoes.avisos WHERE event_id = ANY')) {
          const ids = new Set(params[0]);
          if (avisosPollHook) return avisosPollHook({ ids, state, workerN, nextUuid });
          for (const eventId of ids) {
            if (!state.avisos.has(eventId)) {
              const out = state.outbox.get(eventId);
              const avisoId = nextUuid();
              state.avisos.set(eventId, [{ aviso_id: avisoId, event_id: eventId, reservation_id: out.reservation_id }]);
              workerN.emitLine({ status: 'processado', event_id: eventId, aviso_id: avisoId });
            }
          }
          return { rows: [...ids].map(id => ({ event_id: id, total: (state.avisos.get(id) || []).length })) };
        }
        throw new Error(`SQL notificacoes inesperado: ${sql}`);
      },
      async end() {},
    },
    admin: {
      async connect() {
        return {
          async query(sql, params = []) {
            if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
            if (sql.includes('SELECT reserva_id FROM reservas.reservas')) {
              const resIds = new Set(params[0] || []);
              const salaIds = new Set(params[1] || []);
              const respIds = new Set(params[2] || []);
              const rows = [...state.reservas.values()]
                .filter(r => resIds.has(r.reserva_id) || (salaIds.has(r.sala_id) && respIds.has(r.responsavel_id)))
                .map(r => ({ reserva_id: r.reserva_id }));
              return { rows };
            }
            if (sql.startsWith('SELECT event_id FROM reservas.outbox')) {
              const ids = new Set(params[0] || []);
              return { rows: [...state.outbox.values()].filter(r => ids.has(r.reservation_id)).map(r => ({ event_id: r.event_id })) };
            }
            if (sql.includes('DELETE FROM notificacoes.avisos')) {
              const resIds = new Set(params[0] || []);
              const evIds = new Set(params[1] || []);
              let removed = 0;
              for (const [evId, list] of [...state.avisos.entries()]) {
                if (evIds.has(evId) || list.some(a => resIds.has(a.reservation_id))) {
                  removed += list.length;
                  state.avisos.delete(evId);
                }
              }
              return { rowCount: removed };
            }
            if (sql.startsWith('DELETE FROM reservas.outbox')) {
              const resIds = new Set(params[0] || []);
              let removed = 0;
              for (const [evId, row] of [...state.outbox.entries()]) {
                if (resIds.has(row.reservation_id)) { removed++; state.outbox.delete(evId); }
              }
              return { rowCount: removed };
            }
            if (sql.startsWith('DELETE FROM reservas.reserva_participantes')) {
              const resIds = new Set(params[0] || []);
              let removed = 0;
              for (const id of resIds) {
                removed += (state.participantes.get(id) || []).length;
                state.participantes.delete(id);
              }
              return { rowCount: removed };
            }
            if (sql.startsWith('DELETE FROM reservas.reservas')) {
              const resIds = new Set(params[0] || []);
              let removed = 0;
              for (const id of resIds) {
                if (state.reservas.delete(id)) removed++;
              }
              return { rowCount: removed };
            }
            if (sql.includes('AS reserva_participantes')) {
              const resIds = new Set(params[0] || []);
              const evIds = new Set(params[1] || []);
              const salaIds = new Set(params[2] || []);
              const respIds = new Set(params[3] || []);
              const avisos = [...state.avisos.values()].flat()
                .filter(a => resIds.has(a.reservation_id) || evIds.has(a.event_id)).length;
              const outbox = [...state.outbox.values()]
                .filter(o => resIds.has(o.reservation_id) || evIds.has(o.event_id)).length;
              const part = [...resIds].reduce((acc, id) => acc + (state.participantes.get(id) || []).length, 0);
              const res = [...state.reservas.values()]
                .filter(r => resIds.has(r.reserva_id) || (salaIds.has(r.sala_id) && respIds.has(r.responsavel_id))).length;
              return { rows: [{ avisos, outbox, reserva_participantes: part, reservas: res }] };
            }
            throw new Error(`SQL admin inesperado: ${sql}`);
          },
          release() {},
        };
      },
      async end() {},
    },
  };

  const logs = [];
  const run = () => runWorkersLoad(
    { events, timeoutMs: 2500, pollMs: 10, dedup },
    {
      env: VALID_ENV,
      now,
      sleep: async () => {},
      uuid: nextUuid,
      write: line => logs.push(line),
      createPool(opt) {
        if (opt.DATABASE_URL.includes('reservas_app')) return pools.reservas;
        if (opt.DATABASE_URL.includes('notificacoes_app')) return pools.notificacoes;
        return pools.admin;
      },
      createReservasRepository() {
        return {
          async create(input, actorId, correlationId) {
            assert.equal(new Set(input.participante_ids).size, 3);
            assert.ok(input.participante_ids.includes(actorId));
            const persist = () => {
              const reservaId = nextUuid();
              const eventId = nextUuid();
              const criadaEm = new Date().toISOString();
              const payload = {
                event_id: eventId,
                event_type: 'reserva.confirmada',
                schema_version: 1,
                reservation_id: reservaId,
                occurred_at: criadaEm,
                correlation_id: correlationId,
                responsavel_id: actorId,
                room_id: input.sala_id,
                inicio: input.inicio,
                fim: input.fim,
                simulated: true,
              };
              state.reservas.set(reservaId, { reserva_id: reservaId, sala_id: input.sala_id, responsavel_id: actorId });
              state.participantes.set(reservaId, input.participante_ids);
              state.outbox.set(eventId, { event_id: eventId, reservation_id: reservaId, criada_em: criadaEm, publicada_em: null, tentativas: 0, falhou_em: null, payload });
              return { reserva_id: reservaId, event_id: eventId };
            };
            if (createHook) return createHook({ input, actorId, correlationId, persist, state, workerR, workerN });
            return { reserva_id: persist().reserva_id };
          },
        };
      },
      createPublisher() {
        return {
          async publish(payload) {
            state.republishedPayloads.push(payload);
            if (dedupPublishHook) return dedupPublishHook({ payload, state, workerN });
            const aviso = state.avisos.get(payload.event_id)?.[0];
            workerN.emitLine({ status: 'duplicado_ignorado', event_id: payload.event_id, aviso_id: aviso.aviso_id });
          },
          async close() {},
        };
      },
      startWorker(script) {
        if (script.includes('notificacoes')) {
          workerN = workerNHook ? workerNHook(makeWorker('notificacoes')) : makeWorker('notificacoes');
          return workerN;
        }
        workerR = workerRHook ? workerRHook(makeWorker('reservas')) : makeWorker('reservas');
        return workerR;
      },
      connectAmqp: async () => ({
        async createChannel() {
          return {
            on() {},
            async checkQueue(name) {
              if (!state.workerNStarted && preInitQueues && preInitQueues[name]) {
                const cfgQ = preInitQueues[name];
                if (cfgQ.missing) throw Object.assign(new Error('NOT_FOUND'), { code: 404 });
                return { queue: name, messageCount: cfgQ.ready ?? 0, consumerCount: cfgQ.consumers ?? 0 };
              }
              const defaultResult = {
                queue: name,
                messageCount: 0,
                consumerCount: name === NOTIFICATION_QUEUE && state.workerNRunning ? 1 : 0,
              };
              if (amqpCheckQueueHook) return amqpCheckQueueHook({ name, state, defaultResult });
              return defaultResult;
            },
            async close() {},
          };
        },
        async close() {},
      }),
      fetchImpl: async url => {
        const qName = url.includes(ERROR_QUEUE) ? ERROR_QUEUE : NOTIFICATION_QUEUE;
        if (!state.workerNStarted && preInitQueues && preInitQueues[qName]) {
          if (!mgmtAvailable) return { ok: false, status: 401 };
          const cfgQ = preInitQueues[qName];
          return {
            ok: true,
            async json() {
              return {
                messages_ready: cfgQ.ready ?? 0,
                messages_unacknowledged: cfgQ.unacked ?? 0,
                messages: (cfgQ.ready ?? 0) + (cfgQ.unacked ?? 0),
                consumers: cfgQ.consumers ?? 0,
              };
            },
          };
        }
        const defaultResponse = !mgmtAvailable
          ? { ok: false, status: 401 }
          : {
            ok: true,
            async json() {
              return {
                messages_ready: 0,
                messages_unacknowledged: 0,
                messages: 0,
                consumers: qName === NOTIFICATION_QUEUE && state.workerNRunning ? 1 : 0,
              };
            },
          };
        if (mgmtFetchHook) return mgmtFetchHook({ queueName: qName, url, state, defaultResponse });
        return defaultResponse;
      },
    },
  );

  return { state, logs, run };
}

test('relatório persistido mantém resultados completos e remove segredos, com nome único', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'workers-load-report-'));
  const report = {
    estado: 'aprovado', eventos_planejados: 500,
    contagens: { criados: 2, publicados: 2, consumidos_e_persistidos: 2, deduplicados_ignorados: 2 },
    latencias_ms: { ponta_a_ponta: { p50_ms: 4, p95_ms: 9, p99_ms: 10, valores_individuais_ms: [4, 9] } },
    throughput_eventos_por_segundo: { ponta_a_ponta_lote: 8 }, falhas: { perdas: 0 },
    filas: [{ checkpoint: 'fim', prontas: 0 }], encerramento_workers: { reservas: { status: 'gracioso' } },
    limpeza: { estado: 'concluida', residuais: 0 }, eventos: [{ event_id: 'sintetico', ponta_a_ponta_ms: 4 }],
    diagnostico_falhas: [{ mensagem: 'erro em amqp://user:secret@host/v e Authorization: Bearer abc-token e senha=segredo1' }],
    password: 'não deve ser gravada',
  };
  const paths = [];
  try {
    const options = { directory, env: { ...VALID_ENV, DEMO_TOKEN: 'abc-token' }, date: new Date('2026-11-26T12:34:56.789Z') };
    paths.push(await persistLoadReport(report, options));
    paths.push(await persistLoadReport(report, options));
    assert.notEqual(paths[0], paths[1]);
    assert.match(paths[0], /workers-load-500-2026-11-26T12-34-56-789Z-/);
    const raw = await readFile(paths[0], 'utf8');
    assert.doesNotMatch(raw, /segredo1|abc-token|amqp:\/\/user:secret|não deve ser gravada/);
    const stored = JSON.parse(raw);
    assert.deepEqual(stored.latencias_ms, report.latencias_ms);
    assert.deepEqual(stored.eventos, report.eventos);
    assert.deepEqual(stored.filas, report.filas);
    assert.deepEqual(stored.limpeza, report.limpeza);
    assert.deepEqual(stored.encerramento_workers, report.encerramento_workers);
    assert.equal(stored.password, '[REDACTED]');
    assert.deepEqual(compactLoadSummary(stored, paths[0]).ponta_a_ponta_ms, { p50: 4, p95: 9, p99: 10 });
  } finally {
    for (const path of paths) await unlink(path);
    await rmdir(directory);
  }
});

test('gravação falha explicitamente sem afirmar persistência', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'workers-load-fail-'));
  const file = join(directory, 'nao-e-diretorio');
  try {
    await writeFile(file, 'x');
    await assert.rejects(persistLoadReport({ eventos_planejados: 10 }, { directory: file }), error => ['EEXIST', 'ENOTDIR'].includes(error.code));
  } finally { await unlink(file); await rmdir(directory); }
});

test('arquivo existente nunca é sobrescrito', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'workers-load-exclusive-'));
  const options = { directory, env: {}, date: new Date('2026-11-26T12:34:56.789Z'), uuid: () => 'execucao-fixa' };
  let path;
  try {
    path = await persistLoadReport({ eventos_planejados: 10, estado: 'original' }, options);
    await assert.rejects(persistLoadReport({ eventos_planejados: 10, estado: 'substituto' }, options), { code: 'EEXIST' });
    assert.equal(JSON.parse(await readFile(path, 'utf8')).estado, 'original');
  } finally { if (path) await unlink(path); await rmdir(directory); }
});

test('relatório do ensaio simulado é gravado após a limpeza', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'workers-load-order-'));
  let path;
  try {
    const harness = makeCleanHarness();
    const { report, error } = await harness.run();
    assert.equal(error, null);
    assert.equal(harness.state.reservas.size, 0);
    path = await persistLoadReport(report, { directory, env: VALID_ENV });
    const stored = JSON.parse(await readFile(path, 'utf8'));
    assert.deepEqual(stored.limpeza, report.limpeza);
    assert.equal(stored.eventos.length, 10);
  } finally { if (path) await unlink(path); await rmdir(directory); }
});

test('sanitização recursiva mantém estrutura e remove URLs, senhas e autorizações', () => {
  const result = sanitizeReport({ eventos: [{ id: 1, mensagem: 'Authorization: Basic dXNlcjpwYXNz senha=oculta', token: 'abc' }], throughput: 20 }, {});
  assert.equal(result.eventos[0].id, 1);
  assert.equal(result.throughput, 20);
  assert.doesNotMatch(JSON.stringify(result), /dXNlcjpwYXNz|oculta|"abc"/);
});

test('parseArgs aceita --events=10, valida limites e recusa argumentos inválidos', () => {
  assert.deepEqual(parseArgs([]), { events: 10, timeoutMs: 30000, pollMs: 50, dedup: true });
  assert.deepEqual(parseArgs(['--events=10', '--timeout-ms=15000', '--poll-ms=25', '--no-dedup']), {
    events: 10, timeoutMs: 15000, pollMs: 25, dedup: false,
  });
  assert.throws(() => parseArgs(['--events=0']), /EVENTOS_INVALIDOS/);
  assert.throws(() => parseArgs(['--events=1001']), /EVENTOS_INVALIDOS/);
  assert.throws(() => parseArgs(['--unknown']), /Argumento desconhecido/);
});

test('buildLoadCases gera 10 reservas com 3 participantes distintos incluindo o responsável e sem sobreposição', () => {
  const cases = buildLoadCases(10);
  assert.equal(cases.length, 10);
  const allRooms = new Set();
  const allParticipants = new Set();
  for (const item of cases) {
    assert.equal(item.participante_ids.length, 3);
    assert.equal(new Set(item.participante_ids).size, 3);
    assert.ok(item.participante_ids.includes(item.responsavel_id));
    allRooms.add(item.sala_id);
    for (const p of item.participante_ids) allParticipants.add(p);
    assert.ok(Date.parse(item.fim) > Date.parse(item.inicio));
  }
  assert.equal(allRooms.size, 10);
  assert.equal(allParticipants.size, 30);
});

test('percentis nearest-rank para 10 amostras coincidem com o máximo e preservam os 10 valores individuais', () => {
  const values = [12, 25, 18, 30, 15, 40, 22, 19, 35, 100];
  const summary = summarizeSeries(values);
  assert.equal(summary.amostra, 10);
  assert.equal(summary.metodo_percentil, 'nearest-rank');
  assert.equal(summary.min_ms, 12);
  assert.equal(summary.p50_ms, 22);
  assert.equal(summary.p95_ms, 100);
  assert.equal(summary.p99_ms, 100);
  assert.equal(summary.max_ms, 100);
  assert.equal(summary.media_ms, 31.6);
  assert.deepEqual(summary.valores_individuais_ms, values);
  assert.match(summary.nota_percentil, /10 amostras.*nearest-rank.*p95 e p99 coincidem/i);
  assert.equal(percentileNearestRank([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95), 10);
  assert.equal(computeThroughput(10, 2500), 4);
});

test('validateManagementUrl aceita apenas 127.0.0.1:15672 local e recusa hosts, portas, paths e credenciais parciais', () => {
  assert.equal(validateManagementUrl('http://127.0.0.1:15672').hostname, '127.0.0.1');
  assert.equal(validateManagementUrl('http://127.0.0.1:15672/').port, '15672');
  assert.equal(validateManagementUrl('http://user:pass@127.0.0.1:15672').username, 'user');

  const invalid = [
    'http://externo:15672',
    'http://localhost:15672',
    'http://127.1:15672',
    'https://127.0.0.1:15672',
    'http://127.0.0.1:15673',
    'http://127.0.0.1:15672/api',
    'http://127.0.0.1:15672/?host=externo',
    'http://127.0.0.1:15672/#frag',
    'http://user:@127.0.0.1:15672',
    'http://:pass@127.0.0.1:15672',
    'http://user@127.0.0.1:15672',
    'http://@127.0.0.1:15672',
    'amqp://127.0.0.1:15672',
  ];
  for (const candidate of invalid) {
    assert.throws(() => validateManagementUrl(candidate), e => /RABBITMQ_MGMT/.test(e.message) && !e.message.includes('pass'));
  }
});

test('sanitizeWorkerLine aceita apenas campos seguros e descarta texto livre', () => {
  const uuid = '11111111-2222-4333-8444-555555555555';
  assert.deepEqual(
    sanitizeWorkerLine(JSON.stringify({ event_id: uuid, publicado: true, segredo: 'nao-deve-aparecer' })),
    { event_id: uuid, publicado: true },
  );
  assert.equal(sanitizeWorkerLine('linha livre com senha=123'), null);
  assert.equal(sanitizeWorkerLine(JSON.stringify({ event_id: 'invalido', status: 'desconhecido' })), null);
});

test('createQueueInspector não inventa messages_unacknowledged no fallback AMQP e nunca usa purge', async () => {
  let purgeCalled = false;
  const inspectChannel = {
    async checkQueue(name) {
      return { queue: name, messageCount: 0, consumerCount: 0 };
    },
    purgeQueue() { purgeCalled = true; },
  };

  const withoutMgmt = createQueueInspector({
    inspectChannel,
    amqpUrl: VALID_ENV.INTEGRATION_AMQP_URL,
    fetchImpl: async () => ({ ok: false, status: 401 }),
  });
  const snapAmqp = await withoutMgmt.snapshot('apos_encerramento_workers');
  // Mesmo com consumerCount === 0, fallback AMQP não inventa 0 para messages_unacknowledged.
  assert.equal(snapAmqp[NOTIFICATION_QUEUE].fonte, 'amqp_check_queue');
  assert.equal(snapAmqp[NOTIFICATION_QUEUE].messages_ready, 0);
  assert.equal(snapAmqp[NOTIFICATION_QUEUE].messages_unacknowledged, null);
  assert.equal(snapAmqp[NOTIFICATION_QUEUE].unacknowledged_verificado, false);
  assert.equal(snapAmqp[NOTIFICATION_QUEUE].motivo_fallback_management, 'HTTP_401');
  assert.equal(snapAmqp[ERROR_QUEUE].messages_unacknowledged, null);
  assert.equal(snapAmqp[ERROR_QUEUE].unacknowledged_verificado, false);
  assert.equal(purgeCalled, false);

  const withMgmt = createQueueInspector({
    inspectChannel,
    amqpUrl: VALID_ENV.INTEGRATION_AMQP_URL,
    fetchImpl: async () => ({
      ok: true,
      async json() { return { messages_ready: 0, messages_unacknowledged: 0, messages: 0, consumers: 0 }; },
    }),
  });
  const snapMgmt = await withMgmt.snapshot('apos_encerramento_workers');
  assert.equal(snapMgmt[NOTIFICATION_QUEUE].fonte, 'management_http');
  assert.equal(snapMgmt[NOTIFICATION_QUEUE].messages_unacknowledged, 0);
  assert.equal(snapMgmt[NOTIFICATION_QUEUE].unacknowledged_verificado, true);
  assert.equal(snapMgmt[ERROR_QUEUE].unacknowledged_verificado, true);
});

test('createConfirmPublisher respeita backpressure (drain), trata return não roteado e recupera falha de abertura', async () => {
  let openAttempts = 0;
  let closed = 0;
  let drainWaited = false;
  let returnMode = false;

  const fakeChannel = new EventEmitter();
  fakeChannel.publish = (_ex, _rk, _buf, opts, cb) => {
    if (returnMode) {
      queueMicrotask(() => {
        fakeChannel.emit('return', { properties: { messageId: opts.messageId } });
        cb(null);
      });
      return true;
    }
    queueMicrotask(() => cb(null));
    // Simula buffer cheio exigindo evento drain.
    setTimeout(() => { drainWaited = true; fakeChannel.emit('drain'); }, 5);
    return false;
  };
  fakeChannel.close = async () => { closed++; };

  const connection = {
    async createConfirmChannel() {
      openAttempts++;
      if (openAttempts === 1) throw new Error('FALHA_ABERTURA_INICIAL');
      return fakeChannel;
    },
  };

  const publisher = createConfirmPublisher(connection);
  const payload = { event_id: '20000000-0000-4000-8000-000000000001', event_type: 'reserva.confirmada' };

  await assert.rejects(() => publisher.publish(payload), /FALHA_ABERTURA_INICIAL/);
  await publisher.publish(payload);
  assert.equal(drainWaited, true);
  assert.equal(openAttempts, 2);

  returnMode = true;
  await assert.rejects(() => publisher.publish(payload), /MENSAGEM_NAO_ROTEADA/);
  await publisher.close();
  assert.equal(closed, 1);
});

test('200 confirmações concorrentes compartilham dispatcher e correlacionam return por messageId', async () => {
  const channel = new EventEmitter();
  const callbacks = new Map();
  channel.publish = (_exchange, _key, _body, options, cb) => { callbacks.set(options.messageId, cb); return true; };
  channel.close = async () => {};
  const publisher = createConfirmPublisher({ async createConfirmChannel() { return channel; } });
  const warnings = [];
  const onWarning = warning => { if (warning.name === 'MaxListenersExceededWarning') warnings.push(warning); };
  process.on('warning', onWarning);
  try {
    const results = Array.from({ length: 200 }, (_, i) => publisher.publish({ event_id: `evento-${i}`, event_type: 'reserva.confirmada' }).then(() => 'ok', error => error.message));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(callbacks.size, 200);
    assert.equal(channel.listenerCount('return'), 1);
    assert.equal(channel.listenerCount('drain'), 1);
    channel.emit('return', { properties: { messageId: 'evento-37' } });
    for (let i = 199; i >= 0; i--) callbacks.get(`evento-${i}`)(null);
    const settled = await Promise.all(results);
    assert.equal(settled[37], 'MENSAGEM_NAO_ROTEADA');
    assert.equal(settled.filter(value => value === 'ok').length, 199);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(warnings, []);
    await publisher.close();
    for (const name of ['return', 'drain', 'error', 'close']) assert.equal(channel.listenerCount(name), 0);
  } finally { process.off('warning', onWarning); }
});

test('NACK e exceção síncrona rejeitam apenas suas publicações', async () => {
  const channel = new EventEmitter();
  const callbacks = new Map();
  channel.publish = (_e, _k, _b, opts, cb) => { if (opts.messageId === 'throw') throw new Error('FALHA_PUBLICACAO'); callbacks.set(opts.messageId, cb); return true; };
  channel.close = async () => {};
  const publisher = createConfirmPublisher({ async createConfirmChannel() { return channel; } });
  const nack = publisher.publish({ event_id: 'nack' });
  const ok = publisher.publish({ event_id: 'ok' });
  const thrown = assert.rejects(publisher.publish({ event_id: 'throw' }), /FALHA_PUBLICACAO/);
  await new Promise(resolve => setImmediate(resolve));
  const rejected = assert.rejects(nack, /NACK/);
  callbacks.get('nack')(new Error('NACK')); callbacks.get('ok')(null);
  await Promise.all([rejected, ok, thrown]);
  await publisher.close();
});

test('fechamento ou erro de canal rejeita todas as confirmações pendentes', async () => {
  for (const kind of ['close', 'error']) {
    const channel = new EventEmitter();
    channel.publish = () => false;
    channel.close = async () => {};
    const publisher = createConfirmPublisher({ async createConfirmChannel() { return channel; } });
    const pending = Array.from({ length: 20 }, (_, i) => publisher.publish({ event_id: `e-${i}` }).then(() => 'sucesso', e => e.message));
    await new Promise(resolve => setImmediate(resolve));
    if (kind === 'error') channel.emit('error', new Error('ERRO_CANAL'));
    else channel.emit('close');
    assert.deepEqual(new Set(await Promise.all(pending)), new Set([kind === 'error' ? 'ERRO_CANAL' : 'CANAL_CONFIRM_CLOSED']));
    await publisher.close();
    for (const name of ['return', 'drain', 'error', 'close']) assert.equal(channel.listenerCount(name), 0);
  }
});

test('drain compartilhado e timeout não deixam promessas nem listeners pendentes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const channel = new EventEmitter();
  const callbacks = new Map();
  channel.publish = (_e, _k, _b, opts, cb) => { callbacks.set(opts.messageId, cb); return false; };
  channel.close = async () => {};
  const publisher = createConfirmPublisher({ async createConfirmChannel() { return channel; } });
  let done = false;
  const first = publisher.publish({ event_id: 'um' }).then(() => { done = true; });
  const second = publisher.publish({ event_id: 'dois' });
  await new Promise(resolve => setImmediate(resolve));
  callbacks.get('um')(null); callbacks.get('dois')(null);
  await Promise.resolve(); assert.equal(done, false);
  channel.emit('drain'); await Promise.all([first, second]);
  const timed = publisher.publish({ event_id: 'tres' });
  const rejected = assert.rejects(timed, /TEMPO_LIMITE_REPUBLICACAO/);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(10000); await rejected;
  await assert.rejects(publisher.publish({ event_id: 'quatro' }), /TEMPO_LIMITE_REPUBLICACAO/);
  await publisher.close();
  for (const name of ['return', 'drain', 'error', 'close']) assert.equal(channel.listenerCount(name), 0);
});

test('messageId concorrente duplicado é recusado e close encerra pendências', async () => {
  const channel = new EventEmitter();
  let confirm;
  channel.publish = (_e, _k, _b, _o, callback) => { confirm = callback; return true; };
  channel.close = async () => {};
  const publisher = createConfirmPublisher({ async createConfirmChannel() { return channel; } });
  const pending = publisher.publish({ event_id: 'mesmo' });
  const rejected = assert.rejects(pending, /PUBLICADOR_ENCERRADO/);
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(publisher.publish({ event_id: 'mesmo' }), /MESSAGE_ID_INVALIDO_OU_PENDENTE/);
  await publisher.close(); await rejected;
  confirm(null);
  await assert.rejects(publisher.publish({ event_id: 'outro' }), /PUBLICADOR_ENCERRADO/);
  for (const name of ['return', 'drain', 'error', 'close']) assert.equal(channel.listenerCount(name), 0);
});

test('runWorkersLoad executa fluxo completo de 10 eventos, verifica payloads idênticos na deduplicação e preserva pré-existentes', async () => {
  const harness = makeCleanHarness({ events: 10, dedup: true, mgmtAvailable: true });

  // Registro pré-existente que NÃO pode ser tocado pela limpeza.
  const preResId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const preEventId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  harness.state.reservas.set(preResId, { reserva_id: preResId, sala_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', responsavel_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' });
  harness.state.participantes.set(preResId, ['p1', 'p2', 'p3']);
  harness.state.outbox.set(preEventId, { event_id: preEventId, reservation_id: preResId, publicada_em: new Date().toISOString() });
  harness.state.avisos.set(preEventId, [{ aviso_id: 'a0', event_id: preEventId, reservation_id: preResId }]);

  const { report, error } = await harness.run();

  assert.equal(error, null);
  assert.equal(report.estado, 'aprovado');
  assert.deepEqual(report.contagens, {
    planejados: 10,
    criados: 10,
    publicados: 10,
    consumidos_e_persistidos: 10,
    deduplicados_ignorados: 10,
  });
  assert.equal(report.perfil_execucao.consumidores_simultaneos, 1);
  assert.equal(report.verificacao_filas.unacknowledged_verificado_em_todos_checkpoints, true);
  assert.equal(report.filas.length, 5);
  assert.equal(report.eventos.length, 10);
  assert.equal(report.latencias_ms.submissao_ate_log_publicacao.valores_individuais_ms.length, 10);
  assert.ok(report.latencias_ms.submissao_ate_log_publicacao.min_ms >= 0);
  assert.ok(report.latencias_ms.ponta_a_ponta.min_ms >= 0);
  assert.equal(report.latencias_ms.ponta_a_ponta.p95_ms, report.latencias_ms.ponta_a_ponta.max_ms);
  assert.equal(report.latencias_ms.ponta_a_ponta.p99_ms, report.latencias_ms.ponta_a_ponta.max_ms);
  assert.equal(report.falhas.taxa_falha_pct, 0);
  assert.equal(report.limpeza.estado, 'concluida');
  assert.deepEqual(report.limpeza.removidos, { avisos: 10, outbox: 10, reserva_participantes: 30, reservas: 10 });

  // Confirma que as 10 republicações usaram exatamente os 10 event_ids e payloads originais.
  assert.equal(harness.state.republishedPayloads.length, 10);
  const republishedIds = new Set(harness.state.republishedPayloads.map(p => p.event_id));
  assert.deepEqual(republishedIds, new Set(report.eventos.map(e => e.event_id)));

  // Registro pré-existente preservado integralmente.
  assert.ok(harness.state.reservas.has(preResId));
  assert.ok(harness.state.outbox.has(preEventId));
  assert.ok(harness.state.avisos.has(preEventId));
  assert.doesNotMatch(harness.logs.join('\n'), /segredo1|segredo2|segredo3|segredo4/);
});

test('runWorkersLoad explicita no relatório quando Management API está indisponível sem inventar unacknowledged', async () => {
  const harness = makeCleanHarness({ events: 2, dedup: false, mgmtAvailable: false });
  const { report, error } = await harness.run();
  assert.equal(error, null);
  assert.equal(report.estado, 'aprovado');
  assert.equal(report.verificacao_filas.unacknowledged_verificado_em_todos_checkpoints, false);
  assert.ok(report.verificacao_filas.checkpoints_sem_verificacao_unacknowledged.includes('apos_encerramento_workers'));
  const finalSnap = report.filas.find(f => f.checkpoint === 'apos_encerramento_workers');
  assert.equal(finalSnap[NOTIFICATION_QUEUE].messages_unacknowledged, null);
  assert.equal(finalSnap[NOTIFICATION_QUEUE].unacknowledged_verificado, false);
});

test('runWorkersLoad rejeita iniciar quando existem mensagens ou consumidores preexistentes antes de subir workerN', async () => {
  const scenarios = [
    { name: 'mensagens prontas na fila principal', preInitQueues: { [NOTIFICATION_QUEUE]: { ready: 2, consumers: 0, unacked: 0 }, [ERROR_QUEUE]: { ready: 0, consumers: 0, unacked: 0 } }, match: /PRE_INIT_PRINCIPAL_MENSAGENS_PRONTAS_INESPERADAS/ },
    { name: 'consumidor preexistente na fila principal', preInitQueues: { [NOTIFICATION_QUEUE]: { ready: 0, consumers: 1, unacked: 0 }, [ERROR_QUEUE]: { ready: 0, consumers: 0, unacked: 0 } }, match: /PRE_INIT_PRINCIPAL_CONSUMIDORES_INESPERADOS/ },
    { name: 'mensagens nao confirmadas na fila principal', preInitQueues: { [NOTIFICATION_QUEUE]: { ready: 0, consumers: 0, unacked: 1 }, [ERROR_QUEUE]: { ready: 0, consumers: 0, unacked: 0 } }, match: /PRE_INIT_PRINCIPAL_MENSAGENS_NAO_CONFIRMADAS_INESPERADAS/ },
    { name: 'mensagens prontas na fila de erros', preInitQueues: { [NOTIFICATION_QUEUE]: { ready: 0, consumers: 0, unacked: 0 }, [ERROR_QUEUE]: { ready: 1, consumers: 0, unacked: 0 } }, match: /PRE_INIT_ERROS_MENSAGENS_PRONTAS_INESPERADAS/ },
    { name: 'consumidor preexistente na fila de erros', preInitQueues: { [NOTIFICATION_QUEUE]: { ready: 0, consumers: 0, unacked: 0 }, [ERROR_QUEUE]: { ready: 0, consumers: 1, unacked: 0 } }, match: /PRE_INIT_ERROS_CONSUMIDORES_INESPERADOS/ },
  ];

  for (const scenario of scenarios) {
    const harness = makeCleanHarness({ events: 2, preInitQueues: scenario.preInitQueues });
    const { report, error } = await harness.run();
    assert.ok(error, scenario.name);
    assert.match(error.message, scenario.match, scenario.name);
    assert.equal(harness.state.workerNStarted, false, `workerN não deve iniciar em: ${scenario.name}`);
    assert.equal(report.limpeza.estado, 'nao_necessaria');
  }
});

test('runWorkersLoad recupera e limpa COMMIT ambíguo na criação sem afetar registros externos', async () => {
  let calls = 0;
  const harness = makeCleanHarness({
    events: 4,
    dedup: false,
    createHook({ persist }) {
      calls++;
      if (calls === 2) {
        // COMMIT ocorre no banco, mas o retorno falha na rede (resultado ambíguo).
        persist();
        throw new Error('CONEXAO_PERDIDA_APOS_COMMIT');
      }
      if (calls === 4) {
        throw new Error('FALHA_ANTES_DO_COMMIT');
      }
      return { reserva_id: persist().reserva_id };
    },
  });

  // Registro externo que deve permanecer intacto.
  const externalResId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  harness.state.reservas.set(externalResId, { reserva_id: externalResId, sala_id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', responsavel_id: '11111111-1111-4111-8111-111111111111' });

  const { report, error } = await harness.run();
  assert.ok(error);
  assert.match(error.message, /FALHA_PARCIAL_CRIACAO_2_DE_4/);
  assert.equal(report.contagens.criados, 2);
  assert.equal(report.falhas.falhas_criacao, 2);
  // Os 2 criados não entraram na fase de processamento: não devem ser contados como perdas do middleware.
  assert.equal(report.falhas.perdas, 0);
  assert.equal(report.falhas.nao_processados_por_aborto, 2);
  assert.equal(report.limpeza.estado, 'concluida');
  assert.equal(report.limpeza.reservas_alvo, 3);
  assert.equal(report.limpeza.reservas_ambiguas_recuperadas, 1);
  assert.equal(report.falhas.reservas_ambiguas_recuperadas_na_limpeza, 1);
  assert.equal(harness.state.reservas.size, 1);
  assert.ok(harness.state.reservas.has(externalResId));
});

test('runWorkersLoad bloqueia limpeza quando algum worker não confirma encerramento', async () => {
  const harness = makeCleanHarness({
    events: 2,
    dedup: false,
    workerRHook(base) {
      return {
        ...base,
        async shutdown() { return { status: 'timeout', code: null, signal: null }; },
        async force() { throw new Error('TIMEOUT_WORKER'); },
      };
    },
  });

  const { report, error } = await harness.run();
  assert.ok(error);
  assert.equal(report.estado, 'reprovado');
  assert.equal(report.encerramento_workers.reservas.saida_confirmada, false);
  assert.equal(report.limpeza.estado, 'nao_executada_workers_ativos');
  assert.equal(report.limpeza.reserva_ids.length, 2);
  // Como o worker não confirmou saída, registros sintéticos permanecem para inspeção manual.
  assert.equal(harness.state.reservas.size, 2);
});

test('runWorkersLoad contabiliza corretamente retries e quarentena na outbox mesmo ao abortar', async () => {
  const harness = makeCleanHarness({
    events: 3,
    dedup: false,
    outboxPollHook({ rows, workerR }) {
      rows[0].tentativas = 5;
      rows[0].falhou_em = new Date().toISOString();
      workerR.emitLine({ event_id: rows[0].event_id, publicado: false });
      rows[1].tentativas = 3;
      rows[1].publicada_em = new Date().toISOString();
      workerR.emitLine({ event_id: rows[1].event_id, publicado: true });
      rows[2].tentativas = 1;
      rows[2].publicada_em = new Date().toISOString();
      workerR.emitLine({ event_id: rows[2].event_id, publicado: true });
      return { rows };
    },
  });

  const { report, error } = await harness.run();
  assert.ok(error);
  assert.match(error.message, /OUTBOX_QUARENTENA/);
  assert.equal(report.falhas.quarentena_outbox, 1);
  // 4 retries no evento 0 (5 tentativas) + 2 retries no evento 1 (3 tentativas) = 6 retries.
  assert.equal(report.falhas.retries_outbox, 6);
  assert.equal(report.falhas.falhas_publicacao, 1);
  assert.equal(report.limpeza.estado, 'concluida');
});

test('runWorkersLoad contabiliza retries de consumo, quarentena no broker, duplicatas no banco e perdas', async () => {
  // Cenário A: retry + quarentena no consumidor.
  const harnessA = makeCleanHarness({
    events: 2,
    dedup: false,
    avisosPollHook({ ids, workerN }) {
      workerN.emitLine({ status: 'retry_agendado', tentativa: 1 });
      workerN.emitLine({ status: 'quarentena', motivo: 'TENTATIVAS_ESGOTADAS' });
      return { rows: [...ids].map(id => ({ event_id: id, total: 0 })) };
    },
  });
  const resA = await harnessA.run();
  assert.match(resA.error.message, /EVENTO_EM_QUARENTENA/);
  assert.equal(resA.report.falhas.retries_consumo, 1);
  assert.equal(resA.report.falhas.quarentena_broker, 1);
  assert.equal(resA.report.falhas.perdas, 2);

  // Cenário B: duplicatas no banco em múltiplos eventos.
  const harnessB = makeCleanHarness({
    events: 2,
    dedup: false,
    avisosPollHook({ ids }) {
      return { rows: [...ids].map(id => ({ event_id: id, total: 2 })) };
    },
  });
  const resB = await harnessB.run();
  assert.match(resB.error.message, /AVISO_DUPLICADO/);
  assert.equal(resB.report.falhas.duplicatas_db, 2);

  // Cenário C: perda parcial por timeout de consumo (1 consumido, 1 perdido).
  const harnessC = makeCleanHarness({
    events: 2,
    dedup: false,
    avisosPollHook({ ids, state, workerN, nextUuid }) {
      const [firstId, secondId] = [...ids];
      if (!state.avisos.has(firstId)) {
        const out = state.outbox.get(firstId);
        const avisoId = nextUuid();
        state.avisos.set(firstId, [{ aviso_id: avisoId, event_id: firstId, reservation_id: out.reservation_id }]);
        workerN.emitLine({ status: 'processado', event_id: firstId, aviso_id: avisoId });
      }
      return { rows: [{ event_id: firstId, total: 1 }, { event_id: secondId, total: 0 }] };
    },
  });
  const resC = await harnessC.run();
  assert.match(resC.error.message, /TIMEOUT_CONSUMO_E_PERSISTENCIA/);
  assert.equal(resC.report.contagens.consumidos_e_persistidos, 1);
  assert.equal(resC.report.falhas.perdas, 1);
});

test('runWorkersLoad preserva logs antecipados sem gerar submissao_ate_log_publicacao negativa', async () => {
  const harness = makeCleanHarness({
    events: 2,
    dedup: false,
    createHook({ persist, state, workerR, workerN }) {
      const { reserva_id, event_id } = persist();
      const row = state.outbox.get(event_id);
      row.publicada_em = row.criada_em;
      row.tentativas = 1;
      const avisoId = '99999999-9999-4999-8999-999999999999';
      state.avisos.set(event_id, [{ aviso_id: avisoId, event_id, reservation_id: reserva_id }]);
      workerR.emitLine({ event_id, publicado: true });
      workerN.emitLine({ status: 'processado', event_id, aviso_id: avisoId });
      return { reserva_id };
    },
  });

  const { report, error } = await harness.run();
  assert.equal(error, null);
  assert.equal(report.estado, 'aprovado');
  assert.equal(report.contagens.publicados, 2);
  assert.equal(report.contagens.consumidos_e_persistidos, 2);
  assert.ok(report.latencias_ms.submissao_ate_log_publicacao.min_ms >= 0);
  assert.ok(report.latencias_ms.ponta_a_ponta.min_ms >= 0);
});

test('cleanupSyntheticRecords ignora chamadas vazias sem abrir conexão', async () => {
  let called = false;
  const result = await cleanupSyntheticRecords({ async connect() { called = true; } }, {});
  assert.equal(called, false);
  assert.equal(result.estado, 'nao_necessaria');
});

test('createQueueInspector usa AMQP checkQueue como fonte autoritativa de consumers e registra divergência com Management HTTP', async () => {
  const makeChannel = consumerCount => ({
    async checkQueue(name) {
      return { queue: name, messageCount: 0, consumerCount: name === NOTIFICATION_QUEUE ? consumerCount : 0 };
    },
  });

  // Cenário 1: Management HTTP = 0 e AMQP = 1 (atraso de agregação na API HTTP).
  const divergent = createQueueInspector({
    inspectChannel: makeChannel(1),
    amqpUrl: VALID_ENV.INTEGRATION_AMQP_URL,
    fetchImpl: async () => ({
      ok: true,
      async json() { return { messages_ready: 0, messages_unacknowledged: 0, messages: 0, consumers: 0 }; },
    }),
  });
  const snapDiv = await divergent.snapshot('inicial');
  const qDiv = snapDiv[NOTIFICATION_QUEUE];
  assert.equal(qDiv.fonte, 'management_http');
  assert.equal(qDiv.fonte_consumidores, 'amqp_check_queue');
  assert.equal(qDiv.consumers, 1);
  assert.equal(qDiv.amqp_check_queue_consumers, 1);
  assert.equal(qDiv.management_http_consumers, 0);
  assert.equal(qDiv.divergencia_consumidores, true);
  assert.match(qDiv.observacao_consumidores, /divergencia/i);
  assert.equal(qDiv.messages_ready, 0);
  assert.equal(qDiv.messages_unacknowledged, 0);
  assert.equal(qDiv.unacknowledged_verificado, true);

  // Cenário 2: Management HTTP = 0 e AMQP = 0 (ausência real de consumidor).
  const bothZero = createQueueInspector({
    inspectChannel: makeChannel(0),
    amqpUrl: VALID_ENV.INTEGRATION_AMQP_URL,
    fetchImpl: async () => ({
      ok: true,
      async json() { return { messages_ready: 0, messages_unacknowledged: 0, messages: 0, consumers: 0 }; },
    }),
  });
  const snapZero = await bothZero.snapshot('inicial');
  const qZero = snapZero[NOTIFICATION_QUEUE];
  assert.equal(qZero.consumers, 0);
  assert.equal(qZero.amqp_check_queue_consumers, 0);
  assert.equal(qZero.management_http_consumers, 0);
  assert.equal(qZero.divergencia_consumidores, false);
  assert.equal(qZero.observacao_consumidores, null);

  // Cenário 3: Management HTTP indisponível e AMQP = 1.
  const mgmtDown = createQueueInspector({
    inspectChannel: makeChannel(1),
    amqpUrl: VALID_ENV.INTEGRATION_AMQP_URL,
    fetchImpl: async () => ({ ok: false, status: 503 }),
  });
  const snapDown = await mgmtDown.snapshot('inicial');
  const qDown = snapDown[NOTIFICATION_QUEUE];
  assert.equal(qDown.fonte, 'amqp_check_queue');
  assert.equal(qDown.fonte_consumidores, 'amqp_check_queue');
  assert.equal(qDown.consumers, 1);
  assert.equal(qDown.amqp_check_queue_consumers, 1);
  assert.equal(qDown.management_http_consumers, null);
  assert.equal(qDown.divergencia_consumidores, false);
  assert.equal(qDown.messages_unacknowledged, null);
  assert.equal(qDown.unacknowledged_verificado, false);
  assert.equal(qDown.motivo_fallback_management, 'HTTP_503');
});

test('runWorkersLoad aprova inicialização com Management HTTP = 0 e AMQP = 1, preservando verificação de unacknowledged', async () => {
  let initialCheckSeen = false;
  const harness = makeCleanHarness({
    events: 2,
    dedup: true,
    mgmtFetchHook({ queueName, state, defaultResponse }) {
      if (queueName === NOTIFICATION_QUEUE && state.workerNRunning && !initialCheckSeen) {
        initialCheckSeen = true;
        return {
          ok: true,
          async json() { return { messages_ready: 0, messages_unacknowledged: 0, messages: 0, consumers: 0 }; },
        };
      }
      return defaultResponse;
    },
  });

  const { report, error } = await harness.run();
  assert.equal(error, null);
  assert.equal(report.estado, 'aprovado');
  const initialSnap = report.filas.find(f => f.checkpoint === 'inicial');
  assert.ok(initialSnap);
  assert.equal(initialSnap[NOTIFICATION_QUEUE].consumers, 1);
  assert.equal(initialSnap[NOTIFICATION_QUEUE].amqp_check_queue_consumers, 1);
  assert.equal(initialSnap[NOTIFICATION_QUEUE].management_http_consumers, 0);
  assert.equal(initialSnap[NOTIFICATION_QUEUE].divergencia_consumidores, true);
  assert.equal(initialSnap[NOTIFICATION_QUEUE].messages_ready, 0);
  assert.equal(initialSnap[NOTIFICATION_QUEUE].messages_unacknowledged, 0);
  assert.equal(initialSnap[NOTIFICATION_QUEUE].unacknowledged_verificado, true);
  assert.equal(report.verificacao_filas.fonte_autoritativa_consumidores, 'amqp_check_queue');
  assert.equal(report.verificacao_filas.divergencias_fontes.length, 1);
  assert.equal(report.verificacao_filas.divergencias_fontes[0].checkpoint, 'inicial');
  assert.equal(report.verificacao_filas.divergencias_fontes[0].amqp_check_queue_consumers, 1);
  assert.equal(report.verificacao_filas.divergencias_fontes[0].management_http_consumers, 0);
  assert.equal(report.limpeza.estado, 'concluida');

  // Garante que messages_unacknowledged do Management HTTP continua sendo verificado mesmo com AMQP = 1.
  const harnessUnacked = makeCleanHarness({
    events: 2,
    dedup: false,
    mgmtFetchHook({ queueName, state, defaultResponse }) {
      if (queueName === NOTIFICATION_QUEUE && state.workerNRunning) {
        return {
          ok: true,
          async json() { return { messages_ready: 0, messages_unacknowledged: 1, messages: 1, consumers: 0 }; },
        };
      }
      return defaultResponse;
    },
  });
  const resUnacked = await harnessUnacked.run();
  assert.ok(resUnacked.error);
  assert.match(resUnacked.error.message, /INICIAL_PRINCIPAL_MENSAGENS_NAO_CONFIRMADAS_INESPERADAS/);
  assert.equal(resUnacked.report.estado, 'reprovado');
  assert.equal(resUnacked.report.encerramento_workers.notificacoes.status, 'gracioso');
  assert.equal(resUnacked.report.limpeza.estado, 'nao_necessaria');
});

test('runWorkersLoad reprova inicialização quando Management HTTP = 0 e AMQP = 0', async () => {
  const harness = makeCleanHarness({
    events: 2,
    dedup: false,
    amqpCheckQueueHook({ name, state, defaultResult }) {
      if (name === NOTIFICATION_QUEUE && state.workerNRunning) {
        return { queue: name, messageCount: 0, consumerCount: 0 };
      }
      return defaultResult;
    },
    mgmtFetchHook({ queueName, state, defaultResponse }) {
      if (queueName === NOTIFICATION_QUEUE && state.workerNRunning) {
        return {
          ok: true,
          async json() { return { messages_ready: 0, messages_unacknowledged: 0, messages: 0, consumers: 0 }; },
        };
      }
      return defaultResponse;
    },
  });

  const { report, error } = await harness.run();
  assert.ok(error);
  assert.match(error.message, /INICIAL_PRINCIPAL_CONSUMIDORES_INESPERADOS/);
  assert.equal(report.estado, 'reprovado');
  const initialSnap = report.filas.find(f => f.checkpoint === 'inicial');
  assert.ok(initialSnap);
  assert.equal(initialSnap[NOTIFICATION_QUEUE].consumers, 0);
  assert.equal(initialSnap[NOTIFICATION_QUEUE].amqp_check_queue_consumers, 0);
  assert.equal(initialSnap[NOTIFICATION_QUEUE].management_http_consumers, 0);
  assert.equal(initialSnap[NOTIFICATION_QUEUE].divergencia_consumidores, false);
  assert.equal(report.encerramento_workers.notificacoes.status, 'gracioso');
  assert.equal(report.encerramento_workers.notificacoes.saida_confirmada, true);
  assert.equal(report.limpeza.estado, 'nao_necessaria');
});

test('runWorkersLoad aprova inicialização quando Management HTTP está indisponível e AMQP = 1', async () => {
  const harness = makeCleanHarness({
    events: 2,
    dedup: true,
    mgmtFetchHook({ queueName, state, defaultResponse }) {
      if (queueName === NOTIFICATION_QUEUE && state.workerNRunning) {
        return { ok: false, status: 503 };
      }
      return defaultResponse;
    },
  });

  const { report, error } = await harness.run();
  assert.equal(error, null);
  assert.equal(report.estado, 'aprovado');
  const initialSnap = report.filas.find(f => f.checkpoint === 'inicial');
  assert.ok(initialSnap);
  assert.equal(initialSnap[NOTIFICATION_QUEUE].fonte, 'amqp_check_queue');
  assert.equal(initialSnap[NOTIFICATION_QUEUE].consumers, 1);
  assert.equal(initialSnap[NOTIFICATION_QUEUE].amqp_check_queue_consumers, 1);
  assert.equal(initialSnap[NOTIFICATION_QUEUE].management_http_consumers, null);
  assert.equal(initialSnap[NOTIFICATION_QUEUE].divergencia_consumidores, false);
  assert.equal(initialSnap[NOTIFICATION_QUEUE].messages_unacknowledged, null);
  assert.equal(initialSnap[NOTIFICATION_QUEUE].unacknowledged_verificado, false);
  assert.ok(report.verificacao_filas.checkpoints_sem_verificacao_unacknowledged.includes('inicial'));
  assert.equal(report.contagens.deduplicados_ignorados, 2);
  assert.equal(report.encerramento_workers.reservas.status, 'gracioso');
  assert.equal(report.encerramento_workers.notificacoes.status, 'gracioso');
  assert.equal(report.limpeza.estado, 'concluida');
});

test('createQueueInspector usa AMQP checkQueue como fonte autoritativa de messages_ready e registra divergência com Management HTTP', async () => {
  const makeChannel = messageCount => ({
    async checkQueue(name) {
      return { queue: name, messageCount: name === NOTIFICATION_QUEUE ? messageCount : 0, consumerCount: 0 };
    },
  });

  // Management HTTP = 0 e AMQP messageCount = 5.
  const amqpHasMessages = createQueueInspector({
    inspectChannel: makeChannel(5),
    amqpUrl: VALID_ENV.INTEGRATION_AMQP_URL,
    fetchImpl: async () => ({
      ok: true,
      async json() { return { messages_ready: 0, messages_unacknowledged: 0, messages: 0, consumers: 0 }; },
    }),
  });
  const snapAmqp5 = await amqpHasMessages.snapshot('pre_inicializacao');
  const qAmqp5 = snapAmqp5[NOTIFICATION_QUEUE];
  assert.equal(qAmqp5.fonte, 'management_http');
  assert.equal(qAmqp5.fonte_messages_ready, 'amqp_check_queue');
  assert.equal(qAmqp5.messages_ready, 5);
  assert.equal(qAmqp5.messages_total, 5);
  assert.equal(qAmqp5.amqp_check_queue_ready, 5);
  assert.equal(qAmqp5.management_http_ready, 0);
  assert.equal(qAmqp5.management_http_unacknowledged, 0);
  assert.equal(qAmqp5.divergencia_messages_ready, true);
  assert.match(qAmqp5.observacao_messages_ready, /divergencia/i);
  assert.equal(qAmqp5.unacknowledged_verificado, true);

  // Management HTTP = 5 e AMQP messageCount = 0.
  const httpStaleMessages = createQueueInspector({
    inspectChannel: makeChannel(0),
    amqpUrl: VALID_ENV.INTEGRATION_AMQP_URL,
    fetchImpl: async () => ({
      ok: true,
      async json() { return { messages_ready: 5, messages_unacknowledged: 0, messages: 5, consumers: 0 }; },
    }),
  });
  const snapHttp5 = await httpStaleMessages.snapshot('pre_inicializacao');
  const qHttp5 = snapHttp5[NOTIFICATION_QUEUE];
  assert.equal(qHttp5.fonte, 'management_http');
  assert.equal(qHttp5.fonte_messages_ready, 'amqp_check_queue');
  assert.equal(qHttp5.messages_ready, 0);
  assert.equal(qHttp5.messages_total, 0);
  assert.equal(qHttp5.amqp_check_queue_ready, 0);
  assert.equal(qHttp5.management_http_ready, 5);
  assert.equal(qHttp5.management_http_unacknowledged, 0);
  assert.equal(qHttp5.divergencia_messages_ready, true);
  assert.match(qHttp5.observacao_messages_ready, /divergencia/i);
  assert.equal(qHttp5.unacknowledged_verificado, true);
});

test('runWorkersLoad reprova pré-verificação quando Management HTTP = 0 e AMQP messageCount = 5', async () => {
  const harness = makeCleanHarness({
    events: 2,
    dedup: false,
    amqpCheckQueueHook({ name, state, defaultResult }) {
      if (name === NOTIFICATION_QUEUE && !state.workerNStarted) {
        return { queue: name, messageCount: 5, consumerCount: 0 };
      }
      return defaultResult;
    },
    mgmtFetchHook({ queueName, state, defaultResponse }) {
      if (queueName === NOTIFICATION_QUEUE && !state.workerNStarted) {
        return {
          ok: true,
          async json() { return { messages_ready: 0, messages_unacknowledged: 0, messages: 0, consumers: 0 }; },
        };
      }
      return defaultResponse;
    },
  });

  const { report, error } = await harness.run();
  assert.ok(error);
  assert.match(error.message, /PRE_INIT_PRINCIPAL_MENSAGENS_PRONTAS_INESPERADAS/);
  assert.equal(report.estado, 'reprovado');
  assert.equal(harness.state.workerNStarted, false);
  const preSnap = report.filas.find(f => f.checkpoint === 'pre_inicializacao');
  assert.ok(preSnap);
  assert.equal(preSnap[NOTIFICATION_QUEUE].messages_ready, 5);
  assert.equal(preSnap[NOTIFICATION_QUEUE].amqp_check_queue_ready, 5);
  assert.equal(preSnap[NOTIFICATION_QUEUE].management_http_ready, 0);
  assert.equal(preSnap[NOTIFICATION_QUEUE].management_http_unacknowledged, 0);
  assert.equal(preSnap[NOTIFICATION_QUEUE].divergencia_messages_ready, true);
  assert.equal(report.verificacao_filas.fonte_autoritativa_messages_ready, 'amqp_check_queue');
  assert.equal(report.verificacao_filas.divergencias_fontes.length, 1);
  assert.equal(report.verificacao_filas.divergencias_fontes[0].checkpoint, 'pre_inicializacao');
  assert.equal(report.verificacao_filas.divergencias_fontes[0].divergencia_messages_ready, true);
  assert.equal(report.verificacao_filas.divergencias_fontes[0].amqp_check_queue_ready, 5);
  assert.equal(report.verificacao_filas.divergencias_fontes[0].management_http_ready, 0);
  assert.equal(report.limpeza.estado, 'nao_necessaria');
});

test('runWorkersLoad registra divergência sem falhar quando Management HTTP = 5 e AMQP messageCount = 0, preservando unacknowledged', async () => {
  const harness = makeCleanHarness({
    events: 2,
    dedup: true,
    mgmtFetchHook({ queueName, state, defaultResponse }) {
      if (queueName === NOTIFICATION_QUEUE && !state.workerNStarted) {
        return {
          ok: true,
          async json() { return { messages_ready: 5, messages_unacknowledged: 0, messages: 5, consumers: 0 }; },
        };
      }
      return defaultResponse;
    },
  });

  const { report, error } = await harness.run();
  assert.equal(error, null);
  assert.equal(report.estado, 'aprovado');
  const preSnap = report.filas.find(f => f.checkpoint === 'pre_inicializacao');
  assert.ok(preSnap);
  assert.equal(preSnap[NOTIFICATION_QUEUE].messages_ready, 0);
  assert.equal(preSnap[NOTIFICATION_QUEUE].amqp_check_queue_ready, 0);
  assert.equal(preSnap[NOTIFICATION_QUEUE].management_http_ready, 5);
  assert.equal(preSnap[NOTIFICATION_QUEUE].management_http_unacknowledged, 0);
  assert.equal(preSnap[NOTIFICATION_QUEUE].divergencia_messages_ready, true);
  assert.equal(preSnap[NOTIFICATION_QUEUE].unacknowledged_verificado, true);
  assert.equal(report.verificacao_filas.fonte_autoritativa_messages_ready, 'amqp_check_queue');
  assert.equal(report.verificacao_filas.divergencias_fontes.length, 1);
  assert.equal(report.verificacao_filas.divergencias_fontes[0].checkpoint, 'pre_inicializacao');
  assert.equal(report.verificacao_filas.divergencias_fontes[0].divergencia_messages_ready, true);
  assert.equal(report.verificacao_filas.divergencias_fontes[0].amqp_check_queue_ready, 0);
  assert.equal(report.verificacao_filas.divergencias_fontes[0].management_http_ready, 5);
  assert.equal(report.contagens.deduplicados_ignorados, 2);
  assert.equal(report.encerramento_workers.reservas.status, 'gracioso');
  assert.equal(report.encerramento_workers.notificacoes.status, 'gracioso');
  assert.equal(report.limpeza.estado, 'concluida');

  // Mesmo com AMQP messageCount = 0, unacknowledged > 0 no Management HTTP deve continuar reprovando.
  const harnessUnacked = makeCleanHarness({
    events: 2,
    dedup: false,
    mgmtFetchHook({ queueName, state, defaultResponse }) {
      if (queueName === NOTIFICATION_QUEUE && !state.workerNStarted) {
        return {
          ok: true,
          async json() { return { messages_ready: 5, messages_unacknowledged: 1, messages: 6, consumers: 0 }; },
        };
      }
      return defaultResponse;
    },
  });
  const resUnacked = await harnessUnacked.run();
  assert.ok(resUnacked.error);
  assert.match(resUnacked.error.message, /PRE_INIT_PRINCIPAL_MENSAGENS_NAO_CONFIRMADAS_INESPERADAS/);
  assert.equal(harnessUnacked.state.workerNStarted, false);
  assert.equal(resUnacked.report.estado, 'reprovado');
  assert.equal(resUnacked.report.limpeza.estado, 'nao_necessaria');
});
