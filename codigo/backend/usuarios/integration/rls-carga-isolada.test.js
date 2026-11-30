import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { performance } from 'node:perf_hooks';
import { buildApp } from '../app.js';

test('role restrita, isolamento via API e 50 cadastros', { skip: process.env.TESTE_PG_ISOLADO !== 'true', timeout: 120000 }, async (t) => {
  const pool = new pg.Pool({ host: '127.0.0.1', port: 55432, user: 'usuarios_teste_login', database: 'biblioteca_teste', max: 2 });
  const app = buildApp({ pool, directory: { matchDemoToken: () => null }, deployMode: true, publicRegistration: true });
  t.after(async () => { await app.close(); await pool.end(); });
  const flags = await pool.query("SELECT current_user, (SELECT relrowsecurity FROM pg_class WHERE oid='usuarios.usuarios'::regclass) AS rls");
  assert.equal(flags.rows[0].current_user, 'usuarios_teste_login');
  assert.equal(flags.rows[0].rls, true);
  const cpu = process.cpuUsage(); const start = performance.now(); const initialMemory = process.memoryUsage().rss;
  const outcomes = await Promise.all(Array.from({ length: 50 }, async (_, i) => {
    const payload = { nome: `Pessoa Ficticia ${i}`, matricula: String(2026880000 + i), unidade: 'Curso ficticio', email: `carga${i}@discente.ufma.br`, senha: 'senhaFicticia123' };
    const began = performance.now();
    const response = await app.inject({ method: 'POST', url: '/auth/cadastro', payload });
    return { status: response.statusCode, body: response.json(), ms: performance.now() - began };
  }));
  const duration = performance.now() - start; const usage = process.cpuUsage(cpu);
  const failures = outcomes.filter(x => x.status !== 201);
  console.log(JSON.stringify({ requests: outcomes.length, status429: outcomes.filter(x => x.status === 429).length, failures: failures.length, durationMs: Math.round(duration), maxMs: Math.round(Math.max(...outcomes.map(x => x.ms))), cpuMs: Math.round((usage.user + usage.system) / 1000), rssDeltaBytes: process.memoryUsage().rss - initialMemory }));
  assert.deepEqual(failures.map(x => x.status), []);
  const a = outcomes[0].body; const b = outcomes[1].body;
  const headers = { authorization: `Bearer ${a.token}` };
  assert.equal((await app.inject({ method: 'GET', url: '/auth/me', headers })).json().id, a.usuario.id);
  assert.equal((await app.inject({ method: 'GET', url: `/usuarios/${a.usuario.id}`, headers })).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: `/usuarios/${b.usuario.id}`, headers })).statusCode, 403);
  assert.equal((await app.inject({ method: 'PATCH', url: '/auth/me', headers, payload: { nome: 'Pessoa Ficticia Atualizada' } })).statusCode, 200);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM usuarios.usuarios WHERE email LIKE 'carga%@discente.ufma.br'")).rows[0].n, 50);
});
