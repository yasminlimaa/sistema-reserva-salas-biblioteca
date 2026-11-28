import { buildApp } from './app.js';

const port = Number(process.env.PORT || 3006);
const host = process.env.HOST || '127.0.0.1';

const app = buildApp();

app.listen({ port, host })
  .then(() => {
    console.log(`[acesso-porta] rodando em http://${host}:${port}`);
  })
  .catch((err) => {
    console.error('[acesso-porta] erro ao iniciar:', err);
    process.exit(1);
  });