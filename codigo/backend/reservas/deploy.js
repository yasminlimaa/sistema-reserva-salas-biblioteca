import { assertDeployEnvironment, assertSecret, verifyInternalToken } from '../internal-auth.mjs';
import { createChavesClient } from './chaves-client.js';
import { createSalasClient } from './salas-client.js';
import { createUsuariosClient } from './usuarios-client.js';

export function createDeployAdapter(env = process.env, { fetchImpl, now = () => Date.now() } = {}) {
  assertDeployEnvironment(env, [
    'USUARIOS_API_URL',
    'SALAS_API_URL',
    'CHAVES_API_URL',
    'CHAVES_SERVICE_TOKEN',
    'PORTA_RESERVAS_TOKEN',
  ]);
  assertSecret(env.CHAVES_SERVICE_TOKEN, 'CHAVES_SERVICE_TOKEN');
  const portaReservasToken = assertSecret(env.PORTA_RESERVAS_TOKEN, 'PORTA_RESERVAS_TOKEN');

  const usuariosClient = createUsuariosClient(env.USUARIOS_API_URL, { fetchImpl, serviceToken: null });
  const salasClient = createSalasClient(env.SALAS_API_URL, { fetchImpl, serviceToken: null });
  const chavesClient = createChavesClient(env, { fetchImpl });

  return {
    authenticate: usuariosClient.authenticate,
    validateStudents: usuariosClient.validateStudents,
    validateRoom: salasClient.validateRoom,
    blockCancellation: chavesClient.blockCancellation,
    verifyPortaToken(header, scope) {
      return verifyInternalToken(header, {
        secret: portaReservasToken,
        issuer: 'acesso-porta',
        audience: 'reservas',
        scope,
        nowMs: now(),
      });
    },
  };
}
