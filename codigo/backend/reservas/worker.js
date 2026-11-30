import { setTimeout as delay } from 'node:timers/promises';
import { createPool, describeDatabaseError } from './db.js';
import { createPublisher } from './messaging.js';
import { dispatchOne } from './outbox.js';
import { createWorkerLifecycle } from '../worker-lifecycle.mjs';
import { assertDeployEnvironment } from '../internal-auth.mjs';

const lifecycle = createWorkerLifecycle();

async function main() {
  const deployMode = process.env.DEPLOY_MODE === 'true';
  if (deployMode) {
    assertDeployEnvironment(process.env, ['AMQP_URL']);
  } else if (process.env.DEMO_MODE !== 'true' || process.env.NODE_ENV === 'production') {
    throw new Error('MODO_INVALIDO');
  }
  if (!process.env.AMQP_URL) throw new Error('CONFIGURAR_AMQP_URL');
  const pool = createPool();
  pool.on('error', (error) => console.error(describeDatabaseError(error)));
  const publisher = createPublisher(process.env.AMQP_URL);
  try {
    const { rows: [identity] } = await pool.query('SELECT current_user AS usuario');
    if (identity.usuario !== 'reservas_app') throw new Error('USAR_CREDENCIAL_APP');
    lifecycle.ready();
    while (!lifecycle.requested) {
      let count = 0;
      for (; !lifecycle.requested && count < 100; count++) {
        const result = await dispatchOne(pool, publisher);
        if (!result) break;
        console.log(JSON.stringify(result));
        if (!result.publicado && process.argv.includes('--once')) process.exitCode = 1;
      }
      if (process.argv.includes('--once')) break;
      if (!lifecycle.requested) await Promise.race([delay(2000), lifecycle.stopped]);
    }
  } finally { try { await publisher.close(); } finally { await pool.end(); } }
}
main().then(() => lifecycle.complete(true)).catch((error) => {
  console.error('Worker interrompido:', error.code ? describeDatabaseError(error) : 'Confira modo demo, AMQP_URL, migrações e credencial própria.');
  process.exitCode = 1;
  lifecycle.complete(false);
});
