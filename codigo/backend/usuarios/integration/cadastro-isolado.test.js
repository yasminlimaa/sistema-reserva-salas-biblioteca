import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { buildApp } from '../app.js';

test('cadastro e autenticação em PostgreSQL isolado', { skip: process.env.TESTE_PG_ISOLADO !== 'true' }, async (t) => {
  const pool = new pg.Pool({ host: '127.0.0.1', port: 55432, user: 'usuario_teste', database: 'biblioteca_teste', max: 2 });
  const app = buildApp({ pool, directory: { matchDemoToken: () => null }, deployMode: true, publicRegistration: true });
  t.after(async () => { await app.close(); await pool.end(); });
  await pool.query(await readFile(new URL('../migrations/001_criar_usuarios.sql', import.meta.url), 'utf8'));
  const payload = { nome: 'Pessoa Ficticia', matricula: '2026999001', unidade: 'Curso ficticio', email: 'ficticio.teste@discente.ufma.br', senha: 'senhaFicticia123' };
  for (const perfil of ['funcionario', 'administrador']) {
    const res = await app.inject({ method: 'POST', url: '/auth/cadastro', payload: { ...payload, perfil } });
    assert.ok([400, 403].includes(res.statusCode));
  }
  const created = await app.inject({ method: 'POST', url: '/auth/cadastro', payload });
  assert.equal(created.statusCode, 201);
  const { usuario, token } = created.json();
  assert.equal(usuario.perfil, 'discente');
  const saved = await pool.query('SELECT perfil, senha_hash, ativo FROM usuarios.usuarios WHERE usuario_id=$1', [usuario.id]);
  assert.equal(saved.rows[0].ativo, true);
  assert.match(saved.rows[0].senha_hash, /^scrypt\$/);
  assert.equal((await app.inject({ method: 'GET', url: '/auth/me', headers: { authorization: `Bearer ${token}` } })).statusCode, 200);
  const login = await app.inject({ method: 'POST', url: '/auth/login', payload: { email: payload.email, senha: payload.senha } });
  assert.equal(login.statusCode, 200);
  for (const duplicate of [{ ...payload, matricula: '2026999002' }, { ...payload, email: 'outro.teste@discente.ufma.br' }]) {
    assert.equal((await app.inject({ method: 'POST', url: '/auth/cadastro', payload: duplicate })).statusCode, 409);
  }
  const count = await pool.query('SELECT count(*)::int AS total FROM usuarios.usuarios');
  assert.equal(count.rows[0].total, 1);
});
