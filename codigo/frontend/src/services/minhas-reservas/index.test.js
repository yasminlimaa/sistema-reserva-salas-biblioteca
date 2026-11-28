import assert from 'node:assert/strict'
import test from 'node:test'
import { criarProvedorMinhasReservas } from './index.js'
import { criarReserva } from '../api/reservas.js'

const token = 'token-em-memoria'
const reserva = { id: 'r1', salaId: 's1', responsavelId: 'u1', participantes: [{ id: 'u1' }, { id: 'u2' }, { id: 'u3' }], inicio: '2070-01-02T00:30:00', fim: '2070-01-02T01:30:00', status: 'confirmada' }

test('preserva o provedor mock', async () => {
  const provider = criarProvedorMinhasReservas('mock')
  assert.equal(provider.nome, 'mock')
  assert.deepEqual(await provider.listar({ usuario: { id: 'inexistente' } }), [])
})

test('modo API pagina, enriquece sala e encaminha Bearer', async () => {
  const chamadas = []
  const provider = criarProvedorMinhasReservas('api', {
    async listarReservas(opcoes) { chamadas.push(['reservas', opcoes]); return { reservas: opcoes.offset ? [] : [reserva] } },
    async listarSalas(opcoes) { chamadas.push(['salas', opcoes]); return { salas: opcoes.offset ? [] : opcoes.ativa ? [{ id: 's1', nome: 'Sala Real' }] : [] } },
  })
  const lista = await provider.listar({ token })
  assert.equal(lista[0].salaNome, 'Sala Real')
  assert.equal(lista[0].participantes.length, 3)
  assert.ok(chamadas.every(([, opcoes]) => opcoes.token === token))
})

test('cancelamento API usa UUID e token, e nao usa mock', async () => {
  let opcoes
  const provider = criarProvedorMinhasReservas('api', { cancelarReserva: async (entrada) => { opcoes = entrada; return { ...reserva, status: 'cancelada' } } })
  const cancelada = await provider.cancelar({ token, reservaId: 'r1' })
  assert.equal(cancelada.status, 'cancelada')
  assert.equal(opcoes.reservaId, 'r1')
  assert.equal(opcoes.token, token)
})

test('modo API recusa sessao ausente sem fallback', async () => {
  const provider = criarProvedorMinhasReservas('api')
  await assert.rejects(provider.listar({}), /sessao autenticada/i)
  assert.throws(() => provider.cancelar({ reservaId: 'r1' }), /sessao autenticada/i)
})

test('resumo relê criação e cancelamento pela API sem consultar localStorage', async (t) => {
  const fetchOriginal = globalThis.fetch
  const storageOriginal = globalThis.localStorage
  let registro = null
  const chamadas = []
  globalThis.localStorage = { getItem() { throw new Error('Modo API não deve ler mock') } }
  globalThis.fetch = async (url, opcoes) => {
    chamadas.push({ url: String(url), opcoes })
    if (String(url).startsWith('/api/salas/')) {
      return Response.json({ salas: [{ sala_id: 's1', nome: 'Sala Persistida', ativa: true }] })
    }
    if (opcoes.method === 'POST' && String(url).endsWith('/cancelamento')) {
      registro = { ...registro, status: 'cancelada' }
      return Response.json(registro)
    }
    if (opcoes.method === 'POST') {
      registro = { ...JSON.parse(opcoes.body), reserva_id: 'r-api', responsavel_id: 'u1', status: 'confirmada' }
      return Response.json(registro, { status: 201 })
    }
    return Response.json({ reservas: registro ? [registro] : [] })
  }
  t.after(() => { globalThis.fetch = fetchOriginal; globalThis.localStorage = storageOriginal })
  const provider = criarProvedorMinhasReservas('api')
  await criarReserva({ token, salaId: 's1', data: '2070-01-02', inicio: '15:00', fim: '16:00', participanteIds: ['u1', 'u2', 'u3'] })
  const controller = new AbortController()
  const lista = await provider.listar({ token, sinal: controller.signal })
  assert.equal(lista[0].id, 'r-api')
  assert.equal(lista[0].salaNome, 'Sala Persistida')
  assert.equal(lista[0].inicio, '2070-01-02T15:00:00')
  assert.equal(lista[0].status, 'confirmada')
  await provider.cancelar({ token, reservaId: lista[0].id })
  assert.equal((await provider.listar({ token }))[0].status, 'cancelada')
  assert.ok(chamadas.every(({ opcoes }) => opcoes.headers.Authorization === `Bearer ${token}`))
  assert.ok(chamadas.filter(({ opcoes }) => opcoes.method === 'GET').slice(0, 3)
    .every(({ opcoes }) => opcoes.signal === controller.signal))
})

test('resumo propaga falha HTTP sem convertê-la em lista vazia', async (t) => {
  const fetchOriginal = globalThis.fetch
  globalThis.fetch = async () => Response.json({ mensagem: 'Serviço indisponível.' }, { status: 503 })
  t.after(() => { globalThis.fetch = fetchOriginal })
  await assert.rejects(criarProvedorMinhasReservas('api').listar({ token }),
    (erro) => erro.status === 503 && erro.message === 'Serviço indisponível.')
})

test('gestão envia data e sessão do funcionário e preserva recusa de cancelamento', async (t) => {
  const fetchOriginal = globalThis.fetch
  const chamadas = []
  globalThis.fetch = async (url, opcoes) => {
    chamadas.push({ url: String(url), opcoes })
    if (String(url).includes('/cancelamento')) {
      if (opcoes.headers.Authorization !== 'Bearer sessao-funcionario') {
        return Response.json({ mensagem: 'Cancelamento não autorizado.' }, { status: 403 })
      }
      return Response.json({ reserva_id: 'r1', sala_id: 's1', responsavel_id: 'outro-discente',
        participante_ids: ['outro-discente'], inicio: '2070-01-02T18:00:00Z', fim: '2070-01-02T19:00:00Z', status: 'cancelada' })
    }
    return Response.json(String(url).startsWith('/api/salas') ? { salas: [] } : { reservas: [] })
  }
  t.after(() => { globalThis.fetch = fetchOriginal })
  const provider = criarProvedorMinhasReservas('api')
  await provider.listar({ token: 'sessao-funcionario', data: '2070-01-02' })
  assert.equal(new URL(chamadas[0].url, 'http://localhost').searchParams.get('data'), '2070-01-02')
  const resultado = await provider.cancelar({ token: 'sessao-funcionario', reservaId: 'r1' })
  assert.equal(resultado.status, 'cancelada')
  assert.equal(resultado.responsavelId, 'outro-discente')
  await assert.rejects(provider.cancelar({ token: 'sessao-discente', reservaId: 'r1', usuario: { perfil: 'funcionario' } }),
    (erro) => erro.status === 403)
  assert.equal(chamadas.at(-1).opcoes.headers.Authorization, 'Bearer sessao-discente')
  assert.equal(chamadas.at(-1).opcoes.body, undefined)
})
