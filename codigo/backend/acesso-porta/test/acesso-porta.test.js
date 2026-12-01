import assert from 'node:assert/strict';
import test from 'node:test';
import { buildApp } from '../app.js';
import { assinarQr, interpretarQrCode, avaliarAcessoReserva } from '../domain.js';
import { obterLeituraQrParaItem } from '../../../frontend/src/services/chaves/qrAcesso.js';

const secret = 'segredo-ficticio-exclusivo-para-teste-12345';
const employee = 'funcionario-ficticio-exclusivo-para-testes';
const sala = '20000000-0000-4000-8000-000000000001';
const outro = '20000000-0000-4000-8000-000000000002';
const id = '30000000-0000-4000-8000-000000000001';
const base = Date.parse('2030-01-15T01:30:00Z');
const reserva = { reserva_id: id, sala_id: sala, status: 'confirmada', inicio: '2030-01-15T01:40:00Z', fim: '2030-01-15T02:40:00Z' };
const authFor = (salaId = sala) => ({ authorization: `Bearer ${employee}`, cookie: `__Host-porta_dispositivo=${salaId}` });
const auth = authFor();
function setup() {
  let clock = base;
  let atual = reserva;
  const requests = [];
  const app = buildApp({ signingSecret: secret, serviceToken: employee, now: () => new Date(clock),
    deviceRepository: { identificar: async (valor) => ({ sala_id: valor }) },
    acionarPorta: async () => ({ acionado: true, modo: 'simulado', em: new Date(clock).toISOString() }),
    fetchImpl: async (url, opts) => {
      requests.push({ url, auth: opts.headers.authorization });
      const u = new URL(url);
      if (u.pathname === '/auth/me') return new Response(JSON.stringify({ perfil: 'funcionario', ativo: true }), { status: opts.headers.authorization === `Bearer ${employee}` ? 200 : 401 });
      if (u.pathname === `/reservas/${id}`) return new Response(JSON.stringify(atual), { status: opts.headers.authorization === 'Bearer participante' ? 200 : 403 });
      if (u.pathname === '/reservas') return new Response(JSON.stringify({ reservas: [atual] }), { status: 200 });
      const salaConsultada = u.pathname.slice('/salas/'.length);
      if (u.pathname.startsWith('/salas/') && [sala, outro, '20000000-0000-4000-8000-000000000003'].includes(salaConsultada)) return new Response(JSON.stringify({ sala_id: salaConsultada, nome: 'Sala' }), { status: 200 });
      return new Response('{}', { status: 401 });
    },
  });
  return { app, requests, setClock: (x) => { clock = x; }, setReserva: (x) => { atual = x; } };
}
const issue = (app, token = 'participante') => app.inject({ method: 'POST', url: `/porta/reservas/${id}/qrcode`, headers: { authorization: `Bearer ${token}` } });
const validate = (app, qrConteudo, salaId = sala) => app.inject({ method: 'POST', url: '/porta/validar-qr', headers: authFor(salaId), payload: { qrConteudo, reservaIdEsperada: id } });

test('assinatura autêntica, adulteração e expiração', () => {
  const qr = assinarQr(id, sala, secret, base);
  assert.equal(interpretarQrCode(qr, secret, base).ok, true);
  const [payload, sig] = qr.split('.');
  assert.equal(interpretarQrCode(`${payload}.${sig[0] === 'A' ? 'B' : 'A'}${sig.slice(1)}`, secret, base).ok, false);
  assert.equal(interpretarQrCode(qr, secret, base + 300000).ok, false);
  assert.equal(avaliarAcessoReserva({ reserva, salaIdEsperada: sala, agoraMs: Date.parse(reserva.inicio) - 900000 }).permitido, true);
  assert.equal(avaliarAcessoReserva({ reserva, salaIdEsperada: sala, agoraMs: Date.parse(reserva.fim) }).permitido, false);
});

test('emissão usa autorização da reserva; consultas são restritas', async t => {
  const { app, requests } = setup(); t.after(() => app.close());
  assert.equal((await app.inject({ method: 'POST', url: `/porta/reservas/${id}/qrcode` })).statusCode, 401);
  assert.equal((await issue(app, 'estranho')).statusCode, 403);
  assert.equal((await app.inject({ url: `/porta/${sala}/dia` })).statusCode, 401);
  assert.equal((await app.inject({ url: '/porta/leituras-qr' })).statusCode, 401);
  const issued = await issue(app); assert.equal(issued.statusCode, 200);
  assert.ok(requests.some(r => new URL(r.url).pathname === `/reservas/${id}` && r.auth === 'Bearer participante'));
  assert.equal((await validate(app, issued.json().qrConteudo, outro)).statusCode, 403);
  assert.equal((await validate(app, issued.json().qrConteudo)).statusCode, 200);
  assert.equal((await validate(app, issued.json().qrConteudo)).statusCode, 409);
});

test('data de agenda e leitura respeita Fortaleza na virada UTC', async t => {
  const { app, requests } = setup(); t.after(() => app.close());
  const agenda = await app.inject({ url: `/porta/${sala}/dia`, headers: auth });
  assert.equal(agenda.statusCode, 200); assert.equal(agenda.json().data, '2030-01-14');
  assert.ok(requests.some(r => new URL(r.url).searchParams.get('data') === '2030-01-14'));
  const qr = (await issue(app)).json().qrConteudo;
  assert.equal((await validate(app, qr)).statusCode, 200);
  const reads = await app.inject({ url: '/porta/leituras-qr?data=2030-01-14', headers: auth });
  assert.equal(reads.json().leituras[0].reservaId, id);
  assert.equal((await app.inject({ url: '/porta/leituras-qr?data=2030-01-15', headers: auth })).json().leituras.length, 0);
});

test('reserva cancelada e horário fora da janela são recusados', async t => {
  const { app, setClock, setReserva } = setup(); t.after(() => app.close());
  const qr = (await issue(app)).json().qrConteudo;
  setReserva({ ...reserva, status: 'cancelada' }); assert.equal((await validate(app, qr)).statusCode, 403);
  setReserva(reserva); setClock(base - 3600000); assert.equal((await validate(app, qr)).statusCode, 403);
});

test('API recusa assinatura adulterada e token expirado', async t => {
  const { app, setClock } = setup(); t.after(() => app.close());
  const qr = (await issue(app)).json().qrConteudo;
  const [body, sig] = qr.split('.');
  assert.equal((await validate(app, `${body}.${sig[0] === 'A' ? 'B' : 'A'}${sig.slice(1)}`)).statusCode, 400);
  setClock(base + 300000);
  assert.equal((await validate(app, qr)).statusCode, 400);
});

test('cada leitor aceita somente QR Code da sua própria sala', async t => {
  const { app, setReserva } = setup(); t.after(() => app.close());
  const salas = [
    '20000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000002',
    '20000000-0000-4000-8000-000000000003',
  ];

  for (const [indice, salaDoLeitor] of salas.entries()) {
    const reservaDaSala = {
      reserva_id: `30000000-0000-4000-8000-${String(indice + 1).padStart(12, '0')}`,
      sala_id: salaDoLeitor,
      status: 'confirmada', inicio: reserva.inicio, fim: reserva.fim,
    };
    setReserva(reservaDaSala);
    const agenda = await app.inject({ url: `/porta/${salaDoLeitor}/dia?data=2030-01-14`, headers: authFor(salaDoLeitor) });
    assert.equal(agenda.statusCode, 200, `Leitor ${indice + 1} deve carregar a agenda da sua sala`);
    assert.equal(agenda.json().sala.sala_id, salaDoLeitor);
    assert.deepEqual(agenda.json().reservas.map((item) => item.sala_id), [salaDoLeitor]);
    const qrDaSala = assinarQr(reservaDaSala.reserva_id, salaDoLeitor, secret, base);
    const aceita = await app.inject({ method: 'POST', url: '/porta/validar-qr', headers: authFor(salaDoLeitor), payload: {
      qrConteudo: qrDaSala, salaId: salaDoLeitor, reservaIdEsperada: reservaDaSala.reserva_id,
    } });
    assert.equal(aceita.statusCode, 200, `Sala ${indice + 1} deve aceitar seu QR Code`);

    for (const outraSala of salas.filter((idSala) => idSala !== salaDoLeitor)) {
      const recusada = await app.inject({ method: 'POST', url: '/porta/validar-qr', headers: authFor(outraSala), payload: {
        qrConteudo: qrDaSala, salaId: outraSala, reservaIdEsperada: reservaDaSala.reserva_id,
      } });
      assert.equal(recusada.statusCode, 403, `Sala ${indice + 1} deve recusar QR de outra sala`);
    }
  }
});

test('agenda e validação bloqueiam sala inexistente', async t => {
  const { app } = setup(); t.after(() => app.close());
  const inexistente = '20000000-0000-4000-8000-000000000099';
  assert.equal((await app.inject({ url: `/porta/${inexistente}/dia`, headers: authFor(inexistente) })).statusCode, 404);
  const qr = assinarQr(id, inexistente, secret, base);
  const resposta = await app.inject({ method: 'POST', url: '/porta/validar-qr', headers: authFor(inexistente), payload: { qrConteudo: qr, salaId: inexistente, reservaIdEsperada: id } });
  assert.equal(resposta.statusCode, 400);
});

test('validação ignora identificação de sala enviada pelo cliente', async t => {
  const { app } = setup(); t.after(() => app.close());
  const qrConteudo = assinarQr(id, sala, secret, base);
  const resposta = await app.inject({ method: 'POST', url: '/porta/validar-qr', headers: authFor(outro), payload: { qrConteudo, salaId: sala, reservaIdEsperada: id } });
  assert.equal(resposta.statusCode, 403);
});

test('recusa QR cuja sala coincide com o leitor mas diverge da reserva', async t => {
  const { app, setReserva } = setup(); t.after(() => app.close());
  setReserva({ ...reserva, sala_id: outro });
  const qrConteudo = assinarQr(id, sala, secret, base);
  const resposta = await app.inject({ method: 'POST', url: '/porta/validar-qr', headers: auth, payload: { qrConteudo, salaId: sala, reservaIdEsperada: id } });
  assert.equal(resposta.statusCode, 403);
  assert.equal(resposta.json().liberado, false);
});

test('agenda descarta reservas de outras salas em resposta misturada', async t => {
  const salas = ['20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000003'];
  const misturadas = salas.map((sala_id, i) => ({ ...reserva, reserva_id: `${id.slice(0, -1)}${i + 1}`, sala_id }));
  const consultas = [];
  const app = buildApp({ signingSecret: secret, serviceToken: employee, now: () => new Date(base), deviceRepository: { identificar: async (valor) => ({ sala_id: valor }) }, fetchImpl: async (url) => {
    const u = new URL(url);
    if (u.pathname === '/auth/me') return Response.json({ perfil: 'funcionario', ativo: true });
    if (u.pathname === '/reservas') { consultas.push(u.searchParams.get('sala_id')); return Response.json({ reservas: misturadas }); }
    if (salas.some((s) => u.pathname === `/salas/${s}`)) return Response.json({ sala_id: u.pathname.split('/').pop(), nome: 'Sala' });
    return new Response('{}', { status: 404 });
  } });
  t.after(() => app.close());
  for (const salaId of salas) {
    const resposta = await app.inject({ url: `/porta/${salaId}/dia`, headers: authFor(salaId) });
    assert.equal(resposta.statusCode, 200);
    assert.deepEqual(resposta.json().reservas.map((r) => r.sala_id), [salaId]);
  }
  assert.deepEqual(consultas, salas);
});

test('Chaves associa apenas a reserva lida, não outra da mesma sala', () => {
  const leitura = { reservaId: id, salaId: sala };
  assert.equal(obterLeituraQrParaItem({ reservaId: id, salaId: sala }, [leitura]), leitura);
  assert.equal(obterLeituraQrParaItem({ reservaId: 'outra', salaId: sala }, [leitura]), null);
});
