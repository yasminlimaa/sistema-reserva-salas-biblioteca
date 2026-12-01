import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import {
  assertDeployEnvironment,
  signInternalToken,
  timingSafeTokenMatch,
  verifyInternalToken,
} from './internal-auth.mjs';
import { buildApp as buildUsuarios } from './usuarios/app.js';
import { createDeployAdapter as createUsuariosDeploy } from './usuarios/deploy.js';
import { hashPassword } from './usuarios/domain.js';
import { buildApp as buildSalas } from './salas/app.js';
import { createDeployAdapter as createSalasDeploy } from './salas/deploy.js';
import { buildApp as buildReservas } from './reservas/app.js';
import { createDeployAdapter as createReservasDeploy } from './reservas/deploy.js';
import { buildApp as buildChaves } from './chaves/app.js';
import { createDeployAdapter as createChavesDeploy } from './chaves/deploy.js';
import { buildApp as buildNotificacoes } from './notificacoes/app.js';
import { createDeployAdapter as createNotificacoesDeploy } from './notificacoes/deploy.js';
import { buildApp as buildAcessoPorta } from './acesso-porta/app.js';
import { createDeployConfig as createPortaDeployConfig } from './acesso-porta/deploy.js';

const deploySecrets = {
  CHAVES_SERVICE_TOKEN: 'c'.repeat(64),
  PORTA_RESERVAS_TOKEN: 'r'.repeat(64),
  PORTA_SALAS_TOKEN: 's'.repeat(64),
  PORTA_TERMINAL_TOKEN: 't'.repeat(64),
  QR_SIGNING_SECRET: 'q'.repeat(64),
};

const baseDeployEnv = {
  NODE_ENV: 'production',
  DEPLOY_MODE: 'true',
  USUARIOS_API_URL: 'http://usuarios.local',
  SALAS_API_URL: 'http://salas.local',
  RESERVAS_API_URL: 'http://reservas.local',
  CHAVES_API_URL: 'http://chaves.local',
  ...deploySecrets,
};

function txResult(sql) {
  const q = sql.replace(/\s+/g, ' ').trim();
  return q === 'SELECT 1' || q.startsWith('BEGIN') || q.startsWith('SET LOCAL')
    || q === 'COMMIT' || q === 'ROLLBACK' || q.startsWith('SELECT pg_advisory_xact_lock');
}

test('internal-auth valida ambiente deploy e tokens HMAC com audience, escopo e expiração', () => {
  assert.doesNotThrow(() => assertDeployEnvironment(baseDeployEnv, ['USUARIOS_API_URL']));
  assert.throws(() => assertDeployEnvironment({ ...baseDeployEnv, NODE_ENV: 'development' }));
  assert.throws(() => assertDeployEnvironment({ ...baseDeployEnv, DEPLOY_MODE: 'false' }));
  assert.throws(() => assertDeployEnvironment({ ...baseDeployEnv, DEMO_MODE: 'true' }));
  assert.throws(() => assertDeployEnvironment({ ...baseDeployEnv, DEMO_TOKEN_FUNCIONARIO: 'x'.repeat(64) }));
  assert.throws(() => assertDeployEnvironment(baseDeployEnv, ['INEXISTENTE']));

  const nowMs = Date.parse('2030-01-15T12:00:00Z');
  const token = signInternalToken({
    secret: deploySecrets.PORTA_RESERVAS_TOKEN,
    issuer: 'acesso-porta',
    audience: 'reservas',
    scope: 'porta:validar',
    nowMs,
    ttlMs: 60_000,
  });
  const header = `Bearer ${token}`;

  assert.equal(verifyInternalToken(header, {
    secret: deploySecrets.PORTA_RESERVAS_TOKEN,
    issuer: 'acesso-porta',
    audience: 'reservas',
    scope: 'porta:validar',
    nowMs,
  }).ok, true);

  // Audience errada, escopo errado, segredo errado, expirado, adulterado
  assert.equal(verifyInternalToken(header, {
    secret: deploySecrets.PORTA_RESERVAS_TOKEN, issuer: 'acesso-porta', audience: 'salas', scope: 'porta:validar', nowMs,
  }).ok, false);
  assert.equal(verifyInternalToken(header, {
    secret: deploySecrets.PORTA_RESERVAS_TOKEN, issuer: 'acesso-porta', audience: 'reservas', scope: 'porta:agenda', nowMs,
  }).ok, false);
  assert.equal(verifyInternalToken(header, {
    secret: deploySecrets.PORTA_SALAS_TOKEN, issuer: 'acesso-porta', audience: 'reservas', scope: 'porta:validar', nowMs,
  }).ok, false);
  assert.equal(verifyInternalToken(header, {
    secret: deploySecrets.PORTA_RESERVAS_TOKEN, issuer: 'acesso-porta', audience: 'reservas', scope: 'porta:validar', nowMs: nowMs + 60_000,
  }).ok, false);
  assert.equal(timingSafeTokenMatch(`Bearer ${deploySecrets.PORTA_TERMINAL_TOKEN}`, deploySecrets.PORTA_TERMINAL_TOKEN), true);
  assert.equal(timingSafeTokenMatch('Bearer invalido', deploySecrets.PORTA_TERMINAL_TOKEN), false);
});

test('adaptadores de deploy recusam DEMO_MODE, DEMO_TOKEN_*, NODE_ENV!=production e segredos repetidos', () => {
  const factories = [
    createUsuariosDeploy,
    createSalasDeploy,
    createReservasDeploy,
    createChavesDeploy,
    createNotificacoesDeploy,
    createPortaDeployConfig,
  ];
  for (const factory of factories) {
    assert.throws(() => factory({ ...baseDeployEnv, NODE_ENV: 'development' }));
    assert.throws(() => factory({ ...baseDeployEnv, DEMO_MODE: 'true' }));
    assert.throws(() => factory({ ...baseDeployEnv, DEMO_TOKEN_DISCENTE_A: 'a'.repeat(64) }));
  }
  assert.throws(() => createPortaDeployConfig({
    ...baseDeployEnv,
    PORTA_SALAS_TOKEN: deploySecrets.PORTA_RESERVAS_TOKEN,
  }));
});

test('integração completa em DEPLOY_MODE: autenticação real, PII minimizado, escopo interno e Acesso-Porta autenticado', async (t) => {
  const studentIds = [
    '10000000-0000-4000-8000-000000000101',
    '10000000-0000-4000-8000-000000000102',
    '10000000-0000-4000-8000-000000000103',
  ];
  const employeeId = '10000000-0000-4000-8000-000000000199';
  const roomId = '20000000-0000-4000-8000-000000000001';
  const passwordHash = hashPassword('SenhaForte123!');

  // Pools em memória por domínio
  const usersMap = new Map([
    ...studentIds.map((id, idx) => [id, {
      usuario_id: id,
      nome: `Discente Sintetico ${idx + 1}`,
      email: `sintetico${idx + 1}@discente.ufma.br`,
      matricula: `202600000${idx + 1}`,
      unidade: 'Ciência da Computação',
      telefone: '98999990001',
      perfil: 'discente',
      senha_hash: passwordHash,
      ativo: true,
      criado_em: new Date().toISOString(),
    }]),
    [employeeId, {
      usuario_id: employeeId,
      nome: 'Funcionario Sintetico',
      email: 'sintetico.func@ufma.br',
      matricula: '9000001',
      unidade: 'Biblioteca Central',
      telefone: '98999990099',
      perfil: 'funcionario',
      senha_hash: passwordHash,
      ativo: true,
      criado_em: new Date().toISOString(),
    }],
  ]);
  const sessionsMap = new Map();
  const usuariosPool = {
    async query(sql, values = []) {
      const q = sql.replace(/\s+/g, ' ').trim();
      if (txResult(sql)) return { rows: [{}] };
      if (q.startsWith('INSERT INTO usuarios.sessoes')) {
        const [, id, hash, expira] = values;
        sessionsMap.set(hash, { id, expira, revogada: false });
        return { rows: [] };
      }
      if (q.startsWith('UPDATE usuarios.sessoes SET revogada_em = now()')) {
        const session = sessionsMap.get(values[0]);
        if (session) session.revogada = true;
        return { rows: [] };
      }
      if (q.includes('FROM usuarios.usuarios WHERE email = $1')) {
        const row = [...usersMap.values()].find((u) => u.email === values[0]);
        return { rows: row ? [row] : [] };
      }
      if (q.includes('FROM usuarios.sessoes s JOIN usuarios.usuarios u')) {
        const s = sessionsMap.get(values[0]);
        const row = s && !s.revogada && Date.parse(s.expira) > Date.now() ? usersMap.get(s.id) : null;
        return { rows: row ? [row] : [] };
      }
      if (q.includes('FROM usuarios.usuarios WHERE usuario_id = $1')) {
        const row = usersMap.get(values[0]);
        return { rows: row ? [row] : [] };
      }
      if (q.includes("WHERE perfil = 'discente' AND ativo = true AND")) {
        const [term, limit, offset] = values;
        const lower = term.toLowerCase();
        return {
          rows: [...usersMap.values()]
            .filter((u) => u.perfil === 'discente' && u.ativo
              && (!lower || u.nome.toLowerCase().includes(lower) || u.matricula.includes(lower)))
            .slice(offset, offset + limit),
        };
      }
      if (q.includes('WHERE usuario_id = ANY($1::uuid[])')) {
        return {
          rows: values[0].map((id) => usersMap.get(id)).filter((u) => u?.perfil === 'discente' && u.ativo),
        };
      }
      throw new Error(`SQL Usuarios nao suportado: ${q}`);
    },
    async connect() { return { query: this.query.bind(this), release() {} }; },
  };

  const roomsMap = new Map([[roomId, {
    sala_id: roomId, nome: 'Sala 01', capacidade: 6, bloco: 'Bloco A', equipamentos: ['Quadro branco'], ativa: true,
    criada_em: new Date().toISOString(), atualizada_em: new Date().toISOString(),
  }]]);
  const salasPool = {
    async query(sql, values = []) {
      const q = sql.replace(/\s+/g, ' ').trim();
      if (txResult(sql)) return { rows: [{}] };
      if (q.includes('FROM salas.salas WHERE sala_id = $1')) {
        const row = roomsMap.get(values[0]);
        return { rows: row ? [row] : [] };
      }
      if (q.includes('FROM salas.salas WHERE ($1::boolean IS NULL')) {
        return { rows: [...roomsMap.values()] };
      }
      throw new Error(`SQL Salas nao suportado: ${q}`);
    },
    async connect() { return { query: this.query.bind(this), release() {} }; },
  };

  const reservationsMap = new Map();
  const participantsMap = new Map();
  const readRes = (id) => {
    const r = reservationsMap.get(id);
    return r ? { ...r, participante_ids: [...(participantsMap.get(id) || [])] } : null;
  };
  const reservasPool = {
    async query(sql, values = []) {
      const q = sql.replace(/\s+/g, ' ').trim();
      if (txResult(sql)) return { rows: [{}] };
      if (q.startsWith('SELECT r.reserva_id, r.sala_id, r.inicio, r.fim, r.status FROM reservas.reservas r WHERE r.sala_id = $1')) {
        return {
          rows: [...reservationsMap.values()]
            .filter((r) => r.sala_id === values[0] && r.status === 'confirmada')
            .map(({ reserva_id, sala_id, inicio, fim, status }) => ({ reserva_id, sala_id, inicio, fim, status })),
        };
      }
      if (q.startsWith('SELECT r.reserva_id, r.sala_id, r.inicio, r.fim, r.status FROM reservas.reservas r WHERE r.reserva_id = $1')) {
        const r = reservationsMap.get(values[0]);
        return { rows: r ? [{ reserva_id: r.reserva_id, sala_id: r.sala_id, inicio: r.inicio, fim: r.fim, status: r.status }] : [] };
      }
      if (q.startsWith('SELECT r.*, ARRAY(') && q.includes('WHERE r.reserva_id = $1')) {
        const row = readRes(values[0]);
        return { rows: row ? [row] : [] };
      }
      if (q.startsWith('SELECT NOT EXISTS')) return { rows: [{ disponivel: true }] };
      if (q.startsWith('SELECT r.reserva_id FROM reservas.reservas r')) return { rows: [] };
      if (q.startsWith('INSERT INTO reservas.reservas')) {
        const [id, room, responsible, inicio, fim] = values;
        reservationsMap.set(id, {
          reserva_id: id, sala_id: room, responsavel_id: responsible, inicio, fim,
          status: 'confirmada', criada_em: new Date().toISOString(), cancelada_em: null,
        });
        return { rows: [] };
      }
      if (q.startsWith('INSERT INTO reservas.reserva_participantes')) {
        participantsMap.set(values[0], values[1]);
        return { rows: [] };
      }
      if (q.startsWith('INSERT INTO reservas.outbox')) return { rows: [] };
      if (q.includes('FROM reservas.reservas r WHERE ($1::boolean')) {
        const [isStaff, userId] = values;
        return {
          rows: [...reservationsMap.values()]
            .filter((r) => isStaff || (participantsMap.get(r.reserva_id) || []).includes(userId))
            .map((r) => readRes(r.reserva_id)),
        };
      }
      throw new Error(`SQL Reservas nao suportado: ${q}`);
    },
    async connect() { return { query: this.query.bind(this), release() {} }; },
  };

  const chavesDeliveries = new Map();
  const chavesMovements = [];
  const chavesPool = {
    async query(sql, values = []) {
      const q = sql.replace(/\s+/g, ' ').trim();
      if (txResult(sql)) return { rows: [{}] };
      if (q.startsWith('SELECT * FROM chaves.entregas WHERE reserva_id = ANY')) {
        return { rows: [...chavesDeliveries.values()].filter((d) => values[0].includes(d.reserva_id)) };
      }
      if (q.startsWith('SELECT * FROM chaves.movimentacoes WHERE reserva_id = ANY')) {
        return { rows: chavesMovements.filter((m) => values[0].includes(m.reserva_id)) };
      }
      if (q.startsWith('SELECT * FROM chaves.entregas WHERE reserva_id = $1')) {
        const d = chavesDeliveries.get(values[0]);
        return { rows: d ? [d] : [] };
      }
      if (q.startsWith('SELECT * FROM chaves.movimentacoes WHERE reserva_id = $1')) {
        return { rows: chavesMovements.filter((m) => m.reserva_id === values[0]) };
      }
      throw new Error(`SQL Chaves nao suportado: ${q}`);
    },
    async connect() { return { query: this.query.bind(this), release() {} }; },
  };

  const notificacoesPool = {
    async query(sql) {
      if (txResult(sql)) return { rows: [{}] };
      return { rows: [] };
    },
    async connect() { return { query: this.query.bind(this), release() {} }; },
  };

  let usuariosApp; let salasApp; let reservasApp; let chavesApp; let notificacoesApp; let portaApp;
  const fixedNowMs = Date.parse('2070-01-01T17:50:00Z'); // 14:50 America/Fortaleza (10 min before 15:00)

  const fetchBetween = async (url, options = {}) => {
    const u = new URL(url);
    const target = {
      'usuarios.local': usuariosApp,
      'salas.local': salasApp,
      'reservas.local': reservasApp,
      'chaves.local': chavesApp,
    }[u.hostname];
    const res = await target.inject({
      method: options.method || 'GET',
      url: `${u.pathname}${u.search}`,
      headers: options.headers,
      payload: options.body,
    });
    return {
      status: res.statusCode,
      ok: res.statusCode >= 200 && res.statusCode < 300,
      async json() { return res.json(); },
    };
  };

  usuariosApp = buildUsuarios({ pool: usuariosPool, directory: createUsuariosDeploy(baseDeployEnv), deployMode: true });
  salasApp = buildSalas({ pool: salasPool, directory: createSalasDeploy(baseDeployEnv, { fetchImpl: fetchBetween, now: () => fixedNowMs }), deployMode: true });
  reservasApp = buildReservas({ pool: reservasPool, directory: createReservasDeploy(baseDeployEnv, { fetchImpl: fetchBetween, now: () => fixedNowMs }), deployMode: true });
  chavesApp = buildChaves({ pool: chavesPool, directory: createChavesDeploy(baseDeployEnv, { fetchImpl: fetchBetween }), deployMode: true, serviceToken: deploySecrets.CHAVES_SERVICE_TOKEN });
  notificacoesApp = buildNotificacoes({ pool: notificacoesPool, directory: createNotificacoesDeploy(baseDeployEnv, { fetchImpl: fetchBetween }), deployMode: true });
  portaApp = buildAcessoPorta({
    ...createPortaDeployConfig(baseDeployEnv),
    deviceRepository: { identificar: async (valor) => /^20000000-0000-4000-8000-00000000000[123]$/.test(valor) ? { sala_id: valor } : null },
    fetchImpl: fetchBetween,
    now: () => new Date(fixedNowMs),
  });

  t.after(async () => {
    await Promise.all([
      usuariosApp.close(),
      salasApp.close(),
      reservasApp.close(),
      chavesApp.close(),
      notificacoesApp.close(),
      portaApp.close(),
    ]);
  });

  // 1. Health em deployMode relata modo: 'deploy' e /demo/catalogo não existe
  for (const app of [usuariosApp, salasApp, reservasApp, chavesApp, notificacoesApp, portaApp]) {
    const h = await app.inject('/health');
    assert.equal(h.statusCode, 200);
    assert.equal(h.json().modo, 'deploy');
  }

  // 2. Login real de discente e funcionário
  const studentLogin = await usuariosApp.inject({
    method: 'POST', url: '/auth/login',
    payload: { perfil: 'discente', email: 'sintetico1@discente.ufma.br', senha: 'SenhaForte123!' },
  });
  assert.equal(studentLogin.statusCode, 200);
  const studentHeaders = { authorization: `Bearer ${studentLogin.json().token}` };

  const employeeLogin = await usuariosApp.inject({
    method: 'POST', url: '/auth/login',
    payload: { perfil: 'funcionario', email: 'sintetico.func@ufma.br', senha: 'SenhaForte123!' },
  });
  assert.equal(employeeLogin.statusCode, 200);
  const employeeHeaders = { authorization: `Bearer ${employeeLogin.json().token}` };

  // 3. /demo/catalogo bloqueado em deploy (404)
  assert.equal((await reservasApp.inject({ url: '/demo/catalogo', headers: studentHeaders })).statusCode, 404);

  // 4. Revisão de PII: GET /discentes não expõe email nem telefone; discente não lê outro /usuarios/:id
  const discentesRes = await usuariosApp.inject({ url: '/discentes', headers: studentHeaders });
  assert.equal(discentesRes.statusCode, 200);
  assert.equal(discentesRes.json().discentes[0].email, undefined);
  assert.equal(discentesRes.json().discentes[0].telefone, undefined);
  assert.equal((await usuariosApp.inject({ url: `/usuarios/${studentIds[1]}`, headers: studentHeaders })).statusCode, 403);
  const empReadStudent = await usuariosApp.inject({ url: `/usuarios/${studentIds[0]}`, headers: employeeHeaders });
  assert.equal(empReadStudent.statusCode, 200);
  assert.equal(empReadStudent.json().email, undefined);
  assert.equal(empReadStudent.json().telefone, undefined);

  // 5. Discente não acessa histórico de chaves nem painel de chaves em deployMode
  assert.equal((await chavesApp.inject({ url: `/chaves/reservas/${randomUUID()}/historico`, headers: studentHeaders })).statusCode, 403);
  assert.equal((await chavesApp.inject({ url: '/chaves/dia?data=2070-01-01', headers: studentHeaders })).statusCode, 403);

  // 6. Discente cria reserva real (15:00-16:00 Fortaleza = 18:00-19:00 UTC)
  const created = await reservasApp.inject({
    method: 'POST', url: '/reservas', headers: studentHeaders,
    payload: {
      sala_id: roomId,
      inicio: '2070-01-01T15:00:00-03:00',
      fim: '2070-01-01T16:00:00-03:00',
      participante_ids: studentIds,
    },
  });
  assert.equal(created.statusCode, 201);
  const reservaId = created.json().reserva_id;

  // 7. Chaves do dia funciona com a sessão do funcionário (sem SERVICE_BEARER_TOKEN!)
  const painelChaves = await chavesApp.inject({ url: '/chaves/dia?data=2070-01-01', headers: employeeHeaders });
  assert.equal(painelChaves.statusCode, 200);
  assert.equal(painelChaves.json().chaves[0].responsavel, 'Discente Sintetico 1');

  // 8. Acesso à Porta: emissão de QR pelo participante; agenda e validação exigem credencial da porta ou funcionário
  const qrRes = await portaApp.inject({ method: 'POST', url: `/porta/reservas/${reservaId}/qrcode`, headers: studentHeaders });
  assert.equal(qrRes.statusCode, 200);
  const { qrConteudo } = qrRes.json();

  // Sem token -> 401; discente -> 403 em /porta/:sala/dia e /porta/validar-qr
  assert.equal((await portaApp.inject({ url: `/porta/${roomId}/dia?data=2070-01-01` })).statusCode, 401);
  assert.equal((await portaApp.inject({ url: `/porta/${roomId}/dia?data=2070-01-01`, headers: studentHeaders })).statusCode, 403);
  assert.equal((await portaApp.inject({ method: 'POST', url: '/porta/validar-qr', payload: { qrConteudo, salaId: roomId } })).statusCode, 401);
  assert.equal((await portaApp.inject({ method: 'POST', url: '/porta/validar-qr', headers: studentHeaders, payload: { qrConteudo, salaId: roomId } })).statusCode, 403);

  // Token de terminal isolado não substitui a sessão do funcionário e o dispositivo.
  const terminalHeaders = { authorization: `Bearer ${deploySecrets.PORTA_TERMINAL_TOKEN}` };
  assert.equal((await portaApp.inject({ url: '/porta/leituras-qr', headers: terminalHeaders })).statusCode, 401);
  assert.equal((await portaApp.inject({ url: `/porta/${roomId}/dia?data=2070-01-01`, headers: terminalHeaders })).statusCode, 401);
  const dispositivoHeaders = (salaId) => ({ ...employeeHeaders, cookie: `__Host-porta_dispositivo=${salaId}` });

  const agendaPorta = await portaApp.inject({ url: `/porta/${roomId}/dia?data=2070-01-01`, headers: dispositivoHeaders(roomId) });
  assert.equal(agendaPorta.statusCode, 200);
  assert.equal(agendaPorta.json().reservas.length, 1);
  assert.equal(agendaPorta.json().reservas[0].participante_ids, undefined);
  assert.equal(agendaPorta.json().reservas[0].responsavel_id, undefined);

  // As três salas coexistem na base simulada; a consulta atravessa Porta e Reservas.
  const outrasSalas = ['20000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000003'];
  for (const [i, salaId] of outrasSalas.entries()) {
    roomsMap.set(salaId, { sala_id: salaId, nome: `Sala 0${i + 2}`, capacidade: 8, bloco: 'Bloco A', ativa: true });
    const reservaExtraId = `30000000-0000-4000-8000-00000000000${i + 2}`;
    reservationsMap.set(reservaExtraId, { reserva_id: reservaExtraId, sala_id: salaId, inicio: '2070-01-01T12:00:00Z', fim: '2070-01-01T13:00:00Z', status: 'confirmada' });
  }
  for (const salaId of [roomId, ...outrasSalas]) {
    const resposta = await portaApp.inject({ url: `/porta/${salaId}/dia?data=2070-01-01`, headers: dispositivoHeaders(salaId) });
    assert.equal(resposta.statusCode, 200);
    assert.equal(resposta.json().reservas.length, 1);
    assert.equal(resposta.json().reservas[0].sala_id, salaId);
  }

  const validacao = await portaApp.inject({
    method: 'POST', url: '/porta/validar-qr', headers: dispositivoHeaders(roomId),
    payload: { qrConteudo, salaId: roomId, reservaIdEsperada: reservaId },
  });
  assert.equal(validacao.statusCode, 200);
  assert.equal(validacao.json().liberado, true);
  assert.equal(validacao.json().reserva.participante_ids, undefined);
  assert.equal(validacao.json().reserva.salaNome, 'Sala 01');

  // Funcionário lê leituras-qr
  const leituras = await portaApp.inject({ url: '/porta/leituras-qr?data=2070-01-01', headers: employeeHeaders });
  assert.equal(leituras.statusCode, 200);
  assert.equal(leituras.json().leituras.length, 1);
  assert.equal(leituras.json().leituras[0].reservaId, reservaId);

  // Notificações autentica sessão real
  const avisosRes = await notificacoesApp.inject({ url: '/avisos', headers: studentHeaders });
  assert.equal(avisosRes.statusCode, 200);
  assert.equal((await usuariosApp.inject({ method: 'POST', url: '/auth/logout', headers: employeeHeaders })).statusCode, 204);
  assert.equal((await portaApp.inject({ url: '/porta/dia', headers: dispositivoHeaders(roomId) })).statusCode, 401);
  assert.equal((await portaApp.inject({ url: '/porta/dispositivo', headers: { cookie: dispositivoHeaders(roomId).cookie } })).json().pareado, true);
});
