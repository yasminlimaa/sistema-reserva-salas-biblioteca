import pg from 'pg';
import { readFileSync } from 'node:fs';
import { administrarLeitor } from './administracao-leitores.js';

// O comando é administrativo e só deve ser executado em um terminal SSH protegido.
if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('É necessário um terminal interativo; não redirecione códigos para arquivos ou logs.');
if (process.argv.length !== 4) throw new Error('Uso: node provisionar-leitor.js parear|revogar 1|2|3');
const [, , acao, leitor] = process.argv;
if (!['parear', 'revogar'].includes(acao) || !['1', '2', '3'].includes(leitor)) throw new Error('Uso: node provisionar-leitor.js parear|revogar 1|2|3');
let uri;
try { uri = new URL(process.env.PORTA_ADMIN_DATABASE_URL); } catch { throw new Error('PORTA_ADMIN_DATABASE_URL inválida.'); }
if (!['postgres:', 'postgresql:'].includes(uri.protocol) || !uri.hostname || !uri.username || !uri.password || !uri.pathname.slice(1) || uri.searchParams.size > 0) throw new Error('Configuração administrativa inválida.');
if (!process.env.PG_CA_CERT_PATH) throw new Error('PG_CA_CERT_PATH obrigatório.');
const pool = new pg.Pool({
  connectionString: uri.toString(),
  ssl: { rejectUnauthorized: true, ca: readFileSync(process.env.PG_CA_CERT_PATH, 'utf8') },
  max: 1,
  connectionTimeoutMillis: 10000,
  statement_timeout: 10000,
  application_name: 'biblioteca-acesso-porta-admin',
});
try {
  const { rows: [autoridade] } = await pool.query('SELECT rolsuper FROM pg_roles WHERE rolname=current_user');
  if (!autoridade?.rolsuper) throw new Error('Autoridade administrativa PostgreSQL necessária.');
  const resultado = await administrarLeitor(pool, acao, leitor);
  console.log(`Leitor ${resultado.leitorId}, sala ${resultado.salaId}: ${acao === 'parear' ? 'código válido por cinco minutos' : 'revogado'}.`);
  if (resultado.codigo) console.log(`Código de pareamento (uso único): ${resultado.codigo}`);
} catch { console.error('Operação administrativa recusada ou indisponível.'); process.exitCode = 1; }
finally { await pool.end(); }
