import { buildApp } from './app.js';
import { createDeployConfig } from './deploy.js';

let app;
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

  const options = deployMode
    ? { ...createDeployConfig(), logger: { redact: ['req.headers.authorization'] } }
    : { logger: { redact: ['req.headers.authorization'] } };

  app = buildApp(options);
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
  console.error('Não foi possível iniciar o serviço de Acesso à Porta:', error.message);
  await app?.close();
  process.exitCode = 1;
}
