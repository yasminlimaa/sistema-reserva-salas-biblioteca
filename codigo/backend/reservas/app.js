import Fastify from 'fastify';
import { randomUUID } from 'node:crypto';
import { createRepository } from './repository.js';
import { ServiceError, validateInterval, validateParticipants } from './domain.js';

const uuid = { type: 'string', format: 'uuid' };
const params = { type: 'object', required: ['id'], additionalProperties: false, properties: { id: uuid } };

export function buildApp({ pool, directory, deployMode = false, logger = false }) {
  const app = Fastify({
    logger, bodyLimit: 16_384, genReqId: () => randomUUID(),
    ajv: { customOptions: { removeAdditional: false } },
  });
  const repository = createRepository(pool, { deployMode });
  const waiting = [];
  let creating = 0;

  function releaseCreation() {
    if (waiting.length) waiting.shift()();
    else creating--;
  }

  async function admitCreation() {
    // O pool remoto tem duas conexões por serviço. Limite o trabalho antes da autenticação.
    if (creating < 8) {
      creating++;
    } else {
      if (waiting.length >= 100) throw new ServiceError(503, 'RESERVAS_OCUPADO', 'Muitas reservas em andamento. Tente novamente.');
      await new Promise((resolve, reject) => {
        const next = () => { clearTimeout(timer); resolve(); };
        const timer = setTimeout(() => {
          waiting.splice(waiting.indexOf(next), 1);
          reject(new ServiceError(503, 'RESERVAS_OCUPADO', 'A espera para criar a reserva excedeu o limite. Tente novamente.'));
        }, 70_000);
        waiting.push(next);
      });
    }
    return releaseCreation;
  }

  app.setErrorHandler((error, request, reply) => {
    if (error.validation) {
      return reply.code(400).send({ codigo: 'ENTRADA_INVALIDA', mensagem: 'Parâmetros inválidos. Confira o contrato da API.', correlation_id: request.id });
    }
    if (error instanceof ServiceError) {
      return reply.code(error.statusCode).send({ codigo: error.code, mensagem: error.message, correlation_id: request.id });
    }
    const status = ['23503', '23514', '23505'].includes(error.code) ? 422
      : ['55P03', '40P01', '40001', 'ECONNREFUSED', 'ENOTFOUND', '57P01'].includes(error.code) ? 503
      : error.statusCode >= 400 && error.statusCode < 500 ? error.statusCode : 500;
    request.log.error({ code: error.code || 'ERRO_INTERNO' }, 'Falha na operação de Reservas');
    return reply.code(status).send({
      codigo: status === 503 ? 'DEPENDENCIA_INDISPONIVEL' : 'OPERACAO_RECUSADA',
      mensagem: status === 503 ? 'Dependência indisponível ou operação concorrente; tente novamente.' : 'Não foi possível concluir a operação.',
      correlation_id: request.id,
    });
  });

  app.get('/health', async () => (deployMode
    ? { status: 'ok', servico: 'reservas', modo: 'deploy' }
    : { status: 'ok', modo: 'demo', dependencias: 'usuarios-e-salas-ficticios' }));
  app.get('/ready', async (_request, reply) => {
    try { await pool.query('SELECT 1'); return { status: 'ok' }; }
    catch { return reply.code(503).send({ status: 'indisponivel' }); }
  });

  if (typeof directory.verifyPortaToken === 'function') {
    app.get('/interno/porta/salas/:id/agenda', {
      schema: {
        params,
        querystring: {
          type: 'object',
          additionalProperties: false,
          required: ['data'],
          properties: { data: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } },
        },
      },
      preHandler: async (request) => {
        const result = directory.verifyPortaToken(request.headers.authorization, 'porta:agenda');
        if (!result.ok) throw new ServiceError(401, 'NAO_AUTORIZADO', 'Credencial interna inválida.');
      },
    }, async (request) => ({
      reservas: await repository.doorAgendaByRoomAndDate(request.params.id.toLowerCase(), request.query.data),
    }));

    app.get('/interno/porta/reservas/:id', {
      schema: { params },
      preHandler: async (request) => {
        const result = directory.verifyPortaToken(request.headers.authorization, 'porta:validar');
        if (!result.ok) throw new ServiceError(401, 'NAO_AUTORIZADO', 'Credencial interna inválida.');
      },
    }, async (request) => repository.readForDoor(request.params.id.toLowerCase()));
  }

  app.post('/reservas', {
    schema: { body: {
      type: 'object', additionalProperties: false,
      required: ['sala_id', 'inicio', 'fim', 'participante_ids'],
      properties: {
        sala_id: uuid, inicio: { type: 'string', format: 'date-time' },
        fim: { type: 'string', format: 'date-time' },
        participante_ids: { type: 'array', minItems: 3, uniqueItems: true, items: uuid },
      },
    } },
  }, async (request, reply) => {
    const release = await admitCreation();
    try {
      if (reply.raw.destroyed) return reply.hijack();
      const actor = await directory.authenticate(request.headers.authorization);
      if (actor.perfil !== 'discente') throw new ServiceError(403, 'PERFIL_INVALIDO', 'A criação deve ser feita pelo discente responsável.');
      const input = { ...request.body, sala_id: request.body.sala_id.toLowerCase(),
        participante_ids: request.body.participante_ids.map((id) => id.toLowerCase()) };
      validateInterval(input.inicio, input.fim);
      validateParticipants(input.participante_ids, actor.id);
      await directory.validateRoom(input.sala_id, request.headers.authorization);
      await directory.validateStudents(input.participante_ids, request.headers.authorization);
      const reservation = await repository.create(input, actor.id, request.id);
      return reply.code(201).header('location', `/reservas/${reservation.reserva_id}`).send(reservation);
    } finally {
      release();
    }
  });

  app.register(async (authenticated) => {
    authenticated.addHook('preHandler', async (request) => {
      request.actor = await directory.authenticate(request.headers.authorization);
    });

    if (!deployMode) {
      authenticated.get('/demo/catalogo', async (request) => ({
        modo: 'demo', usuario: request.actor, ...directory.catalog,
      }));
    }

    authenticated.get('/disponibilidade', {
      schema: { querystring: { type: 'object', additionalProperties: false,
        required: ['sala_id', 'inicio', 'fim'], properties: {
          sala_id: uuid, inicio: { type: 'string', format: 'date-time' }, fim: { type: 'string', format: 'date-time' },
        } } },
    }, async (request) => {
      const { sala_id, inicio, fim } = request.query;
      validateInterval(inicio, fim);
      await directory.validateRoom(sala_id.toLowerCase(), request.headers.authorization);
      return { sala_id, inicio, fim, disponivel: await repository.available(sala_id, inicio, fim),
        aviso: 'Consulta de sala não garante criação nem valida conflitos dos participantes.' };
    });

    // Grade de ocupação de todas as salas em uma data (atende Disponibilidade.jsx sem expor participantes).
    authenticated.get('/ocupacao', {
      schema: { querystring: {
        type: 'object', additionalProperties: false, required: ['data'],
        properties: { data: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } },
      } },
    }, async (request) => ({
      data: request.query.data,
      ocupacoes: await repository.occupationByDate(request.query.data),
    }));

    authenticated.get('/reservas', {
      schema: { querystring: {
        type: 'object', additionalProperties: false,
        properties: {
          sala_id: uuid,
          data: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
          limite: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
          offset: { type: 'integer', minimum: 0, default: 0 },
        },
      } },
    }, async (request) => ({
      reservas: await repository.list(
        request.actor,
        request.query.sala_id,
        request.query.limite,
        request.query.offset,
        request.query.data,
      ),
      limite: request.query.limite, offset: request.query.offset,
    }));

    authenticated.get('/reservas/:id', { schema: { params } }, async (request) => {
      const reservation = await repository.read(request.params.id);
      if (request.actor.perfil !== 'funcionario' && !reservation.participante_ids.includes(request.actor.id)) {
        throw new ServiceError(403, 'CONSULTA_NAO_AUTORIZADA', 'Você não participa desta reserva.');
      }
      return reservation;
    });

    authenticated.post('/reservas/:id/cancelamento', { schema: { params } }, async (request) =>
      repository.cancel(request.params.id.toLowerCase(), request.actor, request.id, directory.blockCancellation));
  });

  return app;
}
