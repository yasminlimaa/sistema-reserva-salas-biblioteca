import { assertDeployEnvironment, assertSecret, verifyInternalToken } from '../internal-auth.mjs';
import { createReservasClient } from './reservas-client.js';
import { createUsuariosClient } from './usuarios-client.js';

export function createDeployAdapter(env = process.env, { fetchImpl, now = () => Date.now() } = {}) {
  assertDeployEnvironment(env, ['USUARIOS_API_URL', 'RESERVAS_API_URL', 'PORTA_SALAS_TOKEN']);
  const portaSalasToken = assertSecret(env.PORTA_SALAS_TOKEN, 'PORTA_SALAS_TOKEN');

  const usuariosClient = createUsuariosClient(env.USUARIOS_API_URL, { fetchImpl });
  const reservasClient = createReservasClient(env.RESERVAS_API_URL, { fetchImpl, serviceToken: null });

  return {
    authenticate: usuariosClient.authenticate,
    checkAvailability: reservasClient.checkAvailability,
    verifyPortaToken(header, scope) {
      return verifyInternalToken(header, {
        secret: portaSalasToken,
        issuer: 'acesso-porta',
        audience: 'salas',
        scope,
        nowMs: now(),
      });
    },
  };
}
