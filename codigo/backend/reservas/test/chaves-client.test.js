import assert from 'node:assert/strict';
import test from 'node:test';
import { createChavesClient } from '../chaves-client.js';
import { createRepository } from '../repository.js';

test('coordenação usa credencial exclusiva e recusa rede/resposta inválida', async () => {
  const env = { CHAVES_API_URL: 'http://chaves/', CHAVES_SERVICE_TOKEN: 'segredo-backend-'.repeat(4) };
  let answer = () => Response.json({ reserva_id: 'r1', retirada_bloqueada: true });
  const client = createChavesClient(env, { fetchImpl: async (url, options) => {
    assert.equal(url, 'http://chaves/interno/reservas/r1/bloqueio-cancelamento');
    assert.equal(options.headers.authorization, `Bearer ${env.CHAVES_SERVICE_TOKEN}`);
    assert.equal(options.body, undefined);
    assert.ok(options.signal instanceof AbortSignal);
    return answer();
  } });
  await client.blockCancellation('r1');
  for (const status of [401, 409, 500]) {
    answer = () => Response.json({}, { status });
    await assert.rejects(client.blockCancellation('r1'), e => e.statusCode === (status === 409 ? 409 : 503));
  }
  for (const result of [null, { reserva_id: 'outro', retirada_bloqueada: true }, { reserva_id: 'r1' }]) {
    answer = () => Response.json(result);
    await assert.rejects(client.blockCancellation('r1'), e => e.statusCode === 503);
  }
  answer = () => { throw new Error('OFFLINE'); };
  await assert.rejects(client.blockCancellation('r1'), e => e.statusCode === 503);
  await assert.rejects(createChavesClient({}).blockCancellation('r1'), e => e.statusCode === 503);
});

test('cancelamento valida responsável antes de pedir bloqueio; falta de coordenação falha fechada', async () => {
  let blocks = 0;
  const previous = { reserva_id: 'r1', responsavel_id: 'dono', status: 'confirmada' };
  const repo = createRepository({ async connect() { return {
    release() {}, async query(sql) { return { rows: sql.includes('SELECT r.*') ? [previous] : [] }; },
  }; } });
  await assert.rejects(repo.cancel('r1', { id: 'outro', perfil: 'discente' }, 'c', async () => { blocks++; }), e => e.statusCode === 403);
  assert.equal(blocks, 0);
  await assert.rejects(repo.cancel('r1', { id: 'dono', perfil: 'discente' }, 'c'), e => e.statusCode === 503);
});
