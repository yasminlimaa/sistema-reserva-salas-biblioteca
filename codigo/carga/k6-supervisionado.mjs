import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

export async function prepareK6Run({ gate, port, fixture, assertLive, hostEnv = process.env, fetchImpl = fetch, spawnImpl = spawn }) {
  assertLive();
  const base = `http://127.0.0.1:${port}`;
  const cases = fixture.rooms.map(room => ({ sala_id: room.id, inicio: fixture.inicio, fim: fixture.fim }));
  const rate = Number(hostEnv.K6_RATE ?? '5');
  if (![5, 10, 20, 30].includes(rate)) throw new Error('PATAMAR_K6_INVALIDO');
  if (cases.length !== 3) throw new Error('QUANTIDADE_FIXTURES_INVALIDA');
  const durationSeconds = Number(hostEnv.K6_DURATION_SECONDS ?? '60');
  if (durationSeconds !== 60 && !(durationSeconds === 300 && rate === 30)) throw new Error('DURACAO_K6_INVALIDA');
  const durationTag = durationSeconds === 60 ? '' : `${durationSeconds}s-`;
  gate.arm({ durationMs: durationSeconds === 60 ? 180000 : 450000, maxRequests: rate * durationSeconds + 8 });
  for (const c of cases) {
    assertLive();
    const query = new URLSearchParams(c);
    const response = await fetchImpl(`${base}/disponibilidade?${query}`, { headers: { 'x-carga-capability': gate.capability }, redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error('PREVERIFICACAO_GATE_FALHOU');
    const data = await response.json();
    if (data.sala_id !== c.sala_id || data.disponivel !== true) throw new Error('PREVERIFICACAO_FIXTURE_FALHOU');
  }
  assertLive();
  const evidenceDir = fileURLToPath(new URL('../../documentos/evidencias-middleware/', import.meta.url));
  const summary = join(evidenceDir, `http-capacidade-${rate}-${durationTag}${fixture.runId}-resumo.json`);
  const metrics = join(evidenceDir, `http-capacidade-${rate}-${durationTag}${fixture.runId}-metricas.jsonl`);
  const safeEnv = {};
  for (const key of ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP']) if (hostEnv[key]) safeEnv[key] = hostEnv[key];
  Object.assign(safeEnv, { K6_RATE: String(rate), K6_DURATION_SECONDS: String(durationSeconds), GATE_URL: base, GATE_CAPABILITY: gate.capability, GATE_CASES: JSON.stringify(cases), K6_NO_USAGE_REPORT: 'true', K6_NO_COLOR: 'true' });
  const script = fileURLToPath(new URL('./capacidade-aberta.js', import.meta.url));
  const child = spawnImpl(hostEnv.K6_BIN || 'k6', ['run', '--quiet', '--summary-export', summary, '--out', `json=${metrics}`, script],
    { env: safeEnv, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, shell: false });
  child.stderr?.resume();
  const completion = new Promise(resolve => {
    child.once('error', () => resolve({ ok: false, motivo: 'K6_NAO_DISPONIVEL' }));
    child.once('exit', (code, signal) => resolve({ ok: code === 0 && signal === null, codigo: code, sinal: signal,
      // Sem stdout/stderr livre: evita persistir valores de ambiente ou cabeÃ§alhos em evidÃªncias.
      motivo: code === 0 && signal === null ? null : 'K6_FALHOU_CONSULTE_RESUMO' }));
  });
  return { child, completion, summary, metrics, rate, durationSeconds };
}
