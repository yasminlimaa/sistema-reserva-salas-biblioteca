import { assertDeployEnvironment, assertSecret } from '../internal-auth.mjs';

export function createDeployConfig(env = process.env) {
  assertDeployEnvironment(env, [
    'USUARIOS_API_URL',
    'SALAS_API_URL',
    'RESERVAS_API_URL',
    'QR_SIGNING_SECRET',
    'PORTA_RESERVAS_TOKEN',
    'PORTA_SALAS_TOKEN',
    'PORTA_TERMINAL_TOKEN',
  ]);

  const signingSecret = assertSecret(env.QR_SIGNING_SECRET, 'QR_SIGNING_SECRET');
  const portaReservasToken = assertSecret(env.PORTA_RESERVAS_TOKEN, 'PORTA_RESERVAS_TOKEN');
  const portaSalasToken = assertSecret(env.PORTA_SALAS_TOKEN, 'PORTA_SALAS_TOKEN');
  const portaTerminalToken = assertSecret(env.PORTA_TERMINAL_TOKEN, 'PORTA_TERMINAL_TOKEN');

  if (new Set([signingSecret, portaReservasToken, portaSalasToken, portaTerminalToken]).size !== 4) {
    throw new Error('Os segredos do serviço de Acesso à Porta devem ser distintos.');
  }

  return {
    deployMode: true,
    usuariosApiUrl: env.USUARIOS_API_URL,
    salasApiUrl: env.SALAS_API_URL,
    reservasApiUrl: env.RESERVAS_API_URL,
    signingSecret,
    portaReservasToken,
    portaSalasToken,
    portaTerminalToken,
  };
}
