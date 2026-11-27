import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { makeFixture } from './fixtures-http-integracao.mjs';
import { prepareK6Run } from './k6-supervisionado.mjs';

test('valida três GETs antes de iniciar k6, sem expor capacidade na linha de comando', async () => {
  const fixture = makeFixture(), capability = 'a'.repeat(64);
  let armed, probes = 0, spawned;
  const gate = { capability, arm: value => { armed = value; } };
  const fake = new EventEmitter(); fake.stderr = new PassThrough();
  const run = await prepareK6Run({ gate, port: 50001, fixture, assertLive() {}, hostEnv: { K6_BIN: 'k6.exe', PATH: 'local', DATABASE_URL: 'segredo' },
    fetchImpl: async (url, opts) => { probes++; assert.equal(opts.headers['x-carga-capability'], capability); return { ok: true, json: async () => ({ sala_id: new URL(url).searchParams.get('sala_id'), disponivel: true }) }; },
    spawnImpl: (program, args, options) => { spawned = { program, args, options }; return fake; } });
  assert.deepEqual(armed, { durationMs: 180000, maxRequests: 308 });
  assert.equal(probes, 3);
  assert.equal(spawned.program, 'k6.exe');
  assert.ok(!JSON.stringify(spawned.args).includes(capability));
  assert.equal(spawned.options.env.GATE_CAPABILITY, capability);
  assert.equal(spawned.options.env.DATABASE_URL, undefined);
  assert.ok(!JSON.stringify(spawned.options.env).includes(fixture.token));
  fake.emit('exit', 0, null);
  assert.equal((await run.completion).ok, true);
});

test('preverificação recusada não inicia k6', async () => {
  let started = false;
  await assert.rejects(prepareK6Run({ gate: { capability: 'x', arm() {} }, port: 50001, fixture: makeFixture(), assertLive() {},
    fetchImpl: async () => ({ ok: false }), spawnImpl: () => { started = true; } }), /PREVERIFICACAO_GATE_FALHOU/);
  assert.equal(started, false);
});
