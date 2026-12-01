// Teste destrutivo somente em recursos criados por esta execução, jamais em projetos existentes.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const suffix = randomBytes(8).toString('hex');
const container = `codex-porta-pg-${suffix}`;
const network = `codex-porta-net-${suffix}`;
const volume = `codex-porta-vol-${suffix}`;
const password = randomBytes(32).toString('hex');
const adminPassword = randomBytes(32).toString('hex');
const dir = mkdtempSync(join(tmpdir(), 'codex-porta-ca-'));
const ca = join(dir, 'ca.crt');
const wrongCa = join(dir, 'ca-errada.crt');
let containerCreated = false, networkCreated = false, volumeCreated = false;
const docker = (args, options = {}) => execFileSync('docker', ['--context', 'desktop-linux', ...args], {
  encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...options,
  env: { ...process.env, POSTGRES_PASSWORD: adminPassword, ...options.env },
});
function psql(sql) {
  return docker(['exec', '-i', container, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'porta_admin_teste', '-d', 'porta_teste'], { input: sql });
}
try {
  docker(['network', 'create', network]); networkCreated = true;
  docker(['volume', 'create', volume]); volumeCreated = true;
  docker(['run', '-d', '--name', container, '--network', network, '--network-alias', 'postgres',
    '--mount', `type=volume,src=${volume},dst=/var/lib/postgresql/data`, '--tmpfs', '/tls-private', '--tmpfs', '/run/postgres-ca',
    '-p', '127.0.0.1::5432', '-e', 'POSTGRES_PASSWORD', '-e', 'POSTGRES_USER=porta_admin_teste', '-e', 'POSTGRES_DB=porta_teste',
    'biblioteca_deploy_teste-postgres:latest']);
  containerCreated = true;
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try { docker(['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'porta_admin_teste', '-d', 'porta_teste']); ready = true; break; }
    catch { await sleep(500); }
  }
  if (!ready) throw new Error('PostgreSQL temporário não ficou pronto');
  const migration = readFileSync(new URL('../migrations/001_leitores.sql', import.meta.url), 'utf8');
  psql('CREATE SCHEMA reservas; CREATE TABLE reservas.reservas (id integer);');
  psql(migration);
  const snapshot = () => docker(['exec', container, 'pg_dump', '-U', 'porta_admin_teste', '-d', 'porta_teste', '--schema-only', '--schema=acesso_porta']).replace(/^\\(?:un)?restrict .*$/gm, '');
  const before = snapshot();
  psql(migration);
  if (before !== snapshot()) throw new Error('Segunda migração alterou a estrutura');
  console.log('Migração executada duas vezes; estrutura inalterada.');
  psql(`ALTER ROLE acesso_porta_login PASSWORD '${password}'; INSERT INTO acesso_porta.leitores (leitor_id,sala_id) VALUES (1,'20000000-0000-4000-8000-000000000001'); INSERT INTO acesso_porta.pareamentos (codigo_hash,leitor_id,expira_em) VALUES ('fixture',1,now()+interval '1 hour');`);
  const roles = psql("SELECT r.rolname, r.rolcanlogin, r.rolsuper, r.rolcreatedb, r.rolcreaterole, r.rolbypassrls FROM pg_roles r WHERE r.rolname IN ('acesso_porta_app','acesso_porta_login') ORDER BY r.rolname; SELECT p.rolname AS permissao, m.rolname AS membro, x.admin_option, x.inherit_option FROM pg_auth_members x JOIN pg_roles p ON p.oid=x.roleid JOIN pg_roles m ON m.oid=x.member WHERE p.rolname='acesso_porta_app';");
  console.log(roles);
  writeFileSync(ca, docker(['exec', container, 'cat', '/run/postgres-ca/ca.crt']), { mode: 0o600 });
  docker(['exec', container, 'sh', '-c', 'openssl req -x509 -newkey rsa:2048 -nodes -keyout /tmp/ca-errada.key -out /tmp/ca-errada.crt -days 1 -subj /CN=CA-Descartavel >/dev/null 2>&1']);
  writeFileSync(wrongCa, docker(['exec', container, 'cat', '/tmp/ca-errada.crt']), { mode: 0o600 });
  const portOutput = docker(['port', container, '5432/tcp']).trim();
  const port = /127\.0\.0\.1:(\d+)$/.exec(portOutput)?.[1];
  if (!port) throw new Error('Porta temporária não encontrada');
  const env = { ...process.env, PORTA_TEST_ISOLADO: 'true', PORTA_TEST_DATABASE_URL: `postgresql://acesso_porta_login:${password}@127.0.0.1:${port}/porta_teste`, PORTA_TEST_ADMIN_DATABASE_URL: `postgresql://porta_admin_teste:${adminPassword}@127.0.0.1:${port}/porta_teste`, PORTA_TEST_CA_CERT_PATH: ca, PORTA_TEST_CA_INCORRETA: wrongCa };
  const resultado = execFileSync(process.execPath, ['--test', '--test-concurrency=1', resolve('codigo/backend/acesso-porta/test/postgres-isolado.test.js'), resolve('codigo/backend/acesso-porta/test/leitores-integracao.test.js')], { cwd: resolve('codigo/backend/acesso-porta'), env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  console.log(resultado);
} catch (error) {
  const safe = String(error.stdout || error.stderr || error.message).replaceAll(password, '[REDACTED]').replaceAll(adminPassword, '[REDACTED]');
  console.error('Falha no teste isolado:', safe);
  process.exitCode = 1;
} finally {
  // Nomes gerados aleatoriamente são conhecidos integralmente; nenhum recurso existente é alvo.
  for (const [created, args, label] of [[containerCreated, ['rm', '-f', container], container], [volumeCreated, ['volume', 'rm', volume], volume], [networkCreated, ['network', 'rm', network], network]]) {
    if (created) {
      try { docker(args); console.log(`Recurso temporário removido: ${label}`); }
      catch { console.error(`Não foi possível remover recurso temporário: ${label}`); process.exitCode = 1; }
    }
  }
  for (const file of [ca, wrongCa]) { try { unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') { console.error('Falha ao remover certificado temporário'); process.exitCode = 1; } } }
  try { rmdirSync(dir); } catch { console.error(`Não foi possível remover o diretório temporário ${dir}`); process.exitCode = 1; }
}
