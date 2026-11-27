import { fork } from 'node:child_process';

// O chamador valida e fornece ambiente explícito; não carregar arquivos .env aqui.
// 12s acomodam os 10s de drenagem e até 1s de fechamento AMQP existentes.
export function startWorker(script, { env, cwd, timeoutMs = 12000 }) {
  const child = fork(script, [], { cwd, env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let readyResolve, readyReject, exitResolve, ackResolve;
  const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  ready.catch(() => {});
  const exited = new Promise(resolve => { exitResolve = resolve; });
  const ack = new Promise(resolve => { ackResolve = resolve; });
  child.on('message', message => {
    if (message?.type === 'worker_ready') readyResolve();
    if (message?.type === 'worker_shutdown_complete') ackResolve(message.ok === true);
  });
  child.on('error', error => { readyReject(error); exitResolve({ code: null, signal: null, error: error.code || 'SPAWN_ERROR' }); });
  child.on('exit', (code, signal) => { readyReject(new Error('WORKER_SAIU_ANTES_DA_PRONTIDAO')); exitResolve({ code, signal }); });
  function deadline(promise) {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('TIMEOUT_WORKER')), timeoutMs); })]).finally(() => clearTimeout(timer));
  }
  return {
    child,
    ready: () => deadline(ready),
    async shutdown() {
      if (!child.connected) return { status: 'incompleto', ...(await deadline(exited)) };
      child.send({ type: 'integration_shutdown' });
      try {
        const [ok, result] = await deadline(Promise.all([ack, exited]));
        return { status: ok && result.code === 0 && result.signal === null ? 'gracioso' : 'incompleto', ...result };
      } catch {
        return { status: 'timeout', code: null, signal: null };
      }
    },
    async force() {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      return { status: 'forcado', ...(await deadline(exited)) };
    },
  };
}
