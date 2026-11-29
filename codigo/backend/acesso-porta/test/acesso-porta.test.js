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
const auth = { authorization: `Bearer ${employee}` };
function setup() {
  let clock = base;
  let atual = reserva;
  const requests = [];
  const app = buildApp({ signingSecret: secret, serviceToken: employee, now: () => new Date(clock),
    acionarPorta: async () => ({ acionado: true, modo: 'simulado', em: new Date(clock).toISOString() }),
    fetchImpl: async (url, opts) => {
      requests.push({ url, auth: opts.headers.authorization });
      const u = new URL(url);
      if (u.pathname === `/reservas/${id}`) return new Response(JSON.stringify(atual), { status: opts.headers.authorization === 'Bearer participante' ? 200 : 403 });
      if (u.pathname === '/reservas') return new Response(JSON.stringify({ reservas: [atual] }), { status: 200 });
      if (u.pathname === `/salas/${sala}`) return new Response(JSON.stringify({ sala_id: sala, nome: 'Sala' }), { status: 200 });
      return new Response('{}', { status: 401 });
    },
  });
  return { app, requests, setClock: (x) => { clock = x; }, setReserva: (x) => { atual = x; } };
}
const issue = (app, token = 'participante') => app.inject({ method: 'POST', url: `/porta/reservas/${id}/qrcode`, headers: { authorization: `Bearer ${token}` } });
const validate = (app, qrConteudo, salaId = sala) => app.inject({ method: 'POST', url: '/porta/validar-qr', payload: { qrConteudo, salaId, reservaIdEsperada: id } });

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

test('Chaves associa apenas a reserva lida, não outra da mesma sala', () => {
  const leitura = { reservaId: id, salaId: sala };
  assert.equal(obterLeituraQrParaItem({ reservaId: id, salaId: sala }, [leitura]), leitura);
  assert.equal(obterLeituraQrParaItem({ reservaId: 'outra', salaId: sala }, [leitura]), null);
});
