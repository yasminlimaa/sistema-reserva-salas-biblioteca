import pg from 'pg';
import { buildApp } from '../app.js';

if (process.env.TESTE_PG_ISOLADO !== 'true') throw new Error('Uso permitido somente no ambiente de teste isolado.');
const pool = new pg.Pool({ host: '127.0.0.1', port: 55432, user: 'usuarios_teste_login', database: 'biblioteca_teste', max: 2 });
const app = buildApp({ pool, directory: { matchDemoToken: () => null }, deployMode: true, publicRegistration: true });
await app.listen({ host: '127.0.0.1', port: 13003 });
console.log('API de teste isolada disponível em 127.0.0.1:13003');
process.on('SIGINT', async () => { await app.close(); await pool.end(); process.exit(0); });
