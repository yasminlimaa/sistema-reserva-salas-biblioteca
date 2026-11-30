import { assertDeployEnvironment } from '../internal-auth.mjs';
import { ServiceError } from './domain.js';

export function createDeployAdapter(env = process.env, { fetchImpl = fetch, timeoutMs = 5_000 } = {}) {
  assertDeployEnvironment(env, ['USUARIOS_API_URL']);
  const usuariosBase = env.USUARIOS_API_URL.replace(/\/+$/, '');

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
  };
}
