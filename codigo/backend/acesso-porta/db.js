import { readFileSync } from 'node:fs';
import pg from 'pg';

export function criarPool(env = process.env) {
  let url;
  try { url = new URL(env.DATABASE_URL); }
  catch { throw new Error('DATABASE_URL inválida.'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.username || !url.password || !url.pathname.slice(1)) throw new Error('DATABASE_URL inválida.');
  if (decodeURIComponent(url.username) !== 'acesso_porta_login') throw new Error('A conexão deve usar a role acesso_porta_login.');
  if ([...url.searchParams.keys()].some((key) => key.toLowerCase().startsWith('ssl'))) throw new Error('Parâmetros SSL na URI não são permitidos.');
  if (!env.PG_CA_CERT_PATH) throw new Error('PG_CA_CERT_PATH obrigatório.');
  return new pg.Pool({ connectionString: env.DATABASE_URL, ssl: { rejectUnauthorized: true, ca: readFileSync(env.PG_CA_CERT_PATH, 'utf8') }, max: 4, connectionTimeoutMillis: 10000, statement_timeout: 10000, application_name: 'biblioteca-acesso-porta' });
}
