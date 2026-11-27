import http from 'k6/http';
import { Counter } from 'k6/metrics';
import execution from 'k6/execution';
import { validateSupervisorConfig } from './capacidade-aberta-config.mjs';

// A capacidade só é entregue pelo supervisor ao processo k6 filho; o gate valida cada GET.
const cfg = validateSupervisorConfig(__ENV);
const rate = Number(__ENV.K6_RATE ?? '5');
if (![5, 10, 20, 30].includes(rate)) throw new Error('PATAMAR_K6_INVALIDO');
const durationSeconds = Number(__ENV.K6_DURATION_SECONDS ?? '60');
if (durationSeconds !== 60 && !(durationSeconds === 300 && rate === 30)) throw new Error('DURACAO_K6_INVALIDA');
const started = new Counter('iteracoes_iniciadas');
const completed = new Counter('respostas_http_recebidas');
const unexpected = new Counter('respostas_inesperadas');
export const options = {
  scenarios: { disponibilidade: { executor: 'constant-arrival-rate', rate, timeUnit: '1s',
    duration: `${durationSeconds}s`, preAllocatedVUs: 30, maxVUs: 150,
    gracefulStop: '90s' } },
  thresholds: { dropped_iterations: ['count==0'], respostas_inesperadas: ['count==0'] },
  summaryTrendStats: ['avg', 'med', 'p(95)', 'p(99)', 'max'],
};

export default function () {
  const c = cfg.cases[execution.scenario.iterationInTest % cfg.cases.length];
  const q = `sala_id=${encodeURIComponent(c.sala_id)}&inicio=${encodeURIComponent(c.inicio)}&fim=${encodeURIComponent(c.fim)}`;
  started.add(1);
  const response = http.get(`${cfg.base}/disponibilidade?${q}`, {
    headers: { 'x-carga-capability': __ENV.GATE_CAPABILITY }, tags: { operacao: 'disponibilidade', name: 'GET /disponibilidade' }, timeout: '80s', redirects: 0,
  });
  completed.add(response.status !== 0 ? 1 : 0);
  let valid = false;
  try { valid = response.status === 200 && typeof response.json('disponivel') === 'boolean'; } catch { /* resposta inválida */ }
  unexpected.add(valid ? 0 : 1);
}
