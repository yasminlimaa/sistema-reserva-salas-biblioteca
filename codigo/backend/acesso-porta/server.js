import { buildApp } from './app.js';
import { createDeployConfig } from './deploy.js';
import { criarPool } from './db.js';

let app;
let pool;
try {
  const deployMode = process.env.DEPLOY_MODE === 'true';
  const port = Number(process.env.PORT || 3006);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT inválida.');
  }
  const host = deployMode ? '0.0.0.0' : (process.env.HOST || '127.0.0.1');
  if (!deployMode && host !== '127.0.0.1') {
    throw new Error('A demo aceita somente HOST=127.0.0.1.');
  }

  const redactPaths = [
    'req.headers.authorization',
    'req.headers.cookie',
    'res.headers["set-cookie"]',
    'res.headers.set-cookie',
    'req.body.codigo',
    'req.body.qrConteudo',
  ];
  const options = deployMode
    ? { ...createDeployConfig(), logger: { redact: redactPaths } }
    : { logger: { redact: redactPaths } };

  if (deployMode || process.env.DATABASE_URL) {
    pool = criarPool();
    options.persistencePool = pool;
  }

  app = buildApp(options);
  pool = undefined; // O hook de fechamento do aplicativo passa a ser o responsável.
  await app.listen({ port, host });
  console.log(deployMode
    ? `DEPLOY (Acesso à Porta): API ativa em http://${host}:${port}.`
    : `[acesso-porta] rodando em http://${host}:${port}`);

  let closing = false;
  async function close() {
    if (closing) return;
    closing = true;
    await app.close();
  }
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
} catch (error) {
  const mensagemSegura = String(error?.message || 'erro desconhecido').replace(/(postgres(?:ql)?:\/\/)[^@\s]+@/gi, '$1[REDACTED]@');
  console.error('Não foi possível iniciar o serviço de Acesso à Porta:', mensagemSegura);
  await app?.close();
  await pool?.end();
  process.exitCode = 1;
}
