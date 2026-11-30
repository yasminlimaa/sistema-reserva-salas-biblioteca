import { createPool, describeDatabaseError } from './db.js';
import { createDemoAdapter } from './demo.js';
import { createDeployAdapter } from './deploy.js';
import { buildApp } from './app.js';

let pool;
let app;
try {
  const deployMode = process.env.DEPLOY_MODE === 'true';
  const directory = deployMode ? createDeployAdapter() : createDemoAdapter();
  if (!deployMode && process.env.HOST && process.env.HOST !== '127.0.0.1') {
    throw new Error('A demo aceita somente HOST=127.0.0.1.');
  }
  const port = Number(process.env.PORT || 3003);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT inválida.');
  }
  pool = createPool();
  pool.on('error', (error) => {
    console.error(describeDatabaseError(error));
  });
  const { rows: [identity] } = await pool.query('SELECT current_user AS usuario');
  if (!['usuarios_app', 'usuarios_app_local'].includes(identity.usuario)) {
    throw new Error('Execute a API com uma credencial restrita de Usuários em .env.app.');
  }
  const { rows: [schema] } = await pool.query("SELECT to_regclass('usuarios.usuarios') AS tabela_usuarios");
  if (!schema.tabela_usuarios) {
    throw new Error('Aplique as migrações de Usuários antes de iniciar.');
  }
  app = buildApp({ pool, directory, deployMode, publicRegistration: process.env.CADASTRO_PUBLICO_DISCENTE === 'true', logger: { redact: ['req.headers.authorization', 'req.body.senha'] } });
  await app.listen({ host: deployMode ? '0.0.0.0' : '127.0.0.1', port });
  console.log(deployMode
    ? `DEPLOY (Usuários): API ativa em http://0.0.0.0:${port}.`
    : `DEMO LOCAL (Usuários): API ativa em http://127.0.0.1:${port}. Cadastros e sessões persistidos no banco.`);
  let closing = false;
  async function close() {
    if (closing) return;
    closing = true;
    try { await app.close(); } finally { await pool.end(); }
  }
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
} catch (error) {
  console.error('Não foi possível iniciar o serviço de Usuários:', error.code ? describeDatabaseError(error) : 'Confira os pré-requisitos no README (modo demo, tokens, migrações, usuário e porta).');
  await app?.close();
  await pool?.end();
  process.exitCode = 1;
}

