import test from 'node:test';
import assert from 'node:assert/strict';
import { criarPool } from '../db.js';

test('conexão requer role dedicada, CA e não aceita parâmetros SSL na URI', async () => {
  assert.throws(() => criarPool({ DATABASE_URL: 'postgresql://reservas_app:senha@postgres/postgres', PG_CA_CERT_PATH: 'inexistente' }), /role acesso_porta_login/);
  assert.throws(() => criarPool({ DATABASE_URL: 'postgresql://acesso_porta_login:senha@postgres/postgres?sslmode=disable', PG_CA_CERT_PATH: 'inexistente' }), /SSL/);
  assert.throws(() => criarPool({ DATABASE_URL: 'postgresql://acesso_porta_login:senha@postgres/postgres' }), /PG_CA_CERT_PATH/);
});
