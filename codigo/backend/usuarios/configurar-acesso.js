import { randomBytes } from 'node:crypto';
import { open, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import pg from 'pg';
import { createPool, describeDatabaseError } from './db.js';

// Usa .env administrativo; grava nova credencial apenas em .env.app ignorado pelo Git.
async function main() {
  const local = process.argv.includes('--local');
  const roleName = local ? 'usuarios_app_local' : 'usuarios_app';
  const pool = createPool();
  let client;
  let fileCreated = false;
  let begun = false;
  let commitAttempted = false;
  const destination = resolve('.env.app');
  try {
    const url = new URL(process.env.DATABASE_URL);
    const originalUser = decodeURIComponent(url.username);
    const suffix = originalUser.startsWith('postgres.') ? originalUser.slice('postgres'.length) : '';
    if (!['postgres', `postgres${suffix}`].includes(originalUser)) throw new Error('USAR_ADMIN');
    const password = randomBytes(32).toString('hex');
    url.username = `${roleName}${suffix}`;
    url.password = password;
    const file = await open(destination, 'wx', 0o600);
    fileCreated = true;
    try {
      await file.writeFile(`DATABASE_URL=${url.toString()}\nPG_CA_CERT_PATH=${JSON.stringify(process.env.PG_CA_CERT_PATH || '')}\n`);
    } finally {
      await file.close();
    }
    client = await pool.connect();
    await client.query('BEGIN');
    begun = true;
    const { rows: [role] } = await client.query('SELECT rolcanlogin FROM pg_roles WHERE rolname = $1', [roleName]);
    if (local) {
      if (role) throw new Error('ROLE_LOCAL_JA_EXISTE');
      await client.query(`CREATE ROLE usuarios_app_local LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 5 PASSWORD ${pg.escapeLiteral(password)}`);
      await client.query('GRANT usuarios_app TO usuarios_app_local');
    } else {
      if (!role || role.rolcanlogin) throw new Error('ROLE_NAO_PREPARADO_OU_JA_ATIVO');
      await client.query(`ALTER ROLE usuarios_app LOGIN PASSWORD ${pg.escapeLiteral(password)}`);
    }
    commitAttempted = true;
    await client.query('COMMIT');
    begun = false;
    console.log('Credencial própria de Usuários criada em .env.app (permissão 0600). O .env administrativo foi preservado.');
  } finally {
    try {
      if (begun) await client.query('ROLLBACK');
    } finally {
      client?.release();
      await pool.end();
      if (fileCreated && !commitAttempted) await unlink(destination);
    }
  }
}

main().catch((error) => {
  console.error('Não foi possível configurar acesso de Usuários:', error.code === 'EEXIST'
    ? '.env.app já existe; foi preservado, sem rotacionar a senha.'
    : error.code ? describeDatabaseError(error) : 'Confira migrações, credencial administrativa e estado de usuarios_app.');
  process.exitCode = 1;
});

