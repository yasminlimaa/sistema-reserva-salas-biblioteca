import { readFile } from 'node:fs/promises';
import { randomBytes, pbkdf2Sync, createHmac, createHash } from 'node:crypto';
import { integrationAdminConfig } from '../backend/integration-admin-config.mjs';
import { migrationHashes } from '../backend/migration-hash.mjs';
import { createPool } from '../backend/notificacoes/db.js';
import { pathToFileURL } from 'node:url';

// A senha não é enviada em texto ao PostgreSQL nem escrita nos relatórios.
export function scramVerifier(password, salt = randomBytes(16)) {
  if (typeof password !== 'string' || !/^[0-9a-f]{64}$/.test(password)) throw new Error('CREDENCIAL_INVALIDA');
  const iterations = 4096;
  const salted = pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  const clientKey = createHmac('sha256', salted).update('Client Key').digest();
  const storedKey = createHash('sha256').update(clientKey).digest('base64');
  const serverKey = createHmac('sha256', salted).update('Server Key').digest('base64');
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey}:${serverKey}`;
}

const definitions = [
  { schema: 'salas', base: 'salas', files: ['001_criar_salas.sql', '002_acesso_app.sql', '003_rls_servico.sql'], role: 'salas_app', login: 'salas_app', password: 'BOOTSTRAP_SALAS_PASSWORD', constraints: ['salas_nome_preenchido', 'salas_nome_unico', 'salas_capacidade_valida', 'salas_bloco_valido'] },
  { schema: 'usuarios', base: 'usuarios', files: ['001_criar_usuarios.sql', '002_acesso_app.sql', '003_rls_servico.sql'], role: 'usuarios_app', login: 'usuarios_app_local', password: 'BOOTSTRAP_USUARIOS_PASSWORD', constraints: ['usuarios_nome_valido', 'usuarios_email_unico', 'usuarios_matricula_unica', 'usuarios_unidade_valida', 'usuarios_telefone_valido', 'usuarios_perfil_valido', 'usuarios_regras_institucionais', 'sessoes_validade_positiva'] },
];

export async function bootstrap(client, env, sources) {
  const created = [];
  await client.query('BEGIN');
  try {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('http-integracao:bootstrap',0))");
    const { rows: roles } = await client.query("SELECT rolname,rolcanlogin,rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls FROM pg_roles WHERE rolname = ANY($1::text[])", [['salas_app', 'usuarios_app', 'usuarios_app_local']]);
    const existing = new Map(roles.map(row => [row.rolname, row]));
    for (const role of roles) if (role.rolsuper || role.rolcreatedb || role.rolcreaterole || role.rolreplication || role.rolbypassrls) throw new Error('ROLE_EXISTENTE_PRIVILEGIADA');
    for (const def of definitions) {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`${def.schema}:migracoes`]);
      const { rows: [base] } = await client.query('SELECT to_regclass($1) IS NOT NULL AS principal, to_regclass($2) IS NOT NULL AS sessoes', [`${def.schema}.${def.base}`, 'usuarios.sessoes']);
      if (def.schema === 'usuarios' && base.principal !== base.sessoes) throw new Error('BASE_INCOMPLETA');
      if (!base.principal) await client.query(sources[def.schema][0].sql);
      else {
        const { rows } = await client.query('SELECT conname FROM pg_constraint WHERE connamespace = $1::regnamespace AND conname = ANY($2::text[])', [def.schema, def.constraints]);
        if (new Set(rows.map(row => row.conname)).size !== def.constraints.length) throw new Error('BASE_INCOMPATIVEL');
      }
      await client.query(`CREATE TABLE IF NOT EXISTS ${def.schema}.migracoes (arquivo text PRIMARY KEY, sha256 text NOT NULL, aplicada_em timestamptz NOT NULL DEFAULT now())`);
      for (const [index, source] of sources[def.schema].entries()) {
        const { rows: [applied] } = await client.query(`SELECT sha256 FROM ${def.schema}.migracoes WHERE arquivo=$1`, [source.name]);
        if (applied) { if (!source.hashes.includes(applied.sha256)) throw new Error('MIGRACAO_ALTERADA'); continue; }
        if (index === 1 && existing.has(def.role)) throw new Error('ROLE_EXISTE_MIGRACAO_NAO_REGISTRADA');
        if (index > 0) await client.query(source.sql);
        await client.query(`INSERT INTO ${def.schema}.migracoes (arquivo,sha256) VALUES ($1,$2)`, [source.name, source.hashes[0]]);
      }
      const verifier = scramVerifier(env[def.password]);
      if (def.login === 'salas_app') {
        if (!existing.has(def.role)) { await client.query(`ALTER ROLE salas_app LOGIN PASSWORD '${verifier}'`); created.push(def.login); }
        else if (!existing.get(def.role).rolcanlogin) throw new Error('ROLE_EXISTENTE_SEM_LOGIN');
      } else if (!existing.has(def.login)) {
        await client.query(`CREATE ROLE usuarios_app_local LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 5 PASSWORD '${verifier}'`);
        await client.query('GRANT usuarios_app TO usuarios_app_local');
        created.push(def.login);
      } else if (!existing.get(def.login).rolcanlogin) throw new Error('ROLE_EXISTENTE_SEM_LOGIN');
    }
    await client.query('COMMIT');
    return created;
  } catch (error) { try { await client.query('ROLLBACK'); } catch {} throw error; }
}

export async function main(env = process.env) {
  const cfg = integrationAdminConfig(env);
  for (const def of definitions) scramVerifier(env[def.password]);
  const sources = {};
  for (const def of definitions) sources[def.schema] = await Promise.all(def.files.map(async name => {
    const sql = await readFile(new URL(`../backend/${def.schema}/migrations/${name}`, import.meta.url), 'utf8');
    return { name, sql, hashes: migrationHashes(sql) };
  }));
  const pool = createPool({ DATABASE_URL: cfg.databaseUrl, PG_CA_CERT_PATH: cfg.caPath });
  let client;
  try {
    client = await pool.connect();
    if (client.connection?.stream?.remoteAddress !== '127.0.0.1' || client.connection?.stream?.remotePort !== 55432) throw new Error('SOCKET_INVALIDO');
    const { rows: [id] } = await client.query('SELECT current_user AS usuario,current_database() AS banco,s.ssl FROM pg_stat_ssl s WHERE s.pid=pg_backend_pid()');
    if (id?.usuario !== 'postgres' || id.banco !== 'postgres' || id.ssl !== true) throw new Error('IDENTIDADE_INVALIDA');
    const { rows: existing } = await client.query("SELECT rolname FROM pg_roles WHERE rolname IN ('salas_app','usuarios_app_local') AND rolcanlogin");
    const verify = async def => {
      const url = new URL(cfg.databaseUrl);
      url.username = def.login; url.password = env[def.password];
      const appPool = createPool({ DATABASE_URL: url.toString(), PG_CA_CERT_PATH: cfg.caPath });
      let appClient;
      try {
        appClient = await appPool.connect();
        if (appClient.connection?.stream?.remoteAddress !== '127.0.0.1' || appClient.connection?.stream?.remotePort !== 55432) throw new Error('SOCKET_INVALIDO');
        const { rows: [row] } = await appClient.query('SELECT current_user AS usuario,current_database() AS banco,s.ssl FROM pg_stat_ssl s WHERE s.pid=pg_backend_pid()');
        if (row?.usuario !== def.login || row.banco !== 'postgres' || !row.ssl) throw new Error('IDENTIDADE_INVALIDA');
        const tableNames = def.schema === 'salas' ? ['salas.salas'] : ['usuarios.usuarios', 'usuarios.sessoes'];
        for (const table of tableNames) {
          const { rows: [permissions] } = await appClient.query("SELECT has_schema_privilege(current_user,$1,'USAGE') AS schema_ok, has_table_privilege(current_user,$2,'SELECT') AND has_table_privilege(current_user,$2,'INSERT') AND has_table_privilege(current_user,$2,'UPDATE') AS table_ok", [def.schema, table]);
          if (!permissions?.schema_ok || !permissions.table_ok) throw new Error('PERMISSOES_INSUFICIENTES');
        }
        if (def.schema === 'salas') await appClient.query('SELECT sala_id FROM salas.salas LIMIT 0');
        else { await appClient.query('SELECT usuario_id FROM usuarios.usuarios LIMIT 0'); await appClient.query('SELECT sessao_id FROM usuarios.sessoes LIMIT 0'); }
      } finally { appClient?.release(); await appPool.end(); }
    };
    for (const def of definitions) if (existing.some(row => row.rolname === def.login)) await verify(def);
    const created = await bootstrap(client, env, sources);
    for (const def of definitions) await verify(def);
    return created;
  } finally { client?.release(); await pool.end(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { const created = await main(); console.log(JSON.stringify({ estado: 'concluido', roles_criadas: created })); }
  catch (error) {
    const known = new Set(['CREDENCIAL_INVALIDA','BASE_INCOMPLETA','BASE_INCOMPATIVEL','MIGRACAO_ALTERADA','ROLE_EXISTE_MIGRACAO_NAO_REGISTRADA','ROLE_EXISTENTE_PRIVILEGIADA','ROLE_EXISTENTE_SEM_LOGIN','SOCKET_INVALIDO','IDENTIDADE_INVALIDA','PERMISSOES_INSUFICIENTES']);
    console.error(JSON.stringify({ estado: 'falhou', motivo: known.has(error?.message) ? error.message : 'FALHA_BOOTSTRAP_OU_AUTENTICACAO', codigo: /^[A-Z0-9]{5}$/.test(error?.code || '') ? error.code : null }));
    process.exitCode = 1;
  }
}
