const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Contrato deliberadamente apenas de leitura: um endereço local não comprova o banco por trás da API.
export function validateConfig(env, input) {
  if (env.CARGA_INTEGRACAO !== 'confirmada') throw new Error('CARGA_INTEGRACAO_NAO_CONFIRMADA');
  const base = env.BASE_URL || 'http://host.docker.internal:3010';
  if (!/^http:\/\/(?:127\.0\.0\.1|localhost|host\.docker\.internal):(3001|3010)$/.test(base)) throw new Error('BASE_URL_NAO_LOCAL');
  const rate = Number(env.RATE || 5);
  const duration = Number(env.DURATION_SECONDS || 60);
  const maxVUs = Number(env.MAX_VUS || 300);
  if (![5, 10, 20, 30].includes(rate)) throw new Error('RATE_INVALIDA');
  if (!Number.isInteger(duration) || duration < 10 || duration > 3600) throw new Error('DURACAO_INVALIDA');
  if (!Number.isInteger(maxVUs) || maxVUs < 10 || maxVUs > 1000) throw new Error('MAX_VUS_INVALIDO');
  if (!input || typeof input.token !== 'string' || !input.token.trim() || !Array.isArray(input.casos) || !input.casos.length) throw new Error('FIXTURE_INVALIDA');
  for (const c of input.casos) {
    const start = Date.parse(c.inicio), end = Date.parse(c.fim);
    if (!uuid.test(c.sala_id || '') || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new Error('CASO_INVALIDO');
  }
  return { base, rate, duration, maxVUs };
}

export function validateSupervisorConfig(env) {
  if (!/^http:\/\/127\.0\.0\.1:(?:[1-9]\d{0,4})$/.test(env.GATE_URL || '')) throw new Error('GATE_INVALIDO');
  const port = Number(env.GATE_URL.slice(env.GATE_URL.lastIndexOf(':') + 1));
  if (port < 1024 || port > 65535 || !/^[0-9a-f]{64}$/.test(env.GATE_CAPABILITY || '')) throw new Error('CAPACIDADE_INVALIDA');
  let cases;
  try { cases = JSON.parse(env.GATE_CASES); } catch { throw new Error('FIXTURES_INVALIDAS'); }
  if (!Array.isArray(cases) || cases.length !== 3) throw new Error('FIXTURES_INVALIDAS');
  for (const c of cases) {
    const start = Date.parse(c.inicio), end = Date.parse(c.fim);
    if (!uuid.test(c.sala_id || '') || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new Error('FIXTURE_INVALIDA');
  }
  return { base: env.GATE_URL, cases };
}
