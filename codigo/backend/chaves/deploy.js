import { assertDeployEnvironment, assertSecret } from '../internal-auth.mjs';
import { ServiceError } from './domain.js';

export function createDeployAdapter(env = process.env, { fetchImpl = fetch, timeoutMs = 5_000 } = {}) {
  assertDeployEnvironment(env, [
    'USUARIOS_API_URL',
    'SALAS_API_URL',
    'RESERVAS_API_URL',
    'CHAVES_SERVICE_TOKEN',
  ]);
  assertSecret(env.CHAVES_SERVICE_TOKEN, 'CHAVES_SERVICE_TOKEN');

  const usuariosBase = env.USUARIOS_API_URL.replace(/\/+$/, '');
  const salasBase = env.SALAS_API_URL.replace(/\/+$/, '');
  const reservasBase = env.RESERVAS_API_URL.replace(/\/+$/, '');

  function authHeaderOrThrow(authorization) {
    if (!authorization || !/^Bearer \S+$/.test(authorization)) {
      throw new ServiceError(401, 'NAO_AUTENTICADO', 'Sessão de funcionário obrigatória.');
    }
    return { authorization };
  }

  return {
    async authenticate(header) {
      if (!header || !/^Bearer \S+$/.test(header)) {
        throw new ServiceError(401, 'NAO_AUTENTICADO', 'Token de autenticação ausente ou inválido.');
      }
      let response;
      try {
        response = await fetchImpl(`${usuariosBase}/auth/me`, {
          method: 'GET',
          headers: { authorization: header },
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        throw new ServiceError(503, 'DEPENDENCIA_INDISPONIVEL', 'Serviço de Usuários indisponível para verificar autenticação.');
      }
      if (response.status === 401 || response.status === 403) {
        throw new ServiceError(response.status, 'NAO_AUTENTICADO', 'Sessão inválida, expirada ou sem autorização.');
      }
      if (response.status !== 200) {
        throw new ServiceError(503, 'DEPENDENCIA_INDISPONIVEL', 'Serviço de Usuários indisponível para verificar autenticação.');
      }
      const user = await response.json().catch(() => null);
      if (
        !user ||
        typeof user.id !== 'string' ||
        !user.id.trim() ||
        user.usuario_id !== user.id ||
        !['discente', 'funcionario'].includes(user.perfil) ||
        user.ativo !== true
      ) {
        throw new ServiceError(503, 'DEPENDENCIA_INDISPONIVEL', 'Serviço de Usuários retornou uma identidade inválida.');
      }
      return {
        id: user.id,
        usuario_id: user.id,
        perfil: user.perfil,
        ativo: true,
        nome: typeof user.nome === 'string' ? user.nome : '',
      };
    },

    async getReservation(reservaId, authorization) {
      const headers = authHeaderOrThrow(authorization);
      let response;
      try {
        response = await fetchImpl(`${reservasBase}/reservas/${encodeURIComponent(reservaId)}`, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        throw new ServiceError(503, 'DEPENDENCIA_INDISPONIVEL', 'Serviço de Reservas indisponível.');
      }
      if (response.status === 401 || response.status === 403) {
        throw new ServiceError(response.status, 'ACESSO_NAO_AUTORIZADO', 'Sessão sem autorização para consultar a reserva.');
      }
      if (response.status === 404) {
        throw new ServiceError(404, 'RESERVA_NAO_ENCONTRADA', 'Reserva não encontrada no serviço de Reservas.');
      }
      if (response.status !== 200) {
        throw new ServiceError(503, 'DEPENDENCIA_INDISPONIVEL', 'Não foi possível consultar a reserva.');
      }
      return response.json();
    },

    async listReservationsByDate(data, authorization) {
      const headers = authHeaderOrThrow(authorization);
      const reservations = [];
      for (let offset = 0; offset < 10_000; offset += 100) {
        let response;
        try {
          response = await fetchImpl(
            `${reservasBase}/reservas?limite=100&offset=${offset}&data=${encodeURIComponent(data)}`,
            { headers, signal: AbortSignal.timeout(timeoutMs) },
          );
        } catch {
          throw new ServiceError(503, 'DEPENDENCIA_INDISPONIVEL', 'Serviço de Reservas indisponível.');
        }
        if (response.status === 401 || response.status === 403) {
          throw new ServiceError(response.status, 'ACESSO_NAO_AUTORIZADO', 'Sessão sem autorização para listar reservas.');
        }
        if (response.status !== 200) {
          throw new ServiceError(503, 'DEPENDENCIA_INDISPONIVEL', 'Não foi possível listar as reservas do dia.');
        }
        const body = await response.json().catch(() => null);
        if (!Array.isArray(body?.reservas)) {
          throw new ServiceError(503, 'DEPENDENCIA_INDISPONIVEL', 'Lista de reservas inválida.');
        }
        reservations.push(...body.reservas.filter((r) => r.status === 'confirmada'));
        if (body.reservas.length < 100) return reservations;
      }
      throw new ServiceError(503, 'DEPENDENCIA_INDISPONIVEL', 'Limite de páginas de reservas excedido.');
    },

    async listRooms(authorization) {
      const headers = authHeaderOrThrow(authorization);
      const rooms = [];
      for (let offset = 0; offset < 10_000; offset += 100) {
        let response;
        try {
          response = await fetchImpl(
            `${salasBase}/salas?limite=100&offset=${offset}`,
            { headers, signal: AbortSignal.timeout(timeoutMs) },
          );
        } catch {
          throw new ServiceError(503, 'DEPENDENCIA_INDISPONIVEL', 'Serviço de Salas indisponível.');
        }
        if (response.status === 401 || response.status === 403) {
          throw new ServiceError(response.status, 'ACESSO_NAO_AUTORIZADO', 'Sessão sem autorização para listar salas.');
        }
        if (response.status !== 200) {
          throw new ServiceError(503, 'DEPENDENCIA_INDISPONIVEL', 'Não foi possível listar as salas.');
        }
        const body = await response.json().catch(() => null);
        if (!Array.isArray(body?.salas)) {
          throw new ServiceError(503, 'DEPENDENCIA_INDISPONIVEL', 'Lista de salas inválida.');
        }
        rooms.push(...body.salas);
        if (body.salas.length < 100) return rooms;
      }
      throw new ServiceError(503, 'DEPENDENCIA_INDISPONIVEL', 'Limite de páginas de salas excedido.');
    },

    async resolveResponsible(userId, authorization) {
      const headers = authHeaderOrThrow(authorization);
      let response;
      try {
        response = await fetchImpl(`${usuariosBase}/usuarios/${encodeURIComponent(userId)}`, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        return { id: userId, nome: 'Discente Responsável', matricula: '---' };
      }
      if (response.status === 200) {
        const user = await response.json().catch(() => null);
        if (user && typeof user.nome === 'string') {
          return {
            id: user.id || userId,
            nome: user.nome,
            matricula: user.matricula || '---',
          };
        }
      }
      return { id: userId, nome: 'Discente Responsável', matricula: '---' };
    },
  };
}
