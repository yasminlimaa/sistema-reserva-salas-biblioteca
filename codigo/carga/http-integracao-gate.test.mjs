import test from 'node:test';
import assert from 'node:assert/strict';
import { makeFixture } from './fixtures-http-integracao.mjs';
import { createSupervisorGate } from './http-integracao-gate.mjs';

test('gate só encaminha GET autorizado para fixture e revoga no encerramento', async () => {
  const fixture = makeFixture();
  let active = true, forwarded = 0, clock = 0;
  const gate = createSupervisorGate({ fixture, now: () => clock, assertLive: () => { if (!active) throw new Error('encerrado'); }, fetchImpl: async (url, options) => {
    forwarded++; assert.ok(url.startsWith('http://127.0.0.1:3001/disponibilidade?'));
    assert.equal(options.headers.authorization, `Bearer ${fixture.token}`);
    return { status: 200, text: async () => '{"disponivel":true}' };
  } });
  const port = await gate.listen();
  const query = new URLSearchParams({ sala_id: fixture.rooms[0].id, inicio: fixture.inicio, fim: fixture.fim });
  const url = `http://127.0.0.1:${port}/disponibilidade?${query}`;
  try {
    assert.equal((await fetch(url)).status, 403);
    assert.equal((await fetch(url, { headers: { 'x-carga-capability': gate.capability } })).status, 403);
    gate.arm({ durationMs: 180000, maxRequests: 303 });
    assert.throws(() => gate.arm({ durationMs: 180000, maxRequests: 303 }));
    assert.equal((await fetch(url, { method: 'POST', headers: { 'x-carga-capability': gate.capability } })).status, 403);
    assert.equal((await fetch(url.replace(fixture.rooms[0].id, '00000000-0000-4000-8000-000000000000'), { headers: { 'x-carga-capability': gate.capability } })).status, 403);
    assert.equal((await fetch(url, { headers: { 'x-carga-capability': gate.capability } })).status, 200);
    clock = 180000;
    assert.equal((await fetch(url, { headers: { 'x-carga-capability': gate.capability } })).status, 403);
    clock = 0;
    active = false;
    assert.equal((await fetch(url, { headers: { 'x-carga-capability': gate.capability } })).status, 403);
    assert.equal(forwarded, 1);
  } finally { await gate.revoke(); }
  await assert.rejects(fetch(url, { headers: { 'x-carga-capability': gate.capability } }));
});
