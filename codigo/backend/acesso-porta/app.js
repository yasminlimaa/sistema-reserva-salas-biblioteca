import Fastify from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { signInternalToken } from '../internal-auth.mjs';
import { assinarQr, avaliarAcessoReserva, interpretarQrCode } from './domain.js';
import { criarRepositorioDispositivos } from './dispositivos.js';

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
    trustProxy: options.trustProxy ?? (deployMode ? 'loopback, uniquelocal' : false),
  });
  const persistencePool = options.persistencePool;
  const dispositivos = options.deviceRepository ?? (persistencePool ? criarRepositorioDispositivos(persistencePool) : null);
  if (persistencePool) {
    persistencePool.on?.('error', () => app.log.error('Conexão ociosa com persistência indisponível.'));
    app.addHook('onClose', async () => { await persistencePool.end(); });
  }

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
  const signingSecret = options.signingSecret || process.env.QR_SIGNING_SECRET || '';

  const fetchImpl = options.fetchImpl || fetch;
  const now = options.now || (() => new Date());
  const reusoBloqueadoMs = options.reusoBloqueadoMs ?? 30_000;
  const leiturasQrRecentes = [];
  const aberturasRecentes = new Map();
  const aberturasEmAndamento = new Set();
  const credenciaisPorRequisicao = new WeakMap();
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

  function extrairCookieDispositivo(cookieHeader) {
    const itens = (cookieHeader || '')
      .split(';')
      .map((item) => item.trim())
      .filter((item) => item.startsWith('__Host-porta_dispositivo='));
    return itens.length === 1 ? itens[0].slice('__Host-porta_dispositivo='.length) : '';
  }

  function verificarMesmaOrigem(request, { exigirOrigin = false, exigirHttps = false, exigirJson = false } = {}) {
    const host = request.headers.host;
    const forwardedProto = request.headers['x-forwarded-proto'];
    if (deployMode && exigirHttps && forwardedProto !== 'https') return false;
    if (deployMode && forwardedProto !== undefined && forwardedProto !== 'https') return false;

    const origemHttps = host ? `https://${host}` : null;
    const origensAceitas = deployMode || exigirHttps
      ? [origemHttps]
      : [origemHttps, host ? `http://${host}` : null];

    const secFetchSite = request.headers['sec-fetch-site'];
    if (secFetchSite !== undefined) {
      const mutacao = request.method !== 'GET' && request.method !== 'HEAD';
      const permitidos = mutacao ? ['same-origin'] : ['same-origin', 'none'];
      if (!permitidos.includes(String(secFetchSite).toLowerCase())) return false;
    }

    const origin = request.headers.origin;
    if (exigirOrigin && !origin) return false;
    if (origin !== undefined && (!host || !origensAceitas.includes(origin))) return false;

    const referer = request.headers.referer;
    if (referer !== undefined) {
      try {
        const refOrigin = new URL(referer).origin;
        if (!host || !origensAceitas.includes(refOrigin)) return false;
      } catch {
        return false;
      }
    }

    if (exigirJson && !/^application\/json(?:\s*;|$)/i.test(String(request.headers['content-type'] || ''))) {
      return false;
    }
    return true;
  }

  async function executarNoPontoDeAutorizacao(request, operacao) {
    const credencial = credenciaisPorRequisicao.get(request) || '';
    if (dispositivos?.executarAutorizado) {
      return dispositivos.executarAutorizado(credencial, operacao);
    }
    const leitor = await dispositivos?.identificar(credencial);
    if (!leitor) return { autorizado: false };
    const resultado = await operacao(leitor);
    return { autorizado: true, leitor, resultado };
  }

  async function exigirAcessoPorta(request, reply) {
    if (!verificarMesmaOrigem(request)) {
      return reply.code(403).send({ erro: 'Origem da requisição não autorizada.' });
    }
    await exigirFuncionarioSessao(request, reply);
    if (reply.sent) return;
    try {
      const valor = extrairCookieDispositivo(request.headers.cookie);
      const leitor = await dispositivos?.identificar(valor);
      if (!leitor) return reply.code(403).send({ erro: 'Dispositivo não pareado ou revogado.' });
      request.leitorPorta = leitor;
      credenciaisPorRequisicao.set(request, valor);
    } catch { return reply.code(503).send({ erro: 'Identificação do dispositivo indisponível.' }); }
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

  app.get('/ready', async (_request, reply) => {
    if (!persistencePool) return reply.code(503).send({ status: 'indisponivel', servico: 'acesso-porta' });
    try {
      await persistencePool.query('SELECT l.leitor_id, l.sala_id, l.credencial_hash, p.codigo_hash, p.expira_em FROM acesso_porta.leitores l CROSS JOIN acesso_porta.pareamentos p LIMIT 0');
      return { status: 'ok', servico: 'acesso-porta' };
    }
    catch { return reply.code(503).send({ status: 'indisponivel', servico: 'acesso-porta' }); }
  });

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

  async function agendaPorta(request, reply) {
    reply.header('Cache-Control', 'no-store');
    const salaId = request.leitorPorta.sala_id;
    const dataAlvo = String(request.query?.data || dataNoFuso(now()));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dataAlvo)) {
      return reply.code(400).send({ erro: 'Data inválida.' });
    }

    try {
      const [sala, todasReservas] = await Promise.all([
        buscarSala(salaId).catch(() => null),
        buscarAgendaSala(salaId, dataAlvo),
      ]);
      if (!sala) return reply.code(404).send({ erro: 'Sala configurada no leitor não foi encontrada.' });

      const reservasDoDia = todasReservas
        .filter((reserva) => String(idSala(reserva) ?? '').toLowerCase() === salaId.toLowerCase())
        .sort((a, b) => String(a.inicio ?? '').localeCompare(String(b.inicio ?? '')));

      const confirmacao = await executarNoPontoDeAutorizacao(request, async (leitorAtual) => (
        String(leitorAtual.sala_id).toLowerCase() === salaId.toLowerCase()
      ));
      if (!confirmacao.autorizado || !confirmacao.resultado) {
        return reply.code(403).send({ erro: 'Dispositivo não pareado ou revogado.' });
      }

      return {
        sala,
        data: dataAlvo,
        reservas: reservasDoDia,
      };
    } catch (err) {
      reply.code(502);
      return deployMode
        ? { erro: 'Não foi possível carregar os dados da porta.' }
        : { erro: 'Não foi possível carregar os dados da porta.', detalhe: err.message };
    }
  }
  app.get('/porta/dia', { preHandler: exigirAcessoPorta }, agendaPorta);
  app.get('/porta/:salaId/dia', { preHandler: exigirAcessoPorta }, agendaPorta);

  app.get('/porta/dispositivo', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!verificarMesmaOrigem(request)) {
      return reply.code(403).send({ erro: 'Origem da requisição não autorizada.' });
    }
    try {
      const valor = extrairCookieDispositivo(request.headers.cookie);
      const leitor = Boolean(valor) && await dispositivos?.identificar(valor);
      return { pareado: Boolean(leitor) };
    } catch { return reply.code(503).send({ erro: 'Identificação do dispositivo indisponível.' }); }
  });

  const tentativasPareamento = new Map();
  let janelaGlobalPareamento = { inicio: 0, total: 0 };
  app.post('/porta/parear', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!verificarMesmaOrigem(request, { exigirOrigin: true, exigirHttps: true, exigirJson: true })) {
      return reply.code(403).send({ erro: 'Pareamento exige conexão HTTPS de mesma origem.' });
    }
    const chave = request.ip;
    const instante = Date.now();
    const anterior = tentativasPareamento.get(chave);
    const estado = anterior && instante - anterior.inicio < 60_000 ? anterior : { inicio: instante, total: 0 };
    estado.total += 1;
    if (tentativasPareamento.size >= 1000) {
      for (const [ip, item] of tentativasPareamento) {
        if (instante - item.inicio >= 60_000) tentativasPareamento.delete(ip);
      }
    }
    if (!tentativasPareamento.has(chave) && tentativasPareamento.size >= 5000) {
      const maisAntigo = tentativasPareamento.keys().next().value;
      if (maisAntigo !== undefined) tentativasPareamento.delete(maisAntigo);
    }
    tentativasPareamento.set(chave, estado);
    if (estado.total > (options.pairRateLimit ?? 10)) {
      return reply.code(429).send({ erro: 'Muitas tentativas. Aguarde um minuto.' });
    }
    if (instante - janelaGlobalPareamento.inicio >= 60_000) {
      janelaGlobalPareamento = { inicio: instante, total: 0 };
    }
    janelaGlobalPareamento.total += 1;
    if (janelaGlobalPareamento.total > (options.pairGlobalRateLimit ?? 60)) {
      return reply.code(429).send({ erro: 'Muitas tentativas. Aguarde um minuto.' });
    }
    try {
      if (!dispositivos) return reply.code(503).send({ erro: 'Pareamento indisponível.' });
      const resultado = await dispositivos.parear(request.body?.codigo);
      if (!resultado) return reply.code(400).send({ erro: 'Código inválido, expirado ou já utilizado.' });
      reply.header('Set-Cookie', `__Host-porta_dispositivo=${resultado.credencial}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict`);
      return { pareado: true };
    } catch { return reply.code(503).send({ erro: 'Pareamento indisponível.' }); }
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

  const validarQrOptions = { preHandler: exigirAcessoPorta };

  app.post('/porta/validar-qr', validarQrOptions, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!verificarMesmaOrigem(request)) {
      return reply.code(403).send({ liberado: false, motivo: 'Origem da requisição não autorizada.' });
    }
    const { qrConteudo, reservaIdEsperada } = request.body ?? {};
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

    const salaAlvo = request.leitorPorta.sala_id.toLowerCase();
    if (salaQr && salaAlvo !== String(salaQr).toLowerCase()) {
      reply.code(403);
      return { liberado: false, motivo: 'Este QR Code pertence a outra sala.' };
    }

    try {
      const salaConfigurada = await buscarSala(salaAlvo);
      if (!salaConfigurada) {
        reply.code(400);
        return { liberado: false, motivo: 'A sala configurada no leitor não foi encontrada.' };
      }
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

      const salaInfo = deployMode ? await buscarSala(idSala(reserva)).catch(() => null) : null;
      const salaNome = reserva?.salaNome || reserva?.sala || salaInfo?.nome || null;
      const reservaResposta = deployMode ? sanitizarReservaPorta(reserva, salaNome) : reserva;
      const chaveReserva = String(reservaId);

      // Ponto de autorização consistente: revalida o dispositivo sob lock FOR SHARE
      // antes de acionar a porta, serializando-se com revogação/substituição (FOR UPDATE).
      const execucao = await executarNoPontoDeAutorizacao(request, async (leitorAtual) => {
        if (String(leitorAtual.sala_id).toLowerCase() !== salaAlvo) {
          return { status: 403, body: { liberado: false, motivo: 'Dispositivo não pareado ou revogado.' } };
        }
        const abertaEmMs = aberturasRecentes.get(chaveReserva);
        if (aberturasEmAndamento.has(chaveReserva) || (abertaEmMs && now().getTime() - abertaEmMs < reusoBloqueadoMs)) {
          return {
            status: 409,
            body: { liberado: false, motivo: 'Este QR Code ja liberou esta porta recentemente. Aguarde antes de tentar novamente.' },
          };
        }
        aberturasEmAndamento.add(chaveReserva);
        try {
          const abertura = await acionarPorta({ salaId: idSala(reserva), reservaId, reserva: reservaResposta });
          aberturasRecentes.set(chaveReserva, now().getTime());
          const registroQr = registrarLeituraQr(leiturasQrRecentes, {
            reservaId,
            salaId: idSala(reserva),
            salaNome,
            liberadoEm: abertura?.em,
          });
          return {
            status: 200,
            body: {
              liberado: true,
              motivo: avaliacao.motivo,
              abertura,
              leituraQr: registroQr,
              reserva: reservaResposta,
            },
          };
        } finally {
          aberturasEmAndamento.delete(chaveReserva);
        }
      });

      if (!execucao.autorizado) {
        reply.code(403);
        return { liberado: false, motivo: 'Dispositivo não pareado ou revogado.' };
      }
      if (execucao.resultado.status !== 200) {
        reply.code(execucao.resultado.status);
      }
      return execucao.resultado.body;
    } catch (err) {
      reply.code(502);
      return deployMode
        ? { liberado: false, motivo: 'Erro ao validar reserva no serviço de reservas.' }
        : { liberado: false, motivo: 'Erro ao validar reserva no serviço de reservas.', detalhe: err.message };
    }
  });

  return app;
}
