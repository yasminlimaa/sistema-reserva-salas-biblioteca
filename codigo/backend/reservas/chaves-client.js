import { ServiceError } from './domain.js';

export function createChavesClient(env, { fetchImpl = fetch } = {}) {
  return {
    async blockCancellation(id) {
      if (!env.CHAVES_API_URL || !env.CHAVES_SERVICE_TOKEN || env.CHAVES_SERVICE_TOKEN.length < 32) {
        throw new ServiceError(503, 'COORDENACAO_INDISPONIVEL', 'Configure a coordenação com Chaves antes de cancelar.');
      }
      let response;
      try {
        response = await fetchImpl(`${env.CHAVES_API_URL.replace(/\/+$/, '')}/interno/reservas/${encodeURIComponent(id)}/bloqueio-cancelamento`, {
          method: 'POST', headers: { authorization: `Bearer ${env.CHAVES_SERVICE_TOKEN}` }, signal: AbortSignal.timeout(5000),
        });
      } catch {
        throw new ServiceError(503, 'CHAVES_INDISPONIVEL', 'Não foi possível verificar a chave. Tente cancelar novamente.');
      }
      if (response.status === 409) throw new ServiceError(409, 'CHAVE_NAO_DEVOLVIDA', 'Devolva a chave antes de cancelar a reserva.');
      const result = await response.json().catch(() => null);
      if (response.status !== 200 || result?.reserva_id !== id || result?.retirada_bloqueada !== true) {
        throw new ServiceError(503, 'CHAVES_INDISPONIVEL', 'Cancelamento não confirmado por Chaves. Tente novamente.');
      }
    },
  };
}
