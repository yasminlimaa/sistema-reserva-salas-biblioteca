import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { resolve } from 'node:path';
import { createPool } from '../db.js';
import { buildApp as buildChaves } from '../app.js';
import { buildApp as buildReservas } from '../../reservas/app.js';
import { createRepository } from '../../reservas/repository.js';
import { createDemoAdapter } from '../../reservas/demo.js';
import { createChavesClient } from '../../reservas/chaves-client.js';

// PostgreSQL real; chamadas entre as duas APIs passam por Fastify.inject, sem servidores externos.
test('cancelamento e retirada coordenados entre serviços', { timeout: 120000 }, async t => {
  const admin = createPool();
  const runtime = createPool({ ...process.env, ...parseEnv(await readFile('.env.app', 'utf8')) });
  const rEnv = parseEnv(await readFile('../reservas/.env.app', 'utf8'));
  if (rEnv.PG_CA_CERT_PATH) rEnv.PG_CA_CERT_PATH = resolve('../reservas', rEnv.PG_CA_CERT_PATH);
  const rPool = createPool({ ...process.env, ...rEnv });
  const secret = 'teste-coordenacao-servicos-'.repeat(3);
  const owner = '10000000-0000-4000-8000-000000000001';
  const actor = { id: owner, perfil: 'discente' };
  const employee = { id: '10000000-0000-4000-8000-000000000099', perfil: 'funcionario' };
  const ids = [];
  const repository = createRepository(rPool);
  const directory = createDemoAdapter({ DEMO_MODE: 'true', NODE_ENV: 'test', DEMO_TOKEN_DISCENTE_A: 'a'.repeat(64), DEMO_TOKEN_DISCENTE_D: 'd'.repeat(64), DEMO_TOKEN_FUNCIONARIO: 'f'.repeat(64) });
  let reservas;
  const chaves = buildChaves({ pool: runtime, serviceToken: secret, directory: {
    authenticate: async header => header === 'Bearer funcionario' ? employee : actor,
    async getReservation(id) {
      const response = await reservas.inject({ method: 'GET', url: `/reservas/${id}`, headers: { authorization: `Bearer ${'f'.repeat(64)}` } });
      assert.equal(response.statusCode, 200);
      return response.json();
    },
  } });
  const client = createChavesClient({ CHAVES_API_URL: 'http://chaves', CHAVES_SERVICE_TOKEN: secret }, { fetchImpl: async (url, options) => {
    const result = await chaves.inject({ method: 'POST', url: new URL(url).pathname, headers: options.headers });
    return new Response(result.body, { status: result.statusCode });
  } });
  reservas = buildReservas({ pool: rPool, directory: { ...directory, blockCancellation: client.blockCancellation } });
  const cancel = id => reservas.inject({ method: 'POST', url: `/reservas/${id}/cancelamento`, headers: { authorization: `Bearer ${'a'.repeat(64)}` } });
  const withdraw = id => chaves.inject({ method: 'POST', url: `/chaves/reservas/${id}/retirada`, headers: { authorization: 'Bearer funcionario' } });
  const giveBack = id => chaves.inject({ method: 'POST', url: `/chaves/reservas/${id}/devolucao`, headers: { authorization: 'Bearer funcionario' } });
  async function fixture() {
    const room = randomUUID();
    const start = new Date(Date.UTC(2085, 0, 1) + ids.length * 7200000);
    const r = await repository.create({ sala_id: room, inicio: start.toISOString(), fim: new Date(+start + 3600000).toISOString(), participante_ids: [owner, '10000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000003'] }, owner, randomUUID());
    ids.push(r.reserva_id);
    return r;
  }
  t.after(async () => {
    try {
      const c = await admin.connect();
      try {
        await c.query('BEGIN');
        for (const table of ['chaves.movimentacoes', 'chaves.entregas', 'chaves.bloqueios_cancelamento', 'reservas.outbox', 'reservas.reserva_participantes', 'reservas.reservas']) {
          await c.query(`DELETE FROM ${table} WHERE ${table === 'reservas.outbox' ? 'reservation_id' : 'reserva_id'} = ANY($1::uuid[])`, [ids]);
        }
        await c.query('COMMIT');
      } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    } finally { await Promise.all([chaves.close(), reservas.close()]); await Promise.all([admin.end(), runtime.end(), rPool.end()]); }
  });

  await t.test('retirada, inclusive atrasada, bloqueia cancelamento; devolução permite cancelar', async () => {
    const r = await fixture();
    assert.equal((await withdraw(r.reserva_id)).statusCode, 201);
    assert.equal((await cancel(r.reserva_id)).statusCode, 409);
    assert.equal((await repository.read(r.reserva_id)).status, 'confirmada');
    assert.equal((await giveBack(r.reserva_id)).statusCode, 200);
    assert.equal((await cancel(r.reserva_id)).statusCode, 200);
    assert.equal((await cancel(r.reserva_id)).statusCode, 200);
    assert.equal((await runtime.query('SELECT count(*)::int AS total FROM chaves.movimentacoes WHERE reserva_id=$1', [r.reserva_id])).rows[0].total, 2);
  });
  await t.test('cancelamento primeiro impede retirada com snapshot antigo', async () => {
    const r = await fixture();
    assert.equal((await cancel(r.reserva_id)).statusCode, 200);
    // A API normalmente consultaria a reserva cancelada. Simula GET anterior ao cancelamento.
    const { createRepository: keysRepository } = await import('../repository.js');
    await assert.rejects(keysRepository(runtime).withdraw({ reservation: r, actor: employee }), e => e.code === 'CANCELAMENTO_EM_ANDAMENTO');
  });
  await t.test('disputa simultânea tem apenas uma operação vencedora', async () => {
    for (let i = 0; i < 5; i++) {
      const r = await fixture();
      const pair = i % 2 ? await Promise.all([cancel(r.reserva_id), withdraw(r.reserva_id)]) : await Promise.all([withdraw(r.reserva_id), cancel(r.reserva_id)]);
      const winner = pair.filter(x => x.statusCode === 200 || x.statusCode === 201);
      assert.equal(winner.length, 1, pair.map(x => x.body).join('\n'));
      assert.ok(pair.some(x => [409, 422].includes(x.statusCode)));
      const status = (await repository.read(r.reserva_id)).status;
      const delivery = (await runtime.query('SELECT status FROM chaves.entregas WHERE reserva_id=$1', [r.reserva_id])).rows[0];
      assert.equal(status === 'cancelada' && delivery?.status === 'retirada', false);
      if (delivery?.status === 'retirada') { await giveBack(r.reserva_id); await cancel(r.reserva_id); }
    }
  });
  await t.test('perda de resposta após bloqueio é segura e retry conclui; endpoint interno recusa usuário', async () => {
    const r = await fixture();
    const lost = createChavesClient({ CHAVES_API_URL: 'http://chaves', CHAVES_SERVICE_TOKEN: secret }, { fetchImpl: async (url, options) => {
      await chaves.inject({ method: 'POST', url: new URL(url).pathname, headers: options.headers });
      throw new Error('RESPOSTA_PERDIDA');
    } });
    await assert.rejects(repository.cancel(r.reserva_id, actor, randomUUID(), lost.blockCancellation), e => e.statusCode === 503);
    assert.equal((await repository.read(r.reserva_id)).status, 'confirmada');
    assert.equal((await withdraw(r.reserva_id)).statusCode, 409);
    assert.equal((await cancel(r.reserva_id)).statusCode, 200);
    assert.equal((await chaves.inject({ method: 'POST', url: `/interno/reservas/${r.reserva_id}/bloqueio-cancelamento`, headers: { authorization: 'Bearer funcionario' } })).statusCode, 401);
    const fail = createChavesClient({}, {});
    const another = await fixture();
    await assert.rejects(repository.cancel(another.reserva_id, actor, randomUUID(), fail.blockCancellation), e => e.statusCode === 503);
    assert.equal((await repository.read(another.reserva_id)).status, 'confirmada');
    assert.equal((await withdraw(another.reserva_id)).statusCode, 201);
    await giveBack(another.reserva_id); await cancel(another.reserva_id);
  });
});
