import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { buildApp } from '../app.js';
import { criarPool } from '../db.js';
import { administrarLeitor } from '../administracao-leitores.js';
import { hashSegredo } from '../dispositivos.js';
import { assinarQr } from '../domain.js';

const habilitado = process.env.PORTA_TEST_ISOLADO === 'true' && !!process.env.PORTA_TEST_ADMIN_DATABASE_URL;

test('matriz real: provisionamento, pareamento, sessão, revogação e três salas', { skip: !habilitado }, async (t) => {
  const ca = readFileSync(process.env.PORTA_TEST_CA_CERT_PATH, 'utf8');
  const admin = new pg.Pool({ connectionString: process.env.PORTA_TEST_ADMIN_DATABASE_URL, ssl: { rejectUnauthorized: true, ca }, max: 2 });
  const pool = criarPool({ DATABASE_URL: process.env.PORTA_TEST_DATABASE_URL, PG_CA_CERT_PATH: process.env.PORTA_TEST_CA_CERT_PATH });
  const salas = [1, 2, 3].map((n) => `20000000-0000-4000-8000-00000000000${n}`);
  const reservas = salas.map((sala_id, i) => ({ reserva_id: `30000000-0000-4000-8000-00000000000${i + 1}`, sala_id, status: 'confirmada', inicio: '2030-01-15T01:20:00Z', fim: '2030-01-15T02:40:00Z' }));
  const agora = new Date('2030-01-15T01:30:00Z');
  const secret = 'segredo-de-teste-qr-ficticio-seguro-123456789';
  let sessaoAtiva = true;
  const fetchImpl = async (url, opts) => {
    const u = new URL(url);
    if (u.pathname === '/auth/me') return Response.json({ perfil: 'funcionario', ativo: true }, { status: sessaoAtiva && opts.headers.authorization === 'Bearer sessao-ficticia' ? 200 : 401 });
    if (u.pathname.startsWith('/interno/porta/salas/') && u.pathname.endsWith('/agenda')) { const sala = u.pathname.split('/')[4]; return Response.json({ reservas: reservas.filter((r) => r.sala_id === sala) }); }
    if (u.pathname.startsWith('/interno/porta/salas/')) { const sala = u.pathname.split('/')[4]; return salas.includes(sala) ? Response.json({ sala_id: sala, nome: `Sala 0${salas.indexOf(sala) + 1}`, bloco: 'Bloco teste', capacidade: 6 }) : new Response('{}', { status: 404 }); }
    if (u.pathname.startsWith('/interno/porta/reservas/')) { const r = reservas.find((item) => item.reserva_id === u.pathname.split('/').pop()); return r ? Response.json(r) : new Response('{}', { status: 404 }); }
    return new Response('{}', { status: 404 });
  };
  const app = buildApp({ deployMode: true, persistencePool: pool, signingSecret: secret, portaReservasToken: 'r'.repeat(64), portaSalasToken: 's'.repeat(64), now: () => agora, reusoBloqueadoMs: 0, pairRateLimit: 100, fetchImpl });
  t.after(async () => { await app.close(); await admin.end(); });
  const headers = { host: 'porta.teste', origin: 'https://porta.teste', 'x-forwarded-proto': 'https' };
  const parear = (codigo) => app.inject({ method: 'POST', url: '/porta/parear', headers, payload: { codigo } });
  assert.equal((await app.inject({ method: 'POST', url: '/porta/parear', headers: { ...headers, origin: 'https://outro.teste' }, payload: { codigo: 'x' } })).statusCode, 403);
  assert.equal((await app.inject({ method: 'POST', url: '/porta/parear', headers: { ...headers, 'x-forwarded-proto': 'http' }, payload: { codigo: 'x' } })).statusCode, 403);
  const comSessao = (cookie) => ({ authorization: 'Bearer sessao-ficticia', cookie });
  const cookies = [];
  for (let i = 0; i < 3; i++) {
    const provisionado = await administrarLeitor(admin, 'parear', i + 1);
    assert.equal(provisionado.salaId, salas[i]);
    const codigoNoBanco = await admin.query('SELECT codigo_hash, extract(epoch FROM (expira_em-now())) AS segundos FROM acesso_porta.pareamentos WHERE leitor_id=$1 AND consumido_em IS NULL', [i + 1]);
    assert.ok(codigoNoBanco.rows[0].codigo_hash === hashSegredo(provisionado.codigo) && codigoNoBanco.rows[0].codigo_hash !== provisionado.codigo);
    assert.ok(Number(codigoNoBanco.rows[0].segundos) > 295 && Number(codigoNoBanco.rows[0].segundos) <= 300);
    const resposta = await parear(provisionado.codigo);
    assert.equal(resposta.statusCode, 200);
    const setCookie = resposta.headers['set-cookie'];
    for (const atributo of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) assert.ok(setCookie.includes(atributo));
    const cookie = setCookie.split(';')[0]; cookies.push(cookie);
    const credencial = cookie.slice(cookie.indexOf('=') + 1);
    const { rows: [row] } = await admin.query('SELECT credencial_hash FROM acesso_porta.leitores WHERE leitor_id=$1', [i + 1]);
    assert.ok(row.credencial_hash === hashSegredo(credencial) && row.credencial_hash !== credencial);
    assert.equal((await parear(provisionado.codigo)).statusCode, 400);
  }
  assert.equal((await app.inject({ url: '/porta/dia' })).statusCode, 401);
  assert.equal((await app.inject({ url: '/porta/dia', headers: { authorization: 'Bearer sessao-ficticia' } })).statusCode, 403);
  for (let i = 0; i < 3; i++) {
    const outros = salas.filter((s) => s !== salas[i]);
    assert.equal((await app.inject({ method: 'POST', url: '/porta/validar-qr', headers: { ...comSessao(cookies[i]), host: 'porta.teste', origin: 'https://outro.teste' }, payload: {} })).statusCode, 403);
    const agenda = await app.inject({ url: `/porta/${outros[0]}/dia?salaId=${outros[1]}`, headers: comSessao(cookies[i]) });
    assert.equal(agenda.statusCode, 200);
    assert.equal(agenda.json().sala.sala_id, salas[i]);
    assert.deepEqual(agenda.json().reservas.map((r) => r.sala_id), [salas[i]]);
    for (let j = 0; j < 3; j++) {
      const qrConteudo = assinarQr(reservas[j].reserva_id, salas[j], secret, agora.getTime());
      const resposta = await app.inject({ method: 'POST', url: '/porta/validar-qr', headers: comSessao(cookies[i]), payload: { qrConteudo, salaId: salas[j] } });
      assert.equal(resposta.statusCode, i === j ? 200 : 403, `leitor ${i + 1}, QR ${j + 1}`);
    }
  }
  for (let i = 0; i < 3; i++) {
    sessaoAtiva = false;
    assert.equal((await app.inject({ url: '/porta/dia', headers: comSessao(cookies[i]) })).statusCode, 401);
    assert.equal((await app.inject({ url: '/porta/dispositivo', headers: { cookie: cookies[i] } })).json().pareado, true);
    sessaoAtiva = true;
    await administrarLeitor(admin, 'revogar', i + 1);
    assert.equal((await app.inject({ url: '/porta/dia', headers: comSessao(cookies[i]) })).statusCode, 403);
    const substituto = await administrarLeitor(admin, 'parear', i + 1);
    const [a, b] = await Promise.all([parear(substituto.codigo), parear(substituto.codigo)]);
    assert.deepEqual([a.statusCode, b.statusCode].sort(), [200, 400]);
    const novoCookie = (a.statusCode === 200 ? a : b).headers['set-cookie'].split(';')[0];
    assert.equal((await app.inject({ url: '/porta/dia', headers: comSessao(cookies[i]) })).statusCode, 403);
    assert.equal((await app.inject({ url: '/porta/dia', headers: comSessao(novoCookie) })).statusCode, 200);
    const expirado = await administrarLeitor(admin, 'parear', i + 1);
    await admin.query("UPDATE acesso_porta.pareamentos SET expira_em=now()-interval '1 second' WHERE codigo_hash=$1", [hashSegredo(expirado.codigo)]);
    assert.equal((await parear(expirado.codigo)).statusCode, 400);
  }
});

test('concorrência real: ponto de autorização FOR SHARE vs revogação FOR UPDATE e eliminação de deadlock', { skip: !habilitado }, async (t) => {
  const ca = readFileSync(process.env.PORTA_TEST_CA_CERT_PATH, 'utf8');
  const admin = new pg.Pool({ connectionString: process.env.PORTA_TEST_ADMIN_DATABASE_URL, ssl: { rejectUnauthorized: true, ca }, max: 3 });
  const pool = criarPool({ DATABASE_URL: process.env.PORTA_TEST_DATABASE_URL, PG_CA_CERT_PATH: process.env.PORTA_TEST_CA_CERT_PATH });
  const sala1 = '20000000-0000-4000-8000-000000000001';
  const reserva1 = { reserva_id: '30000000-0000-4000-8000-000000000011', sala_id: sala1, status: 'confirmada', inicio: '2030-01-15T01:20:00Z', fim: '2030-01-15T02:40:00Z' };
  const agora = new Date('2030-01-15T01:30:00Z');
  const secret = 'segredo-de-teste-qr-ficticio-seguro-123456789';
  const qr1 = assinarQr(reserva1.reserva_id, sala1, secret, agora.getTime());

  let hookAntesValidarReserva = null;
  let hookAntesRetornarAgenda = null;
  let hookDuranteAcionarPorta = null;
  let totalAcionamentos = 0;

  const fetchImpl = async (url, opts) => {
    const u = new URL(url);
    if (u.pathname === '/auth/me') return Response.json({ perfil: 'funcionario', ativo: true }, { status: opts.headers.authorization === 'Bearer sessao-ficticia' ? 200 : 401 });
    if (u.pathname.endsWith('/agenda')) {
      if (hookAntesRetornarAgenda) await hookAntesRetornarAgenda();
      return Response.json({ reservas: [reserva1] });
    }
    if (u.pathname.startsWith('/interno/porta/salas/')) return Response.json({ sala_id: sala1, nome: 'Sala 01', bloco: 'Bloco teste', capacidade: 6 });
    if (u.pathname.startsWith('/interno/porta/reservas/')) {
      if (hookAntesValidarReserva) await hookAntesValidarReserva();
      return Response.json(reserva1);
    }
    return new Response('{}', { status: 404 });
  };

  const app = buildApp({
    deployMode: true,
    persistencePool: pool,
    signingSecret: secret,
    portaReservasToken: 'r'.repeat(64),
    portaSalasToken: 's'.repeat(64),
    now: () => agora,
    reusoBloqueadoMs: 0,
    pairRateLimit: 100,
    pairGlobalRateLimit: 200,
    fetchImpl,
    acionarPorta: async ({ salaId, reservaId }) => {
      totalAcionamentos += 1;
      if (hookDuranteAcionarPorta) await hookDuranteAcionarPorta();
      return { acionado: true, modo: 'simulado', salaId, reservaId, em: agora.toISOString() };
    },
  });
  t.after(async () => { await app.close(); await admin.end(); });

  const hdrParear = { host: 'porta.teste', origin: 'https://porta.teste', 'x-forwarded-proto': 'https' };
  const parearNovo = async () => {
    const prov = await administrarLeitor(admin, 'parear', 1);
    const res = await app.inject({ method: 'POST', url: '/porta/parear', headers: hdrParear, payload: { codigo: prov.codigo } });
    assert.equal(res.statusCode, 200);
    return res.headers['set-cookie'].split(';')[0];
  };
  const hdrOp = (cookie) => ({ host: 'porta.teste', origin: 'https://porta.teste', 'x-forwarded-proto': 'https', authorization: 'Bearer sessao-ficticia', cookie });

  // Cenário 1: revogação concluída durante a fase de validação HTTP (antes do ponto de autorização) impede acionamento.
  {
    const cookie = await parearNovo();
    totalAcionamentos = 0;
    let sinalChegouNaConsulta;
    let liberarConsulta;
    const chegouNaConsulta = new Promise((r) => { sinalChegouNaConsulta = r; });
    const pausaConsulta = new Promise((r) => { liberarConsulta = r; });
    hookAntesValidarReserva = async () => { sinalChegouNaConsulta(); await pausaConsulta; };

    const leituraPromise = app.inject({ method: 'POST', url: '/porta/validar-qr', headers: hdrOp(cookie), payload: { qrConteudo: qr1 } });
    await chegouNaConsulta;
    await administrarLeitor(admin, 'revogar', 1);
    liberarConsulta();

    const leitura = await leituraPromise;
    hookAntesValidarReserva = null;
    assert.equal(leitura.statusCode, 403);
    assert.equal(leitura.json().liberado, false);
    assert.equal(totalAcionamentos, 0, 'Porta não pode ser acionada quando revogação ocorreu antes do ponto de autorização');
  }

  // Cenário 2: revogação com transação FOR UPDATE em andamento bloqueia o ponto de autorização e, após COMMIT, recusa com 403.
  {
    const cookie = await parearNovo();
    totalAcionamentos = 0;
    let sinalPreConsultasOk;
    let liberarParaPontoAutorizacao;
    const preConsultasOk = new Promise((r) => { sinalPreConsultasOk = r; });
    const pausaPrePonto = new Promise((r) => { liberarParaPontoAutorizacao = r; });
    hookAntesValidarReserva = async () => { sinalPreConsultasOk(); await pausaPrePonto; };

    const leituraPromise = app.inject({ method: 'POST', url: '/porta/validar-qr', headers: hdrOp(cookie), payload: { qrConteudo: qr1 } });
    await preConsultasOk;

    // Abre transação administrativa com FOR UPDATE + revogação sem COMMIT imediato.
    const adminClient = await admin.connect();
    try {
      await adminClient.query('BEGIN');
      await adminClient.query('SELECT sala_id FROM acesso_porta.leitores WHERE leitor_id=1 FOR UPDATE');
      await adminClient.query('UPDATE acesso_porta.leitores SET credencial_hash=NULL, revogado_em=now(), atualizado_em=now() WHERE leitor_id=1');

      // Libera a leitura para alcançar o ponto de autorização (FOR SHARE) — ela deve ficar aguardando o lock!
      liberarParaPontoAutorizacao();
      let terminouAntesDoCommit = false;
      leituraPromise.then(() => { terminouAntesDoCommit = true; });
      await new Promise((r) => setTimeout(r, 120));
      assert.equal(terminouAntesDoCommit, false, 'Ponto de autorização deve aguardar transação de revogação em andamento');
      assert.equal(totalAcionamentos, 0);

      await adminClient.query('COMMIT');
    } finally {
      adminClient.release();
    }

    const leitura = await leituraPromise;
    hookAntesValidarReserva = null;
    assert.equal(leitura.statusCode, 403);
    assert.equal(leitura.json().liberado, false);
    assert.equal(totalAcionamentos, 0);
  }

  // Cenário 3: operação já efetivamente autorizada (FOR SHARE adquirido) conclui sem cancelamento retroativo; revogação aguarda e bloqueia operações seguintes.
  {
    const cookie = await parearNovo();
    totalAcionamentos = 0;
    let sinalNoAtuador;
    let liberarAtuador;
    const noAtuador = new Promise((r) => { sinalNoAtuador = r; });
    const pausaAtuador = new Promise((r) => { liberarAtuador = r; });
    hookDuranteAcionarPorta = async () => { sinalNoAtuador(); await pausaAtuador; };

    const leituraAutorizada = app.inject({ method: 'POST', url: '/porta/validar-qr', headers: hdrOp(cookie), payload: { qrConteudo: qr1 } });
    await noAtuador;

    // Dispara revogação concorrentemente: deve aguardar o fim da operação já autorizada (FOR SHARE).
    let revogacaoConcluiu = false;
    const revogacaoPromise = administrarLeitor(admin, 'revogar', 1).then((res) => { revogacaoConcluiu = true; return res; });
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(revogacaoConcluiu, false, 'Revogação deve aguardar o encerramento do ponto de autorização em curso');

    liberarAtuador();
    const [resLeitura] = await Promise.all([leituraAutorizada, revogacaoPromise]);
    hookDuranteAcionarPorta = null;
    assert.equal(resLeitura.statusCode, 200);
    assert.equal(resLeitura.json().liberado, true);
    assert.equal(totalAcionamentos, 1);

    // Após a revogação concluir, qualquer nova leitura é recusada.
    const posterior = await app.inject({ method: 'POST', url: '/porta/validar-qr', headers: hdrOp(cookie), payload: { qrConteudo: qr1 } });
    assert.equal(posterior.statusCode, 403);
    assert.equal(totalAcionamentos, 1);
  }

  // Cenário 4: revogação durante consulta de agenda impede devolução dos dados da sala.
  {
    const cookie = await parearNovo();
    let sinalNaAgenda;
    let liberarAgenda;
    const naAgenda = new Promise((r) => { sinalNaAgenda = r; });
    const pausaAgenda = new Promise((r) => { liberarAgenda = r; });
    hookAntesRetornarAgenda = async () => { sinalNaAgenda(); await pausaAgenda; };

    const agendaPromise = app.inject({ url: '/porta/dia', headers: hdrOp(cookie) });
    await naAgenda;
    await administrarLeitor(admin, 'revogar', 1);
    liberarAgenda();

    const agenda = await agendaPromise;
    hookAntesRetornarAgenda = null;
    assert.equal(agenda.statusCode, 403);
  }

  // Cenário 5: consumo concorrente de um código por 6 requisições simultâneas e corrida parear vs revogar sem deadlock.
  {
    const prov = await administrarLeitor(admin, 'parear', 1);
    const resultados = await Promise.all(
      Array.from({ length: 6 }, () => app.inject({ method: 'POST', url: '/porta/parear', headers: hdrParear, payload: { codigo: prov.codigo } })),
    );
    const codigosStatus = resultados.map((r) => r.statusCode).sort((a, b) => a - b);
    assert.deepEqual(codigosStatus, [200, 400, 400, 400, 400, 400]);

    // Corrida repetida entre parear e revogar para comprovar ausência de deadlock (40P01).
    for (let rodada = 0; rodada < 5; rodada++) {
      const p = await administrarLeitor(admin, 'parear', 1);
      const [resParear, resRevogar] = await Promise.all([
        app.inject({ method: 'POST', url: '/porta/parear', headers: hdrParear, payload: { codigo: p.codigo } }),
        administrarLeitor(admin, 'revogar', 1),
      ]);
      assert.equal(resRevogar.leitorId, 1);
      assert.ok([200, 400].includes(resParear.statusCode), `Status inesperado na corrida parear/revogar: ${resParear.statusCode}`);
    }
  }
});
