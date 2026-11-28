import test from 'node:test';
import assert from 'node:assert/strict';
import { configuration, inspectDatabases, validateLocalDatabase } from './preverificar-http.mjs';

const url = role => `postgresql://${role}:fake@127.0.0.1:55432/postgres`;
const env = { INTEGRATION_RESERVAS_DATABASE_URL: url('reservas_app'), INTEGRATION_SALAS_DATABASE_URL: url('salas_app'), INTEGRATION_USUARIOS_DATABASE_URL: url('usuarios_app'), INTEGRATION_ADMIN_DATABASE_URL: url('postgres'), INTEGRATION_PG_CA_CERT_PATH: 'fake-ca' };

test('recusa URL remota, opções de conexão e roles incorretas', () => {
  assert.throws(() => validateLocalDatabase(url('reservas_app').replace('127.0.0.1', 'localhost'), ['reservas_app']));
  assert.throws(() => validateLocalDatabase(url('reservas_app') + '?host=example.com', ['reservas_app']));
  assert.throws(() => configuration({ ...env, INTEGRATION_SALAS_DATABASE_URL: url('postgres') }, () => 'ca'));
  assert.throws(() => configuration({ ...env, INTEGRATION_PG_CA_CERT_PATH: '' }, () => 'ca'));
});

test('verifica sockets, identidade, TLS e esquemas sem modificar dados', async () => {
  const sql = [];
  const cfg = configuration(env, () => 'ca');
  const result = await inspectDatabases(cfg, ({ DATABASE_URL }) => {
    const role = new URL(DATABASE_URL).username;
    return { connect: async () => ({ connection: { stream: { remoteAddress: '127.0.0.1', remotePort: 55432 } },
      query: async query => { sql.push(query); if (query.includes('pg_stat_ssl')) return { rows: [{ usuario: role, banco: 'postgres', ssl: true, version: 'TLSv1.3' }] }; if (query.includes('to_regclass')) return { rows: [{ reservas: true, salas: true, usuarios: true }] }; return { rows: [{ salas_ativas: 2, discentes_ativos: 3 }] }; }, release() {} }), end: async () => {} };
  });
  assert.equal(result.contagens.salas_ativas, 2);
  assert.ok(sql.every(query => query.startsWith('SELECT')));
});

test('interrompe se o socket efetivo não for o destino local validado', async () => {
  await assert.rejects(inspectDatabases(configuration(env, () => 'ca'), () => ({ connect: async () => ({ connection: { stream: { remoteAddress: '10.0.0.1', remotePort: 55432 } }, release() {} }), end: async () => {} })), /CONEXAO_EFETIVA/);
});
