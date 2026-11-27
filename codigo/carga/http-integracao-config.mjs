import { validateLocalDatabase } from './preverificar-http.mjs';

export const SERVICES = Object.freeze({
  usuarios: { port: 3003, roles: ['usuarios_app', 'usuarios_app_local'] },
  salas: { port: 3002, roles: ['salas_app'] },
  reservas: { port: 3001, roles: ['reservas_app'] },
});

export function serviceConfig(name, env) {
  const info = SERVICES[name];
  if (!info) throw new Error('SERVICO_INVALIDO');
  const database = validateLocalDatabase(env[`INTEGRATION_${name.toUpperCase()}_DATABASE_URL`], info.roles);
  if (!env.INTEGRATION_PG_CA_CERT_PATH?.trim()) throw new Error('CA_NAO_CONFIGURADA');
  return { ...info, name, database, ca: env.INTEGRATION_PG_CA_CERT_PATH };
}

// Todas as dependências são definidas pelo controlador, sem arquivos .env ou variáveis PG herdadas.
export function childEnvironment(config, tokens, hostEnv) {
  const allowed = {};
  for (const key of ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP']) if (hostEnv[key]) allowed[key] = hostEnv[key];
  return { ...allowed, NODE_ENV: 'development', DEMO_MODE: 'true', HOST: '127.0.0.1', PORT: String(config.port),
    DATABASE_URL: config.database, PG_CA_CERT_PATH: config.ca, INTEGRATION_SERVICE: config.name,
    USUARIOS_API_URL: 'http://127.0.0.1:3003', SALAS_API_URL: 'http://127.0.0.1:3002', RESERVAS_API_URL: 'http://127.0.0.1:3001',
    DEMO_TOKEN_DISCENTE_A: tokens.a, DEMO_TOKEN_DISCENTE_D: tokens.d, DEMO_TOKEN_FUNCIONARIO: tokens.employee };
}

export function verifyConnection(stream, identity, roles) {
  if (stream?.remoteAddress !== '127.0.0.1' || stream?.remotePort !== 55432) throw new Error('SOCKET_POSTGRES_INVALIDO');
  if (!identity || !roles.includes(identity.usuario) || identity.banco !== 'postgres' || identity.ssl !== true) throw new Error('IDENTIDADE_POSTGRES_INVALIDA');
}
