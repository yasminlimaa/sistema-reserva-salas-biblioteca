// Cria exclusivamente recursos de um projeto Docker aleatório; não usa .env nem volumes existentes.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { request as httpsRequest, Agent } from 'node:https';
import { parseEnv } from 'node:util';

const project = `codexporta${randomBytes(8).toString('hex')}`;
const dir = mkdtempSync(join(tmpdir(), 'codex-porta-integracao-'));
const envFile = join(dir, 'isolado.env');
const presFile = join(dir, 'apresentacao.env');
const password = () => randomBytes(32).toString('hex');
const keys = ['POSTGRES_PASSWORD','RABBITMQ_DEFAULT_PASS','CHAVES_SERVICE_TOKEN','PORTA_RESERVAS_TOKEN','PORTA_SALAS_TOKEN','PORTA_TERMINAL_TOKEN','QR_SIGNING_SECRET','USUARIOS_DB_PASSWORD','SALAS_DB_PASSWORD','RESERVAS_DB_PASSWORD','CHAVES_DB_PASSWORD','NOTIFICACOES_DB_PASSWORD','ACESSO_PORTA_DB_PASSWORD'];
const env = Object.fromEntries(keys.map((key) => [key, password()]));
Object.assign(env, { COMPOSE_PROJECT_NAME: project, POSTGRES_DB: 'postgres', POSTGRES_USER: 'biblioteca_admin', RABBITMQ_DEFAULT_USER: 'broker_teste', HOST_BIND: '127.0.0.1', HOST_PORT: '0', SITE_ADDRESS: ':8080', ACME_EMAIL: '' });
writeFileSync(envFile, Object.entries(env).map(([k,v]) => `${k}=${v}`).join('\n') + '\n', { mode: 0o600 });
const deploy = resolve('deploy');
const docker = (args, options = {}) => execFileSync('docker', ['--context', 'desktop-linux', ...args], { encoding: 'utf8', stdio: ['pipe','pipe','pipe'], ...options, env: { ...process.env, DOCKER_CONTEXT: 'desktop-linux', ...options.env } });
const compose = (args, options = {}) => docker(['compose', '-p', project, '--env-file', envFile, '-f', join(deploy, 'docker-compose.yml'), '-f', join(deploy, 'validacao-isolada.compose.yml'), ...args], options);
const sanitize = (value) => Object.values(env).filter((v) => v.length >= 32).reduce((s,v) => s.replaceAll(v, '[REDACTED]'), String(value));
const runNode = (service, source, data) => compose(['exec','-T',service,'node','--input-type=module','-e',source], { input: JSON.stringify(data) });
let agent;
try {
  console.log(`Criando projeto isolado ${project}...`);
  compose(['up','-d','--build','--wait','--wait-timeout','240']);
  console.log('Serviços reais iniciados; provisionando dados sintéticos.');
  execFileSync(process.execPath, [join(deploy,'provisionar-apresentacao.mjs'), '--project', project, '--env-file', envFile, '--compose-file', join(deploy,'docker-compose.yml'), '--out', presFile], { cwd: deploy, env: { ...process.env, DOCKER_CONTEXT: 'desktop-linux' }, stdio: ['ignore','pipe','pipe'] });
  const pres = parseEnv(readFileSync(presFile,'utf8'));
  const extras = Array.from({ length: 5 }, (_, i) => ({ id: randomUUID(), email: `isolado${i+5}@discente.ufma.br`, matricula: `202611000${i+5}` }));
  runNode('usuarios', `import { createPool } from './db.js'; import { hashPassword } from './domain.js'; let b=''; for await (const c of process.stdin) b+=c; const {items,senha}=JSON.parse(b); const p=createPool(); try { for(const u of items) await p.query("INSERT INTO usuarios.usuarios(usuario_id,nome,email,matricula,unidade,perfil,senha_hash,ativo) VALUES($1,$2,$3,$4,$5,'discente',$6,true)",[u.id,'Aluno Sintético',u.email,u.matricula,'Biblioteca',hashPassword(senha)]); } finally { await p.end(); }`, { items: extras, senha: pres.SENHA_DISCENTES });
  const users = [1,2,3,4].map((n) => ({ id: pres[`ID_DISCENTE_0${n}`], email: pres[`EMAIL_DISCENTE_0${n}`] })).concat(extras);
  const port = /:(\d+)$/.exec(compose(['port','caddy','8443']).trim())?.[1];
  assert.ok(port, 'Porta HTTPS isolada indisponível');
  const base = `https://localhost:${port}`;
  const ca = compose(['exec','-T','caddy','cat','/data/caddy/pki/authorities/local/root.crt']);
  agent = new Agent({ ca, rejectUnauthorized: true });
  const req = (path, { method='GET', token, cookie, body, origin, referer } = {}) => new Promise((ok, fail) => {
    const headers = {}; if (token) headers.authorization = `Bearer ${token}`; if (cookie) headers.cookie = cookie; if (origin) headers.origin = origin; if (referer) headers.referer = referer;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const request = httpsRequest(`${base}${path}`, { method, headers, agent, timeout: 10000 }, (response) => {
      let text=''; response.setEncoding('utf8'); response.on('data', (chunk) => { text+=chunk; }); response.on('end', () => { let json; try { json=JSON.parse(text); } catch {} ok({ status: response.statusCode, headers: response.headers, json, text }); });
    });
    request.on('error',fail); request.on('timeout', () => request.destroy(new Error('Tempo esgotado'))); if (body !== undefined) request.write(JSON.stringify(body)); request.end();
  });
  const adminUri = `postgresql://biblioteca_admin:${env.POSTGRES_PASSWORD}@postgres:5432/postgres`;
  const gerenciar = (acao,id) => JSON.parse(runNode('acesso-porta', `import pg from 'pg'; import {readFileSync} from 'node:fs'; import {administrarLeitor} from './administracao-leitores.js'; let b=''; for await(const c of process.stdin)b+=c; const {uri,acao,id}=JSON.parse(b); const p=new pg.Pool({connectionString:uri,ssl:{ca:readFileSync('/run/postgres-ca/ca.crt','utf8'),rejectUnauthorized:true}}); try { console.log(JSON.stringify(await administrarLeitor(p,acao,id))); } finally { await p.end(); }`, { uri: adminUri, acao, id }));
  const login = async (email, senha, perfil) => { const r = await req('/api/usuarios/auth/login', { method:'POST', body:{email,senha,perfil} }); assert.equal(r.status,200,'login'); return r.json.token; };
  const html = await req('/porta/'); assert.equal(html.status,200); assert.match(html.text,/\/porta\/assets\//);
  const segredosEmitidos = [];
  const cookies=[];
  for (let i=1;i<=3;i++) {
    const { codigo } = gerenciar('parear',i);
    segredosEmitidos.push(codigo);
    const p = await req('/api/porta/porta/parear', { method:'POST', origin:base, body:{codigo} });
    assert.equal(p.status,200,`pareamento ${i}`);
    const set = p.headers['set-cookie']?.[0] || ''; assert.ok(set.includes('HttpOnly') && set.includes('Secure') && set.includes('SameSite=Strict'));
    const cookiePar = set.split(';')[0];
    segredosEmitidos.push(cookiePar.slice(cookiePar.indexOf('=') + 1));
    cookies.push(cookiePar);
  }
  const employee = await login(pres.EMAIL_FUNCIONARIO,pres.SENHA_FUNCIONARIO,'funcionario');
  segredosEmitidos.push(employee);
  assert.equal((await req('/api/porta/porta/dia',{token:employee})).status,403);
  assert.equal((await req('/api/porta/porta/dia',{token:env.PORTA_TERMINAL_TOKEN})).status,401);
  assert.equal((await req('/api/porta/porta/validar-qr',{method:'POST',token:env.PORTA_TERMINAL_TOKEN,origin:base,body:{qrConteudo:'x'}})).status,401);
  const starts = new Date(Date.now()+5*60_000), ends = new Date(+starts+60*60_000);
  const quartos = [pres.SALA_01_ID,pres.SALA_02_ID,pres.SALA_03_ID];
  const qrs=[];
  const reservasCriadas=[];
  for (let i=0;i<3;i++) {
    const grupo = users.slice(i*3,i*3+3);
    const student = await login(grupo[0].email,pres.SENHA_DISCENTES,'discente');
    const criada = await req('/api/reservas/reservas',{method:'POST',token:student,body:{sala_id:quartos[i],inicio:starts.toISOString(),fim:ends.toISOString(),participante_ids:grupo.map((u)=>u.id)}});
    assert.equal(criada.status,201,`reserva sintética ${i+1} HTTP ${criada.status}`);
    reservasCriadas.push({ id: criada.json.reserva_id, token: student });
    const qr = await req(`/api/porta/porta/reservas/${criada.json.reserva_id}/qrcode`,{method:'POST',token:student}); assert.equal(qr.status,200);
    qrs.push(qr.json.qrConteudo);
    segredosEmitidos.push(qr.json.qrConteudo);
  }
  for (let i=0;i<3;i++) {
    const agenda = await req(`/api/porta/porta/${quartos[(i+1)%3]}/dia?salaId=${quartos[(i+2)%3]}`,{token:employee,cookie:cookies[i]});
    assert.equal(agenda.status,200); assert.equal(agenda.json.sala.sala_id,quartos[i]); assert.ok(agenda.json.reservas.every((r)=>r.sala_id===quartos[i]) && agenda.json.reservas.length===1);
    assert.equal((await req('/api/porta/porta/validar-qr',{method:'POST',token:employee,cookie:cookies[i],origin:'https://externo.exemplo',body:{qrConteudo:qrs[i]}})).status,403);
    assert.equal((await req('/api/porta/porta/validar-qr',{method:'POST',token:employee,cookie:cookies[i],referer:'https://externo.exemplo/p',body:{qrConteudo:qrs[i]}})).status,403);
    for (let j=0;j<3;j++) {
      const r = await req('/api/porta/porta/validar-qr',{method:'POST',token:employee,cookie:cookies[i],origin:base,body:{qrConteudo:qrs[j],salaId:quartos[j]}});
      assert.equal(r.status,i===j?200:403,`leitor ${i+1}, QR ${j+1}`);
    }
  }
  assert.equal((await req('/api/usuarios/auth/logout',{method:'POST',token:employee})).status,204);
  for (const cookie of cookies) {
    assert.equal((await req('/api/porta/porta/dia',{token:employee,cookie})).status,401);
    assert.equal((await req('/api/porta/porta/dispositivo',{cookie})).json.pareado,true);
  }
  const novaSessao = await login(pres.EMAIL_FUNCIONARIO,pres.SENHA_FUNCIONARIO,'funcionario');
  gerenciar('revogar',1);
  assert.equal((await req('/api/porta/porta/dia',{token:novaSessao,cookie:cookies[0]})).status,403);
  assert.equal((await req('/api/porta/porta/validar-qr',{method:'POST',token:novaSessao,cookie:cookies[0],origin:base,body:{qrConteudo:qrs[0]}})).status,403);
  assert.equal((await req('/api/porta/porta/dispositivo',{cookie:cookies[0]})).json.pareado,false);
  const substituto = gerenciar('parear',1);
  segredosEmitidos.push(substituto.codigo);
  const novo = await req('/api/porta/porta/parear',{method:'POST',origin:base,body:{codigo:substituto.codigo}}); assert.equal(novo.status,200);
  const novoCookie = novo.headers['set-cookie'][0].split(';')[0];
  segredosEmitidos.push(novoCookie.slice(novoCookie.indexOf('=') + 1));
  assert.equal((await req('/api/porta/porta/dia',{token:novaSessao,cookie:cookies[0]})).status,403);
  const agendaSubstituto = await req('/api/porta/porta/dia',{token:novaSessao,cookie:novoCookie});
  assert.equal(agendaSubstituto.status,200);
  assert.equal(agendaSubstituto.json.sala.sala_id,quartos[0]);
  // Nova credencial recusa QR de outra sala e opera normalmente na própria sala (409 se ainda dentro da janela de reuso de 30s ou 200 após).
  assert.equal((await req('/api/porta/porta/validar-qr',{method:'POST',token:novaSessao,cookie:novoCookie,origin:base,body:{qrConteudo:qrs[1]}})).status,403);
  const leituraSubstituto = await req('/api/porta/porta/validar-qr',{method:'POST',token:novaSessao,cookie:novoCookie,origin:base,body:{qrConteudo:qrs[0]}});
  assert.ok([200, 409].includes(leituraSubstituto.status), `Esperava 200 ou 409 no leitor substituto, recebeu ${leituraSubstituto.status}`);

  // Libera a reserva sintética da Sala 01 para executar também o validador completo de deploy (deploy/validar-deploy.mjs).
  assert.equal((await req(`/api/reservas/reservas/${reservasCriadas[0].id}/cancelamento`, { method: 'POST', token: reservasCriadas[0].token })).status, 200);
  const caFile = join(dir, 'caddy-root.crt');
  writeFileSync(caFile, ca, { mode: 0o600 });
  const codigoDeploy = gerenciar('parear', 1).codigo;
  segredosEmitidos.push(codigoDeploy);
  try {
    const outDeploy = execFileSync(process.execPath, [
      join(deploy, 'validar-deploy.mjs'),
      '--base-url', base,
      '--env-file', envFile,
      '--presentation-file', presFile,
    ], {
      encoding: 'utf8',
      env: { ...process.env, NODE_EXTRA_CA_CERTS: caFile, PORTA_VALIDACAO_CODIGO: codigoDeploy },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    console.log(outDeploy.trim());
  } finally {
    try { unlinkSync(caFile); } catch {}
  }

  // Verifica ausência de segredos nos logs do serviço acesso-porta.
  const logsPorta = compose(['logs', '--no-color', 'acesso-porta']);
  for (const segredo of segredosEmitidos) {
    assert.ok(!logsPorta.includes(segredo), 'Nenhum segredo emitido pode aparecer nos logs de acesso-porta');
  }
  console.log('Integração HTTPS real: três leitores, nove combinações de QR, CSRF, logout, revogação, substituição, validar-deploy.mjs e auditoria de logs aprovados.');
} catch(error) {
  console.error('Falha na integração isolada:', sanitize(error.stderr || error.message)); process.exitCode=1;
} finally {
  agent?.destroy();
  for (const [kind, list, remove] of [
    ['container',['ps','-aq','--filter',`label=com.docker.compose.project=${project}`],['rm','-f']],
    ['volume',['volume','ls','-q','--filter',`label=com.docker.compose.project=${project}`],['volume','rm']],
    ['rede',['network','ls','-q','--filter',`label=com.docker.compose.project=${project}`],['network','rm']],
  ]) {
    try { const ids=docker(list).trim().split(/\s+/).filter(Boolean); for(const id of ids) docker([...remove,id]); console.log(`${kind}: ${ids.length} recurso(s) isolado(s) removido(s).`); }
    catch { console.error(`Falha ao remover recursos ${kind} de ${project}.`); process.exitCode=1; }
  }
  for (const file of [envFile,presFile]) { try { unlinkSync(file); } catch(e) { if(e.code!=='ENOENT') process.exitCode=1; } }
  try { rmdirSync(dir); } catch { console.error(`Remova manualmente o diretório temporário ${dir}.`); process.exitCode=1; }
}
