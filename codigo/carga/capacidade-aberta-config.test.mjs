import test from 'node:test';
import assert from 'node:assert/strict';
import { validateConfig, validateSupervisorConfig } from './capacidade-aberta-config.mjs';

const fixture = { token: 'token-ficticio', casos: [{ sala_id: '20000000-0000-4000-8000-000000000001', inicio: '2088-01-01T00:00:00Z', fim: '2088-01-01T01:00:00Z' }] };
test('aceita os quatro patamares locais e fixtures de consulta', () => {
  for (const rate of [5, 10, 20, 30]) assert.equal(validateConfig({ CARGA_INTEGRACAO: 'confirmada', RATE: String(rate) }, fixture).rate, rate);
});
test('recusa destino externo, configuração ausente e casos inválidos', () => {
  assert.throws(() => validateConfig({}, fixture), /CARGA_INTEGRACAO/);
  assert.throws(() => validateConfig({ CARGA_INTEGRACAO: 'confirmada', BASE_URL: 'http://example.com:3010' }, fixture), /BASE_URL/);
  assert.throws(() => validateConfig({ CARGA_INTEGRACAO: 'confirmada', RATE: '28' }, fixture), /RATE/);
  assert.throws(() => validateConfig({ CARGA_INTEGRACAO: 'confirmada' }, { token: 'x', casos: [{ ...fixture.casos[0], fim: fixture.casos[0].inicio }] }), /CASO/);
});

test('configuração k6 exige gate loopback, capacidade e três fixtures', () => {
  const env = { GATE_URL: 'http://127.0.0.1:54308', GATE_CAPABILITY: 'a'.repeat(64), GATE_CASES: JSON.stringify([fixture.casos[0], fixture.casos[0], fixture.casos[0]]) };
  assert.equal(validateSupervisorConfig(env).cases.length, 3);
  assert.throws(() => validateSupervisorConfig({ ...env, GATE_URL: 'http://example.com:54308' }));
  assert.throws(() => validateSupervisorConfig({ ...env, GATE_CAPABILITY: '' }));
  assert.throws(() => validateSupervisorConfig({ ...env, GATE_CASES: '[]' }));
});
