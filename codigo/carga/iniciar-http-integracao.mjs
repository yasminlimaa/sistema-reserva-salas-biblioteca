import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { serviceConfig, childEnvironment } from './http-integracao-config.mjs';
import { makeFixture, saveManifest, withAdmin, createFixture, cleanupFixture } from './fixtures-http-integracao.mjs';
import { createSupervisorGate } from './http-integracao-gate.mjs';
import { prepareK6Run } from './k6-supervisionado.mjs';

const order = ['usuarios', 'salas', 'reservas'];
const configs = order.map(name => serviceConfig(name, process.env));
const token = () => randomBytes(32).toString('hex');
const tokens = { a: token(), d: token(), employee: token() };
const children = [];
let stopping = false;
let fixture = null;
let gate = null;
let runningK6 = null;
function assertLive() {
  if (stopping || children.length !== 3 || children.some(child => !child.connected || child.exitCode !== null || child.signalCode !== null)) throw new Error('SUPERVISOR_OU_API_NAO_ATIVOS');
}
async function stop() {
  if (stopping) return;
  stopping = true;
  if (runningK6 && runningK6.exitCode === null && runningK6.signalCode === null) runningK6.kill();
  if (gate) { try { await gate.revoke(); } catch { process.exitCode = 1; } gate = null; }
  if (fixture) {
    try { await withAdmin(process.env, client => cleanupFixture(client, fixture, () => { if (!stopping) throw new Error('LIMPEZA_FORA_DO_ENCERRAMENTO'); })); console.log('Fixtures desta execução removidas.'); }
    catch { process.exitCode = 1; console.error('Limpeza não confirmada; preserve o manifesto local para revisão.'); }
  }
  for (const child of children) if (child.connected) child.send({ type: 'shutdown' });
  const timer = setTimeout(() => { for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill(); }, 12000);
  timer.unref();
}
process.on('SIGINT', () => { void stop(); });
process.on('SIGTERM', () => { void stop(); });
try {
  for (const cfg of configs) {
    const child = fork(fileURLToPath(new URL('./http-integracao-servico.mjs', import.meta.url)), [], {
      env: childEnvironment(cfg, tokens, process.env), execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    children.push(child);
    child.on('exit', (code, signal) => { if (!stopping) { console.error(`Serviço ${cfg.name} encerrou inesperadamente.`); process.exitCode = 1; void stop(); } });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error('TEMPO_LIMITE_INICIALIZACAO')), 20000);
      function finish(error) { clearTimeout(timer); child.off('message', onMessage); child.off('exit', onExit); child.off('error', onError); error ? reject(error) : resolve(); }
      function onMessage(message) { if (message?.type === 'pronto' && message.servico === cfg.name) { console.log(JSON.stringify(message)); finish(); } else if (message?.type === 'falha') finish(new Error('SERVICO_NAO_VALIDADO')); }
      function onExit() { finish(new Error('SERVICO_ENCERROU')); }
      function onError() { finish(new Error('FALHA_AO_INICIAR')); }
      child.on('message', onMessage); child.once('exit', onExit); child.once('error', onError);
    });
  }
  if (process.argv.includes('--verificar-get') || process.argv.includes('--executar-k6')) {
    assertLive();
    fixture = makeFixture();
    const manifest = await saveManifest(fixture);
    console.log(JSON.stringify({ tipo: 'fixture_manifesto', execucao_id: fixture.runId, manifesto: manifest }));
    await withAdmin(process.env, client => createFixture(client, fixture, assertLive));
    assertLive();
    const room = fixture.rooms[0].id;
    const headers = { authorization: `Bearer ${fixture.token}` };
    const query = new URLSearchParams({ sala_id: room, inicio: fixture.inicio, fim: fixture.fim });
    for (const [name, url] of [['usuarios', 'http://127.0.0.1:3003/auth/me'], ['salas', `http://127.0.0.1:3002/salas/${room}`], ['disponibilidade', `http://127.0.0.1:3001/disponibilidade?${query}`]]) {
      const response = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error(`GET_${name}_FALHOU`);
      const body = await response.json();
      if (name === 'usuarios' && (body.perfil !== 'discente' || body.id !== fixture.userId)) throw new Error('IDENTIDADE_INVALIDA');
      if (name === 'salas' && (body.sala_id !== room || body.ativa !== true)) throw new Error('SALA_INVALIDA');
      if (name === 'disponibilidade' && (body.sala_id !== room || body.disponivel !== true)) throw new Error('RESPOSTA_INVALIDA');
      console.log(JSON.stringify({ verificacao: name, status: response.status, ...(name === 'disponibilidade' ? { disponivel: body.disponivel } : {}) }));
    }
    console.log('GET validado com sessão sintética persistente; nenhuma carga foi executada.');
    if (process.argv.includes('--preparar-k6') || process.argv.includes('--executar-k6')) {
      gate = createSupervisorGate({ fixture, assertLive });
      const port = await gate.listen();
      console.log(JSON.stringify({ tipo: 'gate_preparado', porta_loopback: port, carga_autorizada: false }));
      if (process.argv.includes('--executar-k6')) {
        const run = await prepareK6Run({ gate, port, fixture, assertLive });
        runningK6 = run.child;
        console.log(JSON.stringify({ tipo: 'carga_iniciada', taxa_nominal_por_segundo: run.rate, duracao_segundos: run.durationSeconds, resumo: run.summary, metricas: run.metrics }));
        const outcome = await run.completion;
        runningK6 = null;
        console.log(JSON.stringify({ tipo: 'carga_finalizada', ...outcome, resumo: run.summary, metricas: run.metrics }));
        if (!outcome.ok) process.exitCode = 1;
        await stop();
      }
    }
  }
  if (!stopping) console.log('APIs iniciadas em processos supervisionados. Ctrl+C encerra os processos.');
} catch {
  console.error('Inicialização isolada recusada; confira roles locais, CA, schemas e portas livres.');
  process.exitCode = 1;
  await stop();
}
