import test from 'node:test';
import assert from 'node:assert/strict';
import { gerarSegredo, hashSegredo, criarRepositorioDispositivos } from '../dispositivos.js';

test('credenciais aleatórias têm formato esperado e somente seu hash é consultado', async () => {
  const segredo = gerarSegredo();
  assert.match(segredo, /^[A-Za-z0-9_-]{43}$/);
  let parametro;
  const repositorio = criarRepositorioDispositivos({ query: async (_sql, values) => { parametro = values[0]; return { rows: [{ leitor_id: 1 }] }; } });
  assert.equal((await repositorio.identificar(segredo)).leitor_id, 1);
  assert.equal(parametro, hashSegredo(segredo));
  assert.notEqual(parametro, segredo);
  assert.equal(await repositorio.identificar('invalido'), null);
});
