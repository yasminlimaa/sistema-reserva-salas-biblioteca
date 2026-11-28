import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const script = fileURLToPath(new URL('../testar-conexao.js', import.meta.url));
const secret = 'senha-ficticia-que-nao-pode-aparecer';

test('configuração local preserva .env.app existente sem tentar redefinir credencial', () => {
  const dir = mkdtempSync(join(tmpdir(), 'usuarios-config-'));
  try {
    writeFileSync(join(dir, '.env.app'), 'arquivo existente', { mode: 0o600 });
    const setup = fileURLToPath(new URL('../configurar-acesso.js', import.meta.url));
    const result = spawnSync(process.execPath, [setup, '--local'], {
      cwd: dir, encoding: 'utf8', timeout: 5000,
      env: { ...process.env, DATABASE_URL: `postgresql://postgres:${secret}@localhost/postgres`, PG_CA_CERT_PATH: '' },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /já existe; foi preservado/);
    assert.equal(readFileSync(join(dir, '.env.app'), 'utf8'), 'arquivo existente');
    assert.doesNotMatch(result.stdout + result.stderr, new RegExp(secret));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

for (const [name, connectionString, expected] of [
  ['configuração ausente', '', /Defina DATABASE_URL/],
  ['URI inválida com segredo', `valor-invalido-${secret}`, /DATABASE_URL inválida/],
  ['tentativa de desativar TLS pela URI', `postgresql://usuario:${secret}@localhost/banco?sslmode=disable`, /Remova os parâmetros ssl/],
]) {
  test(`${name}: falha sem expor a configuração`, () => {
    const result = spawnSync(process.execPath, [script], {
      env: { ...process.env, DATABASE_URL: connectionString, PG_CA_CERT_PATH: '' },
      encoding: 'utf8',
      timeout: 5000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, expected);
    assert.doesNotMatch(result.stdout + result.stderr, new RegExp(secret));
  });
}

