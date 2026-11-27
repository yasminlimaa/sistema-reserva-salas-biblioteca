import { serviceConfig, verifyConnection } from './http-integracao-config.mjs';

// Este entrypoint é exclusivo do controlador: não carrega dotenv nem NODE_OPTIONS.
const name = process.env.INTEGRATION_SERVICE;
const env = process.env;
const cfg = serviceConfig(name, { [`INTEGRATION_${String(name).toUpperCase()}_DATABASE_URL`]: env.DATABASE_URL, INTEGRATION_PG_CA_CERT_PATH: env.PG_CA_CERT_PATH });
const required = { HOST: '127.0.0.1', PORT: String(cfg.port), DEMO_MODE: 'true', NODE_ENV: 'development',
  USUARIOS_API_URL: 'http://127.0.0.1:3003', SALAS_API_URL: 'http://127.0.0.1:3002', RESERVAS_API_URL: 'http://127.0.0.1:3001' };
for (const [key, value] of Object.entries(required)) if (env[key] !== value) throw new Error('CONFIGURACAO_SERVICO_INCOMPATIVEL');

const { createPool } = await import(`../backend/${name}/db.js`);
const { createDemoAdapter } = await import(`../backend/${name}/demo.js`);
const { buildApp } = await import(`../backend/${name}/app.js`);
const rawPool = createPool({ DATABASE_URL: cfg.database, PG_CA_CERT_PATH: cfg.ca, PGAPPNAME: `http-integracao-${name}` });
rawPool.on('error', () => { process.exitCode = 1; process.send?.({ type: 'falha', servico: name, motivo: 'POOL_ERRO' }); void shutdown(); });

async function connect() {
  const client = await rawPool.connect();
  try {
    const stream = client.connection?.stream;
    if (stream?.remoteAddress !== '127.0.0.1' || stream?.remotePort !== 55432) throw new Error('SOCKET_POSTGRES_INVALIDO');
    const { rows: [identity] } = await client.query('SELECT current_user AS usuario, current_database() AS banco, s.ssl, s.version FROM pg_stat_ssl s WHERE s.pid=pg_backend_pid()');
    verifyConnection(stream, identity, cfg.roles);
    return client;
  } catch (error) { client.release(error); throw error; }
}
const pool = {
  connect,
  async query(...args) { const client = await connect(); try { return await client.query(...args); } finally { client.release(); } },
};

let app, stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  try { await app?.close(); await rawPool.end(); } finally { process.disconnect?.(); }
}
process.on('message', msg => { if (msg?.type === 'shutdown') void shutdown(); });
process.on('disconnect', () => { void shutdown(); });
process.on('SIGTERM', () => { void shutdown(); });

try {
  const client = await connect();
  try {
    const table = { usuarios: 'usuarios.usuarios', salas: 'salas.salas', reservas: 'reservas.outbox' }[name];
    const { rows: [schema] } = await client.query('SELECT to_regclass($1) IS NOT NULL AS presente', [table]);
    if (!schema.presente) throw new Error('SCHEMA_AUSENTE');
  } finally { client.release(); }
  app = buildApp({ pool, directory: createDemoAdapter(env), logger: false });
  await app.listen({ host: '127.0.0.1', port: cfg.port });
  process.send?.({ type: 'pronto', servico: name, pid: process.pid, postgres: '127.0.0.1:55432/postgres', porta: cfg.port });
} catch {
  process.send?.({ type: 'falha', servico: name, motivo: 'INICIALIZACAO_OU_PREVERIFICACAO_FALHOU' });
  process.exitCode = 1;
  await shutdown();
}
