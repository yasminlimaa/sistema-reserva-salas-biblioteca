import { timingSafeEqual } from 'node:crypto';
import { ServiceError } from './domain.js';

export const students = ['a', 'b', 'c', 'd', 'e', 'f'].map((letter, i) => ({
  id: `10000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
  nome: `Discente fictício ${letter.toUpperCase()}`,
  perfil: 'discente',
  ativo: true,
}));

export const employee = {
  id: '10000000-0000-4000-8000-000000000099',
  nome: 'Funcionário fictício',
  perfil: 'funcionario',
  ativo: true,
};

const tokenDefinitions = [
  ['DEMO_TOKEN_DISCENTE_A', students[0]],
  ['DEMO_TOKEN_DISCENTE_D', students[3]],
  ['DEMO_TOKEN_FUNCIONARIO', employee],
];

export function createDemoAdapter(env = process.env, { fetchImpl = fetch, timeoutMs = 5_000 } = {}) {
  if (env.DEMO_MODE !== 'true' || env.NODE_ENV === 'production') {
    throw new Error('Esta versão exige DEMO_MODE=true e recusa NODE_ENV=production.');
  }
  const identities = tokenDefinitions.map(([name, user]) => {
    const token = env[name];
    if (!token || token.length < 32) {
      throw new Error(`Configure ${name} com um token local de ao menos 32 caracteres.`);
    }
    return [Buffer.from(token), user];
  });
  if (new Set(identities.map(([token]) => token.toString())).size !== identities.length) {
    throw new Error('Os tokens da demo devem ser distintos.');
  }

  const usuariosBase = env.USUARIOS_API_URL?.replace(/\/+$/, '');

  return {
    async authenticate(header) {
      const match = /^Bearer (\S+)$/.exec(header || '');
      if (match) {
        const supplied = Buffer.from(match[1]);
        for (const [token, user] of identities) {
          if (token.length === supplied.length && timingSafeEqual(token, supplied)) return user;
        }
      }
      if (usuariosBase && match) {
        let response;
        try {
          response = await fetchImpl(`${usuariosBase}/auth/me`, {
            method: 'GET', headers: { authorization: header },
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
        if (!user || typeof user.id !== 'string' || !user.id.trim() || user.usuario_id !== user.id
          || !['discente', 'funcionario'].includes(user.perfil) || user.ativo !== true) {
          throw new ServiceError(503, 'DEPENDENCIA_INDISPONIVEL', 'Serviço de Usuários retornou uma identidade inválida.');
        }
        return { id: user.id, usuario_id: user.id, perfil: user.perfil, ativo: true,
          nome: typeof user.nome === 'string' ? user.nome : '' };
      }
      throw new ServiceError(401, 'NAO_AUTENTICADO', 'Token de demonstração ausente ou inválido.');
    },
  };
}

