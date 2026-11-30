import Fastify from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { signInternalToken, timingSafeTokenMatch } from '../internal-auth.mjs';
import { assinarQr, avaliarAcessoReserva, interpretarQrCode } from './domain.js';

function dataNoFuso(date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Fortaleza', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date);
}

function idReserva(reserva) {
  return reserva?.reserva_id ?? reserva?.reservaId ?? reserva?.id ?? null;
}

function idSala(reserva) {
  return reserva?.sala_id ?? reserva?.salaId ?? null;
}

function sanitizarReservaPorta(reserva, salaNome = null) {
  if (!reserva || typeof reserva !== 'object') return null;
  return {
    reserva_id: idReserva(reserva),
    sala_id: idSala(reserva),
    inicio: reserva.inicio ?? null,
    fim: reserva.fim ?? null,
    status: reserva.status ?? null,
    ...(salaNome ? { salaNome } : (reserva.salaNome ? { salaNome: reserva.salaNome } : {})),
  };
}

function registrarLeituraQr(leiturasQrRecentes, { reservaId, salaId, salaNome, liberadoEm }) {
  const item = {
    reservaId: reservaId ? String(reservaId) : null,
    salaId: salaId ? String(salaId) : null,
    salaNome: salaNome || null,
    origem: 'qrcode',
    statusChave: 'Aberto via QR Code',
    liberadoEm: liberadoEm || new Date().toISOString(),
  };

  leiturasQrRecentes.unshift(item);
  if (leiturasQrRecentes.length > 200) {
    leiturasQrRecentes.length = 200;
  }
  return item;
}

export function buildApp(options = {}) {
  const deployMode = options.deployMode ?? (process.env.DEPLOY_MODE === 'true');
  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: 16_384,
  });

  const salasApiUrl = (options.salasApiUrl || process.env.SALAS_API_URL || 'http://127.0.0.1:3002').replace(/\/$/, '');
  const reservasApiUrl = (options.reservasApiUrl || process.env.RESERVAS_API_URL || 'http://127.0.0.1:3001').replace(/\/$/, '');
  const usuariosApiUrl = (options.usuariosApiUrl || process.env.USUARIOS_API_URL || 'http://127.0.0.1:3003').replace(/\/$/, '');

  // Em modo deploy, não existe SERVICE_BEARER_TOKEN nem DEMO_TOKEN_FUNCIONARIO:
  // usa-se credenciais técnicas internas segregadas com audience/escopo.
  const serviceToken = deployMode
    ? ''
    : (options.serviceToken || process.env.SERVICE_BEARER_TOKEN || process.env.DEMO_TOKEN_FUNCIONARIO || '');
  const portaReservasToken = options.portaReservasToken || process.env.PORTA_RESERVAS_TOKEN || '';
  const portaSalasToken = options.portaSalasToken || process.env.PORTA_SALAS_TOKEN || '';
  const portaTerminalToken = options.portaTerminalToken || process.env.PORTA_TERMINAL_TOKEN || '';
  const signingSecret = options.signingSecret || process.env.QR_SIGNING_SECRET || '';

  const fetchImpl = options.fetchImpl || fetch;
  const now = options.now || (() => new Date());
  const reusoBloqueadoMs = options.reusoBloqueadoMs ?? 30_000;
  const leiturasQrRecentes = [];
  const aberturasRecentes = new Map();
  const acionarPorta =
    options.acionarPorta ||
    (async ({ salaId, reservaId }) => {
      // Aqui você pode chamar um webhook/relé/GPIO real da fechadura.
      return { acionado: true, modo: 'simulado', salaId, reservaId, em: now().toISOString() };
    });

  const authHeaders = serviceToken ? { authorization: `Bearer ${serviceToken}` } : {};

  function internalHeaders(secret, audience, scope) {
    const token = signInternalToken({
      secret,
      issuer: 'acesso-porta',
      audience,
      scope,
      nowMs: now().getTime(),
    });
    return { authorization: `Bearer ${token}` };
  }

  async function exigirFuncionarioSessao(request, reply) {
    const header = request.headers.authorization || '';
    if (!/^Bearer \S+$/.test(header)) return reply.code(401).send({ erro: 'Autenticação necessária.' });
    try {
      const res = await fetchImpl(`${usuariosApiUrl}/auth/me`, {
        headers: { authorization: header },
        signal: AbortSignal.timeout(5000),
      });
      if (res.status === 401 || res.status === 403) return reply.code(401).send({ erro: 'Sessão inválida.' });
      if (!res.ok) return reply.code(503).send({ erro: 'Autenticação indisponível.' });
      const actor = await res.json();
      if (actor?.perfil !== 'funcionario' || actor?.ativo !== true) {
        return reply.code(403).send({ erro: 'Acesso restrito a funcionário.' });
      }
    } catch {
      return reply.code(503).send({ erro: 'Autenticação indisponível.' });
    }
  }

  async function exigirAcessoPorta(request, reply) {
    const header = request.headers.authorization || '';
    if (!/^Bearer \S+$/.test(header)) return reply.code(401).send({ erro: 'Autenticação necessária.' });
    if (timingSafeTokenMatch(header, portaTerminalToken)) return;
    return exigirFuncionarioSessao(request, reply);
  }

  async function exigirFuncionarioDemo(request, reply) {
    const header = request.headers.authorization || '';
    if (!/^Bearer \S+$/.test(header)) return reply.code(401).send({ erro: 'Autenticação necessária.' });
    const token = Buffer.from(header.slice(7));
    const service = Buffer.from(serviceToken);
    if (service.length >= 32 && token.length === service.length && timingSafeEqual(token, service)) return;
    return exigirFuncionarioSessao(request, reply);
  }

  async function buscarSala(salaId) {
    const url = deployMode
      ? `${salasApiUrl}/interno/porta/salas/${encodeURIComponent(salaId)}`
      : `${salasApiUrl}/salas/${encodeURIComponent(salaId)}`;
    const headers = deployMode
      ? internalHeaders(portaSalasToken, 'salas', 'porta:agenda')
      : authHeaders;
    const res = await fetchImpl(url, {
      headers,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const body = await res.json();
    return body?.sala ?? body ?? null;
  }

  async function buscarReservasDemo(salaId, data) {
    const reservas = [];
    // O contrato real usa sala_id e paginacao; nao depender da primeira pagina.
    for (let offset = 0; offset < 10_000; offset += 100) {
      const query = new URLSearchParams({ sala_id: String(salaId), limite: '100', offset: String(offset) });
      if (data) query.set('data', data);
      const res = await fetchImpl(`${reservasApiUrl}/reservas?${query}`, {
        headers: authHeaders,
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`Falha ao consultar reservas (${res.status})`);
      const body = await res.json();
      const pagina = Array.isArray(body) ? body : (body?.reservas ?? body?.itens ?? []);
      if (!Array.isArray(pagina)) throw new Error('Resposta de reservas invalida');
      reservas.push(...pagina);
      if (pagina.length < 100) return reservas;
    }
    throw new Error('Limite de paginacao de reservas excedido');
  }

  async function buscarAgendaSala(salaId, data) {
    if (!deployMode) return buscarReservasDemo(salaId, data);
    const query = new URLSearchParams({ data: String(data) });
    const res = await fetchImpl(
      `${reservasApiUrl}/interno/porta/salas/${encodeURIComponent(salaId)}/agenda?${query}`,
      {
        headers: internalHeaders(portaReservasToken, 'reservas', 'porta:agenda'),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!res.ok) throw new Error(`Falha ao consultar agenda (${res.status})`);
    const body = await res.json();
    if (!Array.isArray(body?.reservas)) throw new Error('Resposta de agenda invalida');
    return body.reservas.map((item) => sanitizarReservaPorta(item));
  }

  async function buscarReservaParaValidacao(reservaId, salaAlvo) {
    if (!deployMode) {
      const reservas = await buscarReservasDemo(salaAlvo);
      return reservas.find((r) => String(idReserva(r)) === String(reservaId)) ?? null;
    }
    const res = await fetchImpl(
      `${reservasApiUrl}/interno/porta/reservas/${encodeURIComponent(reservaId)}`,
      {
        headers: internalHeaders(portaReservasToken, 'reservas', 'porta:validar'),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Falha ao validar reserva (${res.status})`);
    return res.json();
  }

  app.get('/health', async () => ({
    status: 'ok',
    servico: 'acesso-porta',
    modo: deployMode ? 'deploy' : 'demo',
  }));

  app.get('/ready', async () => ({
    status: 'ok',
    servico: 'acesso-porta',
  }));

  app.get('/porta/leituras-qr', {
    preHandler: deployMode ? exigirFuncionarioSessao : exigirFuncionarioDemo,
  }, async (request) => {
    const { salaId, data } = request.query ?? {};
    const filtradas = leiturasQrRecentes.filter((item) => {
      if (salaId && String(item.salaId) !== String(salaId)) return false;
      if (data && dataNoFuso(new Date(item.liberadoEm)) !== String(data)) return false;
      return true;
    });

    return { leituras: filtradas };
  });

  app.get('/porta/:salaId/dia', {
    preHandler: deployMode ? exigirAcessoPorta : exigirFuncionarioDemo,
  }, async (request, reply) => {
    const { salaId } = request.params;
    const dataAlvo = String(request.query?.data || dataNoFuso(now()));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dataAlvo)) {
      return reply.code(400).send({ erro: 'Data inválida.' });
    }

    try {
      const [sala, todasReservas] = await Promise.all([
        buscarSala(salaId).catch(() => null),
        buscarAgendaSala(salaId, dataAlvo),
      ]);

      const reservasDoDia = todasReservas
        .sort((a, b) => String(a.inicio ?? '').localeCompare(String(b.inicio ?? '')));

      return {
        sala: sala ?? { id: salaId, nome: `Sala ${salaId}` },
        data: dataAlvo,
        reservas: reservasDoDia,
      };
    } catch (err) {
      reply.code(502);
      return deployMode
        ? { erro: 'Não foi possível carregar os dados da porta.' }
        : { erro: 'Não foi possível carregar os dados da porta.', detalhe: err.message };
    }
  });

  app.post('/porta/reservas/:reservaId/qrcode', async (request, reply) => {
    if (Buffer.byteLength(signingSecret) < 32) return reply.code(503).send({ erro: 'Assinatura não configurada.' });
    const authorization = request.headers.authorization || '';
    if (!/^Bearer \S+$/.test(authorization)) return reply.code(401).send({ erro: 'Autenticação necessária.' });
    try {
      const res = await fetchImpl(`${reservasApiUrl}/reservas/${encodeURIComponent(request.params.reservaId)}`, {
        headers: { authorization },
        signal: AbortSignal.timeout(5000),
      });
      if ([401, 403, 404].includes(res.status)) return reply.code(res.status).send({ erro: 'Consulta da reserva não autorizada.' });
      if (!res.ok) return reply.code(503).send({ erro: 'Serviço de reservas indisponível.' });
      const reserva = await res.json();
      if (String(idReserva(reserva)) !== request.params.reservaId || !idSala(reserva) || reserva.status !== 'confirmada') {
        return reply.code(403).send({ erro: 'Reserva não disponível para acesso.' });
      }
      return {
        qrConteudo: assinarQr(String(idReserva(reserva)), String(idSala(reserva)), signingSecret, now().getTime()),
        validadeSegundos: 300,
      };
    } catch {
      return reply.code(503).send({ erro: 'Serviço de reservas indisponível.' });
    }
  });

  const validarQrOptions = deployMode ? { preHandler: exigirAcessoPorta } : {};

  app.post('/porta/validar-qr', validarQrOptions, async (request, reply) => {
    const { qrConteudo, salaId, reservaIdEsperada } = request.body ?? {};
    if (Buffer.byteLength(signingSecret) < 32) return reply.code(503).send({ liberado: false, motivo: 'Assinatura não configurada.' });
    const interpretado = interpretarQrCode(qrConteudo, signingSecret, now().getTime());

    if (!interpretado.ok) {
      reply.code(400);
      return { liberado: false, motivo: interpretado.motivo };
    }

    const { reservaId, salaId: salaQr } = interpretado.dados;
    if (reservaIdEsperada && String(reservaIdEsperada) !== String(reservaId)) {
      reply.code(403);
      return { liberado: false, motivo: 'Este QR Code não corresponde à reserva selecionada na porta.' };
    }

    const salaAlvo = salaId || salaQr;
    if (!salaAlvo) {
      reply.code(400);
      return { liberado: false, motivo: 'Informe a sala onde o QR Code foi lido.' };
    }
    if (salaId && salaQr && String(salaId) !== String(salaQr)) {
      reply.code(403);
      return { liberado: false, motivo: 'Este QR Code pertence a outra sala.' };
    }

    try {
      const reserva = await buscarReservaParaValidacao(reservaId, salaAlvo);
      const avaliacao = avaliarAcessoReserva({ reserva, salaIdEsperada: salaAlvo, agoraMs: now().getTime() });

      if (!avaliacao.permitido) {
        reply.code(403);
        return {
          liberado: false,
          motivo: avaliacao.motivo,
          reserva: deployMode ? sanitizarReservaPorta(reserva) : reserva,
        };
      }

      const abertaEmMs = aberturasRecentes.get(String(reservaId));
      if (abertaEmMs && now().getTime() - abertaEmMs < reusoBloqueadoMs) {
        reply.code(409);
        return { liberado: false, motivo: 'Este QR Code ja liberou esta porta recentemente. Aguarde antes de tentar novamente.' };
      }

      const salaInfo = deployMode ? await buscarSala(idSala(reserva)).catch(() => null) : null;
      const salaNome = reserva?.salaNome || reserva?.sala || salaInfo?.nome || null;
      const reservaResposta = deployMode ? sanitizarReservaPorta(reserva, salaNome) : reserva;

      const abertura = await acionarPorta({ salaId: idSala(reserva), reservaId, reserva: reservaResposta });
      aberturasRecentes.set(String(reservaId), now().getTime());
      const registroQr = registrarLeituraQr(leiturasQrRecentes, {
        reservaId,
        salaId: idSala(reserva),
        salaNome,
        liberadoEm: abertura?.em,
      });

      return {
        liberado: true,
        motivo: avaliacao.motivo,
        abertura,
        leituraQr: registroQr,
        reserva: reservaResposta,
      };
    } catch (err) {
      reply.code(502);
      return deployMode
        ? { liberado: false, motivo: 'Erro ao validar reserva no serviço de reservas.' }
        : { liberado: false, motivo: 'Erro ao validar reserva no serviço de reservas.', detalhe: err.message };
    }
  });

  return app;
}
