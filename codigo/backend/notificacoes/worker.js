import { createPool, describeDatabaseError } from './db.js';
import { createRepository } from './repository.js';
import { startConsumer } from './consumer.js';
import { createWorkerLifecycle } from '../worker-lifecycle.mjs';
import { assertDeployEnvironment } from '../internal-auth.mjs';

const lifecycle = createWorkerLifecycle();

async function main() {
  let pool, consumer;
  let consumerFailure = false;
  try {
    const deployMode = process.env.DEPLOY_MODE === 'true';
    if (deployMode) {
      assertDeployEnvironment(process.env, ['AMQP_URL']);
    } else if (process.env.DEMO_MODE !== 'true' || process.env.NODE_ENV === 'production') {
      throw new Error('MODO_INVALIDO');
    }
    if (!process.env.AMQP_URL) throw new Error('CONFIGURAR_AMQP_URL');
    if (lifecycle.requested) return;
    pool = createPool();
    pool.on('error', error => console.error(describeDatabaseError(error)));
    const { rows: [identity] } = await pool.query('SELECT current_user AS usuario');
    if (identity.usuario !== 'notificacoes_app') throw new Error('USAR_CREDENCIAL_APP');
    if (lifecycle.requested) return;
    consumer = await startConsumer({
      amqpUrl: process.env.AMQP_URL,
      repository: createRepository(pool),
      shouldStop: () => lifecycle.requested,
      onEvent(outcome) {
        console.log(JSON.stringify(outcome));
        if (outcome?.status === 'erro_consumidor') { consumerFailure = true; process.emit('SIGTERM'); }
      },
    });
    if (!lifecycle.requested) {
      console.log('Consumidor de Notificações ativo.');
      lifecycle.ready();
    }
    await lifecycle.stopped;
    if (consumerFailure) throw new Error('ERRO_CONSUMIDOR');
  } finally {
    try { await consumer?.close(); } finally { await pool?.end(); }
  }
}

main().then(() => lifecycle.complete(true)).catch(error => {
  console.error('Worker de Notificações interrompido:', error.code ? describeDatabaseError(error) : 'Confira modo demo, AMQP_URL, migrações e credencial notificacoes_app.');
  process.exitCode = 1;
  lifecycle.complete(false);
});
