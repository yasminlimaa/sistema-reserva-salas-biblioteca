import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { runWorkersLoad, persistLoadReport, sanitizeReport, compactLoadSummary } from './workers-load.mjs';

const SCENARIOS = [1, 2, 4];

function parseArgs(argv = process.argv.slice(2)) {
  let timeoutMs = 120000;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    const value = arg.startsWith('--timeout-ms=') ? arg.slice(13) : arg === '--timeout-ms' ? argv[++index] : null;
    if (value === null) throw new Error(`ARGUMENTO_DESCONHECIDO_${arg}`);
    timeoutMs = Number(value);
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 30000 || timeoutMs > 600000) throw new Error('TIMEOUT_INVALIDO');
  return { timeoutMs };
}

function comparison(reports) {
  return reports.map(report => ({
    consumidores: report.perfil_execucao.consumidores_simultaneos,
    estado: report.estado,
    diagnostico_falha: report.diagnostico_falha ?? null,
    criados: report.contagens.criados,
    publicados: report.contagens.publicados,
    consumidos: report.contagens.consumidos_e_persistidos,
    throughput_ponta_a_ponta: report.throughput_eventos_por_segundo.ponta_a_ponta_lote,
    throughput_consumo: report.throughput_eventos_por_segundo.consumo_janela_ativa,
    latencia_ponta_a_ponta_ms: {
      media: report.latencias_ms.ponta_a_ponta.media_ms,
      p50: report.latencias_ms.ponta_a_ponta.p50_ms,
      p95: report.latencias_ms.ponta_a_ponta.p95_ms,
      p99: report.latencias_ms.ponta_a_ponta.p99_ms,
    },
    distribuicao_por_consumidor: report.distribuicao_por_consumidor,
    falhas: report.falhas,
    filas_finais: report.filas.at(-1),
    encerramento_workers: report.encerramento_workers,
    limpeza: report.limpeza,
  }));
}

export async function runHorizontalScale({ env = process.env, timeoutMs = 120000, write = () => {}, runLoad = runWorkersLoad, persistReport = persistLoadReport } = {}) {
  const reports = [];
  const paths = [];
  for (const consumers of SCENARIOS) {
    const { report, error } = await runLoad({ events: 200, consumers, timeoutMs, pollMs: 50, dedup: true }, { env, write });
    report.cenario_escalabilidade = { nome: `Cenario ${consumers} consumidor(es)`, consumidores: consumers, eventos: 200 };
    const path = await persistReport(report, { env });
    reports.push(report);
    paths.push(path);
    if (error) return { reports, paths, error };
  }
  return { reports, paths, error: null };
}

async function persistComparison(reports, paths, env) {
  const directory = fileURLToPath(new URL('../../../../documentos/evidencias-middleware/', import.meta.url));
  const filename = `workers-horizontal-scale-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID()}.json`;
  const path = join(directory, filename);
  const payload = {
    tipo: 'comparacao_escalabilidade_horizontal',
    estado: reports.length === SCENARIOS.length && reports.every(report => report.estado === 'aprovado') ? 'aprovado' : 'reprovado',
    metodologia: 'Três cenários sequenciais, 200 eventos sintéticos cada, um publicador de Reservas e consumidores independentes de Notificações concorrendo pela mesma fila isolada. Não concluir ganho se o throughput ponta a ponta não aumentar; considerar polling da outbox e publicador sequencial.',
    relatorios_cenarios: paths,
    cenarios: comparison(reports),
  };
  await mkdir(directory, { recursive: true });
  await writeFile(path, `${JSON.stringify(sanitizeReport(payload, env), null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
  return { payload, path };
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  const { timeoutMs } = parseArgs();
  const { reports, paths, error } = await runHorizontalScale({ timeoutMs });
  const { payload, path } = await persistComparison(reports, paths, process.env);
  console.log(JSON.stringify({ estado: payload.estado, cenarios: payload.cenarios.map(item => ({ ...item, falhas: item.falhas })), relatorio: path, ultimo_resumo: reports.length ? compactLoadSummary(reports.at(-1), paths.at(-1)) : null }));
  if (error) process.exitCode = 1;
}
