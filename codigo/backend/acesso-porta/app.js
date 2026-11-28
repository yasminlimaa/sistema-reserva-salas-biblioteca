import Fastify from 'fastify';
import { avaliarAcessoReserva, interpretarQrCode } from './domain.js';

function mesmaDataLocal(isoString, dataAlvo) {
  if (!isoString || !dataAlvo) return false;
  return String(isoString).slice(0, 10) === dataAlvo;
}

export function buildApp(options = {}) {
  const app = Fastify({ logger: false });

  const salasApiUrl = (options.salasApiUrl || process.env.SALAS_API_URL || 'http://127.0.0.1:3002').replace(/\/$/, '');
  const reservasApiUrl = (options.reservasApiUrl || process.env.RESERVAS_API_URL || 'http://127.0.0.1:3001').replace(/\/$/, '');
  const serviceToken = options.serviceToken || process.env.SERVICE_BEARER_TOKEN || '';
  const acionarPorta =
    options.acionarPorta ||
    (async ({ salaId, reservaId }) => {
      // Aqui você pode chamar um webhook/relé/GPIO real da fechadura.
      return { acionado: true, modo: 'simulado', salaId, reservaId, em: new Date().toISOString() };
    });

  const authHeaders = serviceToken ? { authorization: `Bearer ${serviceToken}` } : {};

  async function buscarSala(salaId) {
    const res = await fetch(`${salasApiUrl}/salas/${encodeURIComponent(salaId)}`, {
      headers: authHeaders,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const body = await res.json();
    return body?.sala ?? body ?? null;
  }

  async function buscarReservas(salaId) {
    const url = `${reservasApiUrl}/reservas?salaId=${encodeURIComponent(salaId)}`;
    const res = await fetch(url, {
      headers: authHeaders,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`Falha ao consultar reservas (${res.status})`);
    }
    const body = await res.json();
    return Array.isArray(body) ? body : (body?.reservas ?? body?.itens ?? []);
  }

  app.get('/health', async () => ({ status: 'ok', servico: 'acesso-porta' }));

  app.get('/porta/:salaId/dia', async (request, reply) => {
    const { salaId } = request.params;
    const dataAlvo = String(request.query?.data || new Date().toISOString().slice(0, 10));

    try {
      const [sala, todasReservas] = await Promise.all([
        buscarSala(salaId).catch(() => null),
        buscarReservas(salaId),
      ]);

      const reservasDoDia = todasReservas
        .filter((r) => mesmaDataLocal(r.inicio ?? r.dataInicio, dataAlvo))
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

  app.post('/porta/validar-qr', async (request, reply) => {
    const { qrConteudo, salaId } = request.body ?? {};
    const interpretado = interpretarQrCode(qrConteudo);

    if (!interpretado.ok) {
      reply.code(400);
      return { liberado: false, motivo: interpretado.motivo };
    }

    const { reservaId, salaId: salaQr } = interpretado.dados;
    const salaAlvo = salaId || salaQr;

    try {
      const reservas = salaAlvo ? await buscarReservas(salaAlvo) : [];
      const reserva = reservas.find((r) => String(r.id) === String(reservaId)) ?? null;
      const avaliacao = avaliarAcessoReserva({ reserva, salaIdEsperada: salaAlvo });

      if (!avaliacao.permitido) {
        reply.code(403);
        return { liberado: false, motivo: avaliacao.motivo, reserva };
      }

      const abertura = await acionarPorta({ salaId: salaAlvo, reservaId, reserva });
      return {
        liberado: true,
        motivo: avaliacao.motivo,
        abertura,
        reserva,
      };
    } catch (err) {
      reply.code(502);
      return { liberado: false, motivo: 'Erro ao validar reserva no serviço de reservas.', detalhe: err.message };
    }
  });

  return app;
}