import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

test('IPC aciona handler de encerramento e processo simulado sai normalmente', { timeout: 5000 }, async t => {
  const hook = new URL('../integration/worker-shutdown.mjs', import.meta.url).href;
  const code = "process.once('SIGTERM',()=>{clearInterval(timer);console.log('encerrado')});const timer=setInterval(()=>{},1000);console.log('pronto')";
  const child = spawn(process.execPath, ['--import', hook, '-e', code], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let stderr = '';
  child.stderr.on('data', data => { stderr += data.toString(); });
  const exited = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      // Somente o processo sintético de teste é encerrado forçadamente nesta recuperação.
      child.kill();
      await exited.catch(() => {});
    }
  });
  const [data] = await Promise.race([
    once(child.stdout, 'data'),
    exited.then(([code, signal]) => { throw new Error(`Filho terminou antes de ficar pronto (código=${code}, sinal=${signal}): ${stderr}`); }),
  ]);
  assert.match(data.toString(), /pronto/);
  child.send({ type: 'integration_shutdown' });
  const [exitCode, signal] = await exited;
  assert.equal(exitCode, 0);
  assert.equal(signal, null);
});
