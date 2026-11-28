// Instalar antes de iniciar qualquer dependência. IPC também funciona no Windows.
export function createWorkerLifecycle(proc = process) {
  let requested = false;
  let notify;
  const stopped = new Promise(resolve => { notify = resolve; });
  let completed = false;
  function request() { if (!requested) { requested = true; notify(); } }
  function message(value) { if (value?.type === 'integration_shutdown') request(); }
  proc.on('message', message);
  proc.once('SIGINT', request);
  proc.once('SIGTERM', request);
  function send(value) {
    if (proc.send && proc.connected) {
      try { proc.send(value, () => {}); } catch { /* controlador desconectado */ }
    }
  }
  return {
    get requested() { return requested; }, stopped,
    ready() { if (!requested) send({ type: 'worker_ready' }); },
    complete(ok) {
      if (completed) return;
      completed = true;
      send({ type: 'worker_shutdown_complete', ok });
      proc.off('message', message);
      proc.off('SIGINT', request);
      proc.off('SIGTERM', request);
      if (proc.connected && proc.disconnect) proc.disconnect();
    },
  };
}
