import test from 'node:test';
import assert from 'node:assert/strict';
import { runHorizontalScale } from '../integration/workers-horizontal-scale.mjs';
import { runWorkersLoad, compactLoadSummary } from '../integration/workers-load.mjs';

test('monta e persiste os cenários em ordem com a quantidade correta', async () => {
  const saved = [];
  const result = await runHorizontalScale({
    runLoad: async options => ({ report: { estado: 'aprovado', quantidade: options.events }, error: null }),
    persistReport: async report => { saved.push(structuredClone(report)); return `relatorio-${saved.length}`; },
  });
  assert.deepEqual(saved.map(item => item.cenario_escalabilidade.consumidores), [1, 2, 4]);
  assert.deepEqual(saved.map(item => item.cenario_escalabilidade.eventos), [200, 200, 200]);
  assert.equal(result.error, null);
  assert.equal(result.paths.length, 3);
});

test('persiste o cenário reprovado e interrompe a sequência', async () => {
  let calls = 0;
  const failure = new Error('falha simulada');
  const result = await runHorizontalScale({
    runLoad: async () => { calls++; return { report: { estado: 'reprovado' }, error: failure }; },
    persistReport: async () => 'relatorio-falha',
  });
  assert.equal(calls, 1);
  assert.equal(result.error, failure);
  assert.deepEqual(result.paths, ['relatorio-falha']);
});

test('falha em pré-verificação antes dos workers preserva etapa e diagnóstico sanitizado', async () => {
  let workers = 0;
  const pool = { query: async () => { throw new Error('conexão recusada senha=segredo'); }, end: async () => {} };
  const { report, error } = await runWorkersLoad(
    { events: 200, consumers: 1, timeoutMs: 30000, pollMs: 50, dedup: true },
    { env: { TEST_PASSWORD: 'segredo' }, config: () => ({ reservas: 'r', notificacoes: 'n', admin: 'a', ca: 'ca' }),
      createPool: () => pool, startWorker: () => { workers++; }, write: () => {} },
  );
  assert.ok(error);
  assert.equal(workers, 0);
  assert.equal(report.limpeza.motivo, 'nenhuma_tentativa_de_criacao');
  assert.equal(report.diagnostico_falha.etapa, 'Pré-verificação PostgreSQL reservas');
  assert.doesNotMatch(JSON.stringify(report.diagnostico_falha), /segredo/);
  assert.deepEqual(compactLoadSummary(report).diagnostico_falha, report.diagnostico_falha);
});
