import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createPool } from '../backend/notificacoes/db.js';

const ROLES = { reservas: ['reservas_app'], salas: ['salas_app'], usuarios: ['usuarios_app', 'usuarios_app_local'], admin: ['postgres'] };

export function validateLocalDatabase(value, roles) {
  if (typeof value !== 'string' || !/^postgres(?:ql)?:\/\/[^/@?#]+@127\.0\.0\.1:55432\/postgres$/.test(value)) throw new Error('DESTINO_POSTGRES_NAO_AUTORIZADO');
  let url;
  try { url = new URL(value); } catch { throw new Error('DESTINO_POSTGRES_NAO_AUTORIZADO'); }
  if (!roles.includes(decodeURIComponent(url.username)) || !url.password || url.hostname !== '127.0.0.1' || url.port !== '55432' || url.pathname !== '/postgres' || url.search || url.hash) throw new Error('DESTINO_POSTGRES_NAO_AUTORIZADO');
  return value;
}

export function configuration(env, read = readFileSync) {
  const urls = {};
  for (const [service, roles] of Object.entries(ROLES)) urls[service] = validateLocalDatabase(env[`INTEGRATION_${service.toUpperCase()}_DATABASE_URL`], roles);
  const ca = env.INTEGRATION_PG_CA_CERT_PATH;
  if (typeof ca !== 'string' || !ca.trim()) throw new Error('CA_NAO_CONFIGURADA');
  try { read(ca); } catch { throw new Error('CA_NAO_LEGIVEL'); }
  return { urls, ca };
}

export async function inspectDatabases(cfg, poolFactory = createPool) {
  const result = {};
  for (const [service, url] of Object.entries(cfg.urls)) {
    const pool = poolFactory({ DATABASE_URL: url, PG_CA_CERT_PATH: cfg.ca });
    let client;
    try {
      client = await pool.connect();
      const stream = client.connection?.stream;
      if (stream?.remoteAddress !== '127.0.0.1' || stream?.remotePort !== 55432) throw new Error('CONEXAO_EFETIVA_FORA_DO_DESTINO');
      const { rows: [row] } = await client.query('SELECT current_user AS usuario, current_database() AS banco, s.ssl, s.version FROM pg_stat_ssl s WHERE s.pid=pg_backend_pid()');
      if (!row || !ROLES[service].includes(row.usuario) || row.banco !== 'postgres' || row.ssl !== true) throw new Error('IDENTIDADE_OU_TLS_INVALIDO');
      result[service] = { usuario: row.usuario, banco: row.banco, tls: row.version, destino: '127.0.0.1:55432' };
      if (service === 'admin') {
        const tables = await client.query("SELECT to_regclass('reservas.reservas') IS NOT NULL AS reservas, to_regclass('salas.salas') IS NOT NULL AS salas, to_regclass('usuarios.usuarios') IS NOT NULL AS usuarios");
        result.esquemas_presentes = tables.rows[0];
        if (!Object.values(tables.rows[0]).every(Boolean)) throw new Error('ESQUEMAS_AUSENTES');
        const fixtures = await client.query('SELECT (SELECT count(*)::int FROM salas.salas WHERE ativa) AS salas_ativas, (SELECT count(*)::int FROM usuarios.usuarios WHERE ativo AND perfil = $1) AS discentes_ativos', ['discente']);
        result.contagens = fixtures.rows[0];
      }
    } finally { client?.release(); await pool.end(); }
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await inspectDatabases(configuration(process.env));
    console.log(JSON.stringify({ bancos: result, teste_http_autorizado: false, motivo: 'As conexões verificadas pertencem a esta ferramenta, não às APIs HTTP. É necessário iniciar e supervisionar APIs isoladas e comprovar suas conexões e fixtures sintéticas antes de liberar carga.' }));
    process.exitCode = 1;
  } catch (error) {
    const code = typeof error?.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(error.code) ? error.code : null;
    const known = new Set(['DESTINO_POSTGRES_NAO_AUTORIZADO', 'CA_NAO_CONFIGURADA', 'CA_NAO_LEGIVEL', 'CONEXAO_EFETIVA_FORA_DO_DESTINO', 'IDENTIDADE_OU_TLS_INVALIDO', 'ESQUEMAS_AUSENTES']);
    console.error(JSON.stringify({ teste_http_autorizado: false, motivo: known.has(error?.message) ? error.message : 'FALHA_PREVERIFICACAO', codigo: code }));
    process.exitCode = 1;
  }
}
