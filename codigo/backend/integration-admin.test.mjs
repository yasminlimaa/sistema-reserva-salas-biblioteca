import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rootCertificates } from 'node:tls';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import test from 'node:test';
import { integrationAdminConfig } from './integration-admin-config.mjs';

const url = 'postgresql://postgres:senha-ficticia@127.0.0.1:55432/postgres';
const base = { INTEGRATION_ADMIN_DATABASE_URL: url, INTEGRATION_PG_CA_CERT_PATH: 'ca-ficticia' };
const read = () => rootCertificates[0];

test('aceita destino autorizado e CA válida', () => {
  assert.deepEqual(integrationAdminConfig(base, read), { databaseUrl: url, caPath: resolve('ca-ficticia') });
});

test('rejeita destinos e configurações não autorizados sem expor segredo', () => {
  const variants = [
    { ...base, INTEGRATION_ADMIN_DATABASE_URL: url.replace('127.0.0.1', 'example.com') },
    { ...base, INTEGRATION_ADMIN_DATABASE_URL: url.replace('127.0.0.1', '127.1') },
    { ...base, INTEGRATION_ADMIN_DATABASE_URL: url.replace('55432', '5432') },
    { ...base, INTEGRATION_ADMIN_DATABASE_URL: url.replace('/postgres', '/outro') },
    { ...base, INTEGRATION_ADMIN_DATABASE_URL: url.replace('postgres:', 'outro:') },
    { ...base, INTEGRATION_ADMIN_DATABASE_URL: url + '?host=example.com' },
    { ...base, INTEGRATION_ADMIN_DATABASE_URL: url + '#' },
    { ...base, INTEGRATION_ADMIN_DATABASE_URL: '' },
    { ...base, INTEGRATION_PG_CA_CERT_PATH: '' },
    {},
  ];
  for (const env of variants) assert.throws(() => integrationAdminConfig(env, read), error => !error.message.includes('senha-ficticia'));
  assert.throws(() => integrationAdminConfig(base, () => 'certificado inválido'));
  assert.throws(() => integrationAdminConfig(base, () => { throw new Error('conteúdo sensível'); }), error => !error.message.includes('sensível'));
});

test('os quatro comandos recusam configuração inválida antes de carregar scripts, sem vazar credenciais', () => {
  for (const command of ['reservas:migrate', 'reservas:setup', 'notificacoes:migrate', 'notificacoes:setup']) {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('./integration-admin.mjs', import.meta.url)), command], {
      env: { ...process.env, INTEGRATION_ADMIN_DATABASE_URL: url.replace('127.0.0.1', 'example.com'), INTEGRATION_PG_CA_CERT_PATH: 'não-lido', DATABASE_URL: url },
      encoding: 'utf8', timeout: 5000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /recusada/);
    assert.doesNotMatch(result.stdout + result.stderr, /senha-ficticia|example\.com/);
  }
});
