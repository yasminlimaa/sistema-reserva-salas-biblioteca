import Fastify from 'fastify';
import { timingSafeEqual } from 'node:crypto';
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
  const app = Fastify({ logger: false });

  const salasApiUrl = (options.salasApiUrl || process.env.SALAS_API_URL || 'http://127.0.0.1:3002').replace(/\/$/, '');
  const reservasApiUrl = (options.reservasApiUrl || process.env.RESERVAS_API_URL || 'http://127.0.0.1:3001').replace(/\/$/, '');
  // As APIs de Salas e Reservas exigem o token do funcionario na demo. O
  // token continua somente no processo da porta; o navegador nao o recebe.
  const serviceToken = options.serviceToken || process.env.SERVICE_BEARER_TOKEN || process.env.DEMO_TOKEN_FUNCIONARIO || '';
  const signingSecret = options.signingSecret || process.env.QR_SIGNING_SECRET || '';
  const usuariosApiUrl = (options.usuariosApiUrl || process.env.USUARIOS_API_URL || 'http://127.0.0.1:3003').replace(/\/$/, '');
  const fetchImpl = options.fetchImpl || fetch;
  const now = options.now || (() => new Date());
  const reusoBloqueadoMs = options.reusoBloqueadoMs ?? 30_000;
  const leiturasQrRecentes = [];
  const aberturasRecentes = new Map();
  const acionarPorta =
    options.acionarPorta ||
    (async ({ salaId, reservaId }) => {
      // Aqui você pode chamar um webhook/relé/GPIO real da fechadura.
      return { acionado: true, modo: 'simulado', salaId, reservaId, em: new Date().toISOString() };
    });

  const authHeaders = serviceToken ? { authorization: `Bearer ${serviceToken}` } : {};

  async function exigirFuncionario(request, reply) {
    const header = request.headers.authorization || '';
    if (!/^Bearer \S+$/.test(header)) return reply.code(401).send({ erro: 'Autenticação necessária.' });
    const token = Buffer.from(header.slice(7));
    const service = Buffer.from(serviceToken);
    if (service.length >= 32 && token.length === service.length && timingSafeEqual(token, service)) return;
    try {
      const res = await fetchImpl(`${usuariosApiUrl}/auth/me`, { headers: { authorization: header }, signal: AbortSignal.timeout(5000) });
      if (res.status === 401 || res.status === 403) return reply.code(401).send({ erro: 'Sessão inválida.' });
      if (!res.ok) return reply.code(503).send({ erro: 'Autenticação indisponível.' });
      const actor = await res.json();
      if (actor?.perfil !== 'funcionario' || actor?.ativo !== true) return reply.code(403).send({ erro: 'Acesso restrito a funcionário.' });
    } catch { return reply.code(503).send({ erro: 'Autenticação indisponível.' }); }
  }

  async function buscarSala(salaId) {
    const res = await fetchImpl(`${salasApiUrl}/salas/${encodeURIComponent(salaId)}`, {
      headers: authHeaders,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const body = await res.json();
    return body?.sala ?? body ?? null;
  }

  async function buscarReservas(salaId, data) {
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

  app.get('/health', async () => ({ status: 'ok', servico: 'acesso-porta' }));

  app.get('/porta/leituras-qr', { preHandler: exigirFuncionario }, async (request) => {
    const { salaId, data } = request.query ?? {};
    const filtradas = leiturasQrRecentes.filter((item) => {
      if (salaId && String(item.salaId) !== String(salaId)) return false;
      if (data && dataNoFuso(new Date(item.liberadoEm)) !== String(data)) return false;
      return true;
    });

    return { leituras: filtradas };
  });

  app.get('/porta/:salaId/dia', { preHandler: exigirFuncionario }, async (request, reply) => {
    const { salaId } = request.params;
    const dataAlvo = String(request.query?.data || dataNoFuso(now()));

    try {
      const [sala, todasReservas] = await Promise.all([
        buscarSala(salaId).catch(() => null),
        buscarReservas(salaId, dataAlvo),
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
      return { erro: 'Não foi possível carregar os dados da porta.', detalhe: err.message };
    }
  });

  app.post('/porta/reservas/:reservaId/qrcode', async (request, reply) => {
    if (Buffer.byteLength(signingSecret) < 32) return reply.code(503).send({ erro: 'Assinatura não configurada.' });
    const authorization = request.headers.authorization || '';
    if (!/^Bearer \S+$/.test(authorization)) return reply.code(401).send({ erro: 'Autenticação necessária.' });
    try {
      const res = await fetchImpl(`${reservasApiUrl}/reservas/${encodeURIComponent(request.params.reservaId)}`, { headers: { authorization }, signal: AbortSignal.timeout(5000) });
      if ([401, 403, 404].includes(res.status)) return reply.code(res.status).send({ erro: 'Consulta da reserva não autorizada.' });
      if (!res.ok) return reply.code(503).send({ erro: 'Serviço de reservas indisponível.' });
      const reserva = await res.json();
      if (String(idReserva(reserva)) !== request.params.reservaId || !idSala(reserva) || reserva.status !== 'confirmada') return reply.code(403).send({ erro: 'Reserva não disponível para acesso.' });
      return { qrConteudo: assinarQr(String(idReserva(reserva)), String(idSala(reserva)), signingSecret, now().getTime()), validadeSegundos: 300 };
    } catch { return reply.code(503).send({ erro: 'Serviço de reservas indisponível.' }); }
  });

  app.post('/porta/validar-qr', async (request, reply) => {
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
      const reservas = await buscarReservas(salaAlvo);
      const reserva = reservas.find((r) => String(idReserva(r)) === String(reservaId)) ?? null;
      const avaliacao = avaliarAcessoReserva({ reserva, salaIdEsperada: salaAlvo, agoraMs: now().getTime() });

      if (!avaliacao.permitido) {
        reply.code(403);
        return { liberado: false, motivo: avaliacao.motivo, reserva };
      }

      const abertaEmMs = aberturasRecentes.get(String(reservaId));
      if (abertaEmMs && now().getTime() - abertaEmMs < reusoBloqueadoMs) {
        reply.code(409);
        return { liberado: false, motivo: 'Este QR Code ja liberou esta porta recentemente. Aguarde antes de tentar novamente.' };
      }

      const abertura = await acionarPorta({ salaId: idSala(reserva), reservaId, reserva });
      aberturasRecentes.set(String(reservaId), now().getTime());
      const registroQr = registrarLeituraQr(leiturasQrRecentes, {
        reservaId,
        salaId: idSala(reserva),
        salaNome: reserva?.salaNome || reserva?.sala || null,
        liberadoEm: abertura?.em,
      });

      return {
        liberado: true,
        motivo: avaliacao.motivo,
        abertura,
        leituraQr: registroQr,
        reserva,
      };
    } catch (err) {
      reply.code(502);
      return { liberado: false, motivo: 'Erro ao validar reserva no serviço de reservas.', detalhe: err.message };
    }
  });

  return app;
}
