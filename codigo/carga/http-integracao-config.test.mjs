import test from 'node:test';
import assert from 'node:assert/strict';
import { serviceConfig, childEnvironment, verifyConnection } from './http-integracao-config.mjs';

const env = { INTEGRATION_RESERVAS_DATABASE_URL: 'postgresql://reservas_app:fake@127.0.0.1:55432/postgres', INTEGRATION_PG_CA_CERT_PATH: 'ca', PGHOST: 'remote', NODE_OPTIONS: '--require remote', DATABASE_URL: 'remote' };
test('fixa portas, URLs e ambiente mínimo sem herdar opções do driver ou dotenv', () => {
  const cfg = serviceConfig('reservas', env);
  const child = childEnvironment(cfg, { a: 'a', d: 'd', employee: 'e' }, env);
  assert.equal(child.PORT, '3001');
  assert.equal(child.DATABASE_URL, env.INTEGRATION_RESERVAS_DATABASE_URL);
  assert.equal(child.SALAS_API_URL, 'http://127.0.0.1:3002');
  assert.equal(child.USUARIOS_API_URL, 'http://127.0.0.1:3003');
  assert.equal(child.PGHOST, undefined);
  assert.equal(child.NODE_OPTIONS, undefined);
});
test('recusa banco remoto, role incorreta e serviço desconhecido', () => {
  assert.throws(() => serviceConfig('reservas', { ...env, INTEGRATION_RESERVAS_DATABASE_URL: env.INTEGRATION_RESERVAS_DATABASE_URL.replace('127.0.0.1', 'remote') }));
  assert.throws(() => serviceConfig('reservas', { ...env, INTEGRATION_RESERVAS_DATABASE_URL: env.INTEGRATION_RESERVAS_DATABASE_URL.replace('reservas_app', 'postgres') }));
  assert.throws(() => serviceConfig('outro', env));
});
test('exige socket, role, banco e TLS efetivos', () => {
  const socket = { remoteAddress: '127.0.0.1', remotePort: 55432 };
  const identity = { usuario: 'reservas_app', banco: 'postgres', ssl: true };
  assert.doesNotThrow(() => verifyConnection(socket, identity, ['reservas_app']));
  assert.throws(() => verifyConnection({ ...socket, remoteAddress: '10.0.0.1' }, identity, ['reservas_app']));
  assert.throws(() => verifyConnection(socket, { ...identity, ssl: false }, ['reservas_app']));
  assert.throws(() => verifyConnection(socket, { ...identity, usuario: 'postgres' }, ['reservas_app']));
});
