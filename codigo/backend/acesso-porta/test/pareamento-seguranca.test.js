import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildApp } from '../app.js';
import { assinarQr } from '../domain.js';

const secret = 'segredo-de-teste-qr-ficticio-seguro-123456789';
const sala1 = '20000000-0000-4000-8000-000000000001';
const reserva1 = '30000000-0000-4000-8000-000000000001';
const agora = new Date('2030-01-15T01:30:00Z');

test('pareamento rejeita origens, referers, Sec-Fetch-Site, Content-Type e protocolos impróprios e limita tentativas', async (t) => {
  let chamadas = 0;
  const app = buildApp({ deployMode: true, deviceRepository: { parear: async () => { chamadas++; return null; } } });
  t.after(() => app.close());
  const headers = { host: 'porta.teste', origin: 'https://porta.teste', 'x-forwarded-proto': 'https', 'sec-fetch-site': 'same-origin' };
  const enviar = (h) => app.inject({ method: 'POST', url: '/porta/parear', headers: h, payload: { codigo: 'invalido' } });
  assert.equal((await enviar({ ...headers, origin: 'https://externo.teste' })).statusCode, 403);
  assert.equal((await enviar({ ...headers, referer: 'https://externo.teste/porta/' })).statusCode, 403);
  assert.equal((await enviar({ ...headers, referer: 'nao-e-url' })).statusCode, 403);
  assert.equal((await enviar({ ...headers, 'sec-fetch-site': 'cross-site' })).statusCode, 403);
  assert.equal((await enviar({ ...headers, 'x-forwarded-proto': 'http' })).statusCode, 403);
  assert.equal((await enviar({ host: headers.host, 'x-forwarded-proto': 'https' })).statusCode, 403);
  assert.equal((await app.inject({
    method: 'POST',
    url: '/porta/parear',
    headers: { ...headers, 'content-type': 'text/plain' },
    payload: '{"codigo":"invalido"}',
  })).statusCode, 403);
  assert.equal(chamadas, 0);
  for (let i = 0; i < 10; i++) assert.equal((await enviar(headers)).statusCode, 400);
  assert.equal((await enviar(headers)).statusCode, 429);
  assert.equal(chamadas, 10);
});

test('rate limit usa IP real via trustProxy em deployMode e aplica teto global', async (t) => {
  const app = buildApp({
    deployMode: true,
    pairRateLimit: 2,
    pairGlobalRateLimit: 3,
    deviceRepository: { parear: async () => null },
  });
  t.after(() => app.close());
  const base = { host: 'porta.teste', origin: 'https://porta.teste', 'x-forwarded-proto': 'https' };
  const enviarIp = (ip) => app.inject({
    method: 'POST', url: '/porta/parear',
    headers: { ...base, 'x-forwarded-for': ip },
    payload: { codigo: 'invalido' },
  });
  assert.equal((await enviarIp('203.0.113.10')).statusCode, 400);
  assert.equal((await enviarIp('203.0.113.10')).statusCode, 400);
  assert.equal((await enviarIp('203.0.113.10')).statusCode, 429);
  // Outro IP ainda passa até atingir o teto global (3 tentativas no minuto).
  assert.equal((await enviarIp('203.0.113.11')).statusCode, 400);
  assert.equal((await enviarIp('203.0.113.12')).statusCode, 429);
});

test('CSRF/Origin/Referer/Sec-Fetch-Site, cookies duplicados e Cache-Control no-store em rotas protegidas', async (t) => {
  const app = buildApp({
    deployMode: true,
    signingSecret: secret,
    portaReservasToken: 'r'.repeat(64),
    portaSalasToken: 's'.repeat(64),
    now: () => agora,
    deviceRepository: {
      identificar: async (valor) => (valor === 'credencial-valida' ? { leitor_id: 1, sala_id: sala1 } : null),
    },
    fetchImpl: async (url) => {
      const u = new URL(url);
      if (u.pathname === '/auth/me') return Response.json({ perfil: 'funcionario', ativo: true });
      if (u.pathname.endsWith('/agenda')) return Response.json({ reservas: [] });
      if (u.pathname.startsWith('/interno/porta/salas/')) return Response.json({ sala_id: sala1, nome: 'Sala 01' });
      return new Response('{}', { status: 404 });
    },
  });
  t.after(() => app.close());

  const headersOk = {
    host: 'porta.teste',
    'x-forwarded-proto': 'https',
    authorization: 'Bearer sessao-teste',
    cookie: '__Host-porta_dispositivo=credencial-valida',
  };

  // Cookie duplicado (cookie tossing) é recusado
  assert.equal((await app.inject({
    url: '/porta/dia',
    headers: { ...headersOk, cookie: '__Host-porta_dispositivo=credencial-valida; __Host-porta_dispositivo=outro' },
  })).statusCode, 403);
  assert.equal((await app.inject({
    url: '/porta/dispositivo',
    headers: { host: 'porta.teste', 'x-forwarded-proto': 'https', cookie: '__Host-porta_dispositivo=credencial-valida; __Host-porta_dispositivo=outro' },
  })).json().pareado, false);

  // Referer externo, Sec-Fetch-Site cross-site e HTTP em deployMode são recusados
  assert.equal((await app.inject({ method: 'POST', url: '/porta/validar-qr', headers: { ...headersOk, referer: 'https://atacante.teste/x' }, payload: {} })).statusCode, 403);
  assert.equal((await app.inject({ method: 'POST', url: '/porta/validar-qr', headers: { ...headersOk, 'sec-fetch-site': 'cross-site' }, payload: {} })).statusCode, 403);
  assert.equal((await app.inject({ method: 'POST', url: '/porta/validar-qr', headers: { ...headersOk, 'x-forwarded-proto': 'http' }, payload: {} })).statusCode, 403);
  assert.equal((await app.inject({ url: '/porta/dispositivo', headers: { host: 'porta.teste', 'x-forwarded-proto': 'https', 'sec-fetch-site': 'cross-site' } })).statusCode, 403);

  // Resposta autorizada define Cache-Control: no-store
  const ok = await app.inject({ url: '/porta/dia', headers: headersOk });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.headers['cache-control'], 'no-store');
});

test('logs estruturados não vazam segredos de autorização, cookie, código de pareamento ou QR', async (t) => {
  const linhas = [];
  const segredos = [
    'TOKEN_FUNCIONARIO_SECRETO_999',
    'CRED_DISPOSITIVO_SECRETA_123456789012345678',
    'CODIGO_PAREAMENTO_SECRETO_12345678901234567',
  ];
  const qr = assinarQr(reserva1, sala1, secret, agora.getTime());
  segredos.push(qr);
  const app = buildApp({
    deployMode: true,
    signingSecret: secret,
    portaReservasToken: 'r'.repeat(64),
    portaSalasToken: 's'.repeat(64),
    now: () => agora,
    logger: {
      stream: { write(chunk) { linhas.push(chunk); } },
      redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]', 'res.headers.set-cookie', 'req.body.codigo', 'req.body.qrConteudo'],
    },
    deviceRepository: {
      parear: async () => ({ leitor_id: 1, sala_id: sala1, credencial: segredos[1] }),
      identificar: async (v) => (v === segredos[1] ? { leitor_id: 1, sala_id: sala1 } : null),
    },
    fetchImpl: async (url) => {
      const u = new URL(url);
      if (u.pathname === '/auth/me') return Response.json({ perfil: 'funcionario', ativo: true });
      if (u.pathname.startsWith('/interno/porta/salas/')) return Response.json({ sala_id: sala1, nome: 'Sala 01' });
      if (u.pathname.startsWith('/interno/porta/reservas/')) {
        return Response.json({ reserva_id: reserva1, sala_id: sala1, status: 'confirmada', inicio: '2030-01-15T01:20:00Z', fim: '2030-01-15T02:40:00Z' });
      }
      return new Response('{}', { status: 404 });
    },
  });
  t.after(() => app.close());

  const pareado = await app.inject({
    method: 'POST', url: '/porta/parear',
    headers: { host: 'porta.teste', origin: 'https://porta.teste', 'x-forwarded-proto': 'https' },
    payload: { codigo: segredos[2] },
  });
  assert.equal(pareado.statusCode, 200);
  const validado = await app.inject({
    method: 'POST', url: '/porta/validar-qr',
    headers: {
      host: 'porta.teste', origin: 'https://porta.teste', 'x-forwarded-proto': 'https',
      authorization: `Bearer ${segredos[0]}`,
      cookie: `__Host-porta_dispositivo=${segredos[1]}`,
    },
    payload: { qrConteudo: qr },
  });
  assert.equal(validado.statusCode, 200);

  const saidaLogs = linhas.join('\n');
  assert.ok(saidaLogs.length > 0, 'Logger deve ter emitido registros');
  for (const segredo of segredos) {
    assert.ok(!saidaLogs.includes(segredo), 'Segredo não pode aparecer nos logs');
  }
});

test('reuso concorrente do mesmo QR aciona a porta no máximo uma vez', async (t) => {
  let acionamentos = 0;
  let liberarAcionamento;
  const bloqueio = new Promise((resolve) => { liberarAcionamento = resolve; });
  const qr = assinarQr(reserva1, sala1, secret, agora.getTime());
  const app = buildApp({
    deployMode: true,
    signingSecret: secret,
    portaReservasToken: 'r'.repeat(64),
    portaSalasToken: 's'.repeat(64),
    now: () => agora,
    reusoBloqueadoMs: 30_000,
    deviceRepository: {
      identificar: async () => ({ leitor_id: 1, sala_id: sala1 }),
    },
    acionarPorta: async () => {
      acionamentos += 1;
      await bloqueio;
      return { acionado: true, modo: 'simulado', em: agora.toISOString() };
    },
    fetchImpl: async (url) => {
      const u = new URL(url);
      if (u.pathname === '/auth/me') return Response.json({ perfil: 'funcionario', ativo: true });
      if (u.pathname.startsWith('/interno/porta/salas/')) return Response.json({ sala_id: sala1, nome: 'Sala 01' });
      if (u.pathname.startsWith('/interno/porta/reservas/')) {
        return Response.json({ reserva_id: reserva1, sala_id: sala1, status: 'confirmada', inicio: '2030-01-15T01:20:00Z', fim: '2030-01-15T02:40:00Z' });
      }
      return new Response('{}', { status: 404 });
    },
  });
  t.after(() => app.close());

  const reqOpts = {
    method: 'POST', url: '/porta/validar-qr',
    headers: { host: 'porta.teste', origin: 'https://porta.teste', 'x-forwarded-proto': 'https', authorization: 'Bearer sessao', cookie: '__Host-porta_dispositivo=ok' },
    payload: { qrConteudo: qr },
  };
  const p1 = app.inject(reqOpts);
  const p2 = app.inject(reqOpts);
  await new Promise((resolve) => setTimeout(resolve, 30));
  liberarAcionamento();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.deepEqual([r1.statusCode, r2.statusCode].sort(), [200, 409]);
  assert.equal(acionamentos, 1);
});

test('provisionar-leitor.js recusa execução sem terminal interativo (proteção contra redirecionamento para logs)', () => {
  const scriptPath = fileURLToPath(new URL('../provisionar-leitor.js', import.meta.url));
  assert.throws(
    () => execFileSync(process.execPath, [scriptPath, 'parear', '1'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PORTA_ADMIN_DATABASE_URL: 'postgresql://admin:SEGREDO_SUPER@127.0.0.1:5432/db' },
    }),
    (err) => {
      const stderr = String(err.stderr || '');
      assert.match(stderr, /terminal interativo/);
      assert.ok(!stderr.includes('SEGREDO_SUPER'), 'Senha não pode vazar na saída de erro');
      return true;
    },
  );
});
