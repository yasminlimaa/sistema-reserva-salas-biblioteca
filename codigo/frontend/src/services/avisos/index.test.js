import assert from 'node:assert/strict'
import test from 'node:test'
import { criarProvedorAvisos } from './index.js'

test('consulta avisos e contador com sessão e fuso; leitura não envia JSON vazio', async (t) => {
  const original = globalThis.fetch
  const chamadas = []
  globalThis.fetch = async (url, opcoes) => {
    chamadas.push({ url: String(url), opcoes })
    if (String(url).includes('/contagem')) return Response.json({ nao_lidos: 4 })
    if (opcoes.method === 'POST') return Response.json({ id: 'aviso', lido: true })
    return Response.json({ avisos: [{ id: 'aviso', texto: 'Confirmada', criadoEm: '2030-11-20T18:30:00Z', lido: false }] })
  }
  t.after(() => { globalThis.fetch = original })
  const provider = criarProvedorAvisos('api')
  const controller = new AbortController()
  const resultado = await provider.consultar({ token: 'sessao', sinal: controller.signal })
  assert.equal(resultado.naoLidos, 4)
  assert.equal(resultado.avisos[0].criadoEm, '2030-11-20T15:30:00')
  assert.equal(new URL(chamadas[0].url, 'http://localhost').searchParams.get('limite'), '3')
  assert.ok(chamadas.every(({ opcoes }) => opcoes.signal === controller.signal))
  await provider.marcarLido({ token: 'sessao', id: 'aviso' })
  assert.equal(chamadas.at(-1).opcoes.body, undefined)
  assert.ok(chamadas.every(({ opcoes }) => opcoes.headers.Authorization === 'Bearer sessao'))
})

test('falhas e acesso recusado não viram lista vazia ou fallback mock', async (t) => {
  const original = globalThis.fetch
  t.after(() => { globalThis.fetch = original })
  const provider = criarProvedorAvisos('api')
  await assert.rejects(provider.consultar({}), /Entre novamente/)
  for (const status of [401, 403, 503]) {
    globalThis.fetch = async () => Response.json({ mensagem: 'Recusado' }, { status })
    await assert.rejects(provider.consultar({ token: 'sessao' }), e => e.status === status)
    await assert.rejects(provider.marcarLido({ token: 'sessao', id: 'outro' }), e => e.status === status)
  }
})

test('listagem completa pagina avisos lidos e não lidos sem alterar consulta recente', async (t) => {
  const original = globalThis.fetch
  t.after(() => { globalThis.fetch = original })
  const chamadas = []
  globalThis.fetch = async (url, opcoes) => {
    chamadas.push({ url: String(url), opcoes })
    return Response.json({ avisos: [
      { id: 'a', texto: 'Um', criadoEm: '2030-11-20T18:30:00Z', lido: false },
      { id: 'b', texto: 'Dois', criadoEm: '2030-11-20T19:30:00Z', lido: true },
    ], limite: 20, offset: 20 })
  }
  const provider = criarProvedorAvisos('api')
  const resultado = await provider.listarPagina({ token: 'sessao', limite: 20, offset: 20 })
  const query = new URL(chamadas[0].url, 'http://localhost').searchParams
  assert.equal(query.get('limite'), '20')
  assert.equal(query.get('offset'), '20')
  assert.equal(query.has('nao_lidos'), false)
  assert.deepEqual(resultado.avisos.map(a => a.lido), [false, true])
  assert.equal(resultado.avisos[0].criadoEm, '2030-11-20T15:30:00')
  assert.equal(chamadas[0].opcoes.headers.Authorization, 'Bearer sessao')
  await assert.rejects(provider.listarPagina({}), /Entre novamente/)
  globalThis.fetch = async () => Response.json({ mensagem: 'Recusado' }, { status: 503 })
  await assert.rejects(provider.listarPagina({ token: 'sessao' }), e => e.status === 503)
})
