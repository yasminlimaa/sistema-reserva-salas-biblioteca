import test from 'node:test'
import assert from 'node:assert/strict'
import { entrarFuncionario, encerrarSessao } from './auth.js'

test('login de funcionário utiliza o serviço existente e logout revoga sessão', async (t) => {
  const original = globalThis.fetch
  t.after(() => { globalThis.fetch = original })
  const calls = []
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options })
    return { ok: true, json: async () => ({ usuario: { perfil: 'funcionario', ativo: true }, token: 'sessao-ficticia' }) }
  }
  const token = await entrarFuncionario(' TESTE@UFMA.BR ', 'senha-ficticia')
  assert.equal(token, 'sessao-ficticia')
  assert.equal(calls[0].url, '/api/usuarios/auth/login')
  assert.equal(JSON.parse(calls[0].options.body).perfil, 'funcionario')
  await encerrarSessao(token)
  assert.equal(calls[1].options.headers.authorization, 'Bearer sessao-ficticia')
})

test('resposta de discente e credenciais inválidas não geram sessão', async (t) => {
  const original = globalThis.fetch
  t.after(() => { globalThis.fetch = original })
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ usuario: { perfil: 'discente', ativo: true }, token: 'fake' }) })
  await assert.rejects(entrarFuncionario('teste@ufma.br', 'invalida'))
  globalThis.fetch = async () => ({ ok: false, json: async () => ({}) })
  await assert.rejects(entrarFuncionario('teste@ufma.br', 'invalida'))
})
