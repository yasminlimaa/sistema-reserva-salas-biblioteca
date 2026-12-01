import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { provisionarFuncionario } from '../provisionar-funcionario.js';
import { buildApp as usuariosApp } from '../app.js';
import { buildApp as portaApp } from '../../acesso-porta/app.js';

test('provisionamento e sessão de funcionário em banco isolado', { skip: process.env.TESTE_PG_ISOLADO !== 'true' }, async t => {
  const pool = new pg.Pool({ host: '127.0.0.1', port: 55432, user: 'usuarios_teste_login', database: 'biblioteca_teste', max: 2 });
  const usuarios = usuariosApp({ pool, directory: { matchDemoToken: () => null }, deployMode: true, publicRegistration: true });
  const porta = portaApp({ deployMode: true, signingSecret: 's'.repeat(64), portaTerminalToken: 't'.repeat(64), portaSalasToken: 'a'.repeat(64), portaReservasToken: 'r'.repeat(64), usuariosApiUrl: 'http://usuarios.local', fetchImpl: async (url, options) => {
    const route = new URL(url).pathname;
    if (route === '/auth/me') { const result = await usuarios.inject({ method: 'GET', url: route, headers: options.headers }); return { status: result.statusCode, ok: result.statusCode === 200, json: async () => result.json() }; }
    return { status: 503, ok: false, json: async () => ({}) };
  } });
  t.after(async () => { await porta.close(); await usuarios.close(); await pool.end(); });
  const n = randomBytes(3).readUIntBE(0, 3) % 9000000 + 1000000;
  const input = { nome: 'Funcionario Ficticio', email: `teste${n}@ufma.br`, matricula: String(n), unidade: 'Teste', senha: 'senhaExclusivaTeste123' };
  await provisionarFuncionario(pool, input);
  await assert.rejects(provisionarFuncionario(pool, input), /EMAIL_OU_MATRICULA_DUPLICADOS/);
  await assert.rejects(provisionarFuncionario(pool, { ...input, matricula: '123' }), /DADOS_INVALIDOS/);
  const login = await usuarios.inject({ method: 'POST', url: '/auth/login', payload: { email: input.email, senha: input.senha, perfil: 'funcionario' } });
  assert.equal(login.statusCode, 200);
  const headers = { authorization: `Bearer ${login.json().token}` };
  assert.equal((await porta.inject({ url: '/porta/leituras-qr', headers })).statusCode, 200);
  assert.equal((await usuarios.inject({ method: 'POST', url: '/auth/logout', headers })).statusCode, 204);
  assert.equal((await porta.inject({ url: '/porta/leituras-qr', headers })).statusCode, 401);
  const student = { nome: 'Discente Ficticio', email: `discente${n}@discente.ufma.br`, matricula: `20${n}0`, unidade: 'Teste', senha: input.senha };
  const created = await usuarios.inject({ method: 'POST', url: '/auth/cadastro', payload: student });
  assert.equal(created.statusCode, 201);
  const studentHeaders = { authorization: `Bearer ${created.json().token}` };
  assert.equal((await porta.inject({ url: '/porta/leituras-qr', headers: studentHeaders })).statusCode, 403);
});
