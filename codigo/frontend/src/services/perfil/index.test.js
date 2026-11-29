import assert from 'node:assert/strict'
import test from 'node:test'
import { consultarPerfil, atualizarPerfil, alterarSenha } from './index.js'

test('perfil usa sessão e envia apenas os campos esperados', async t => {
  const original = globalThis.fetch
  t.after(() => { globalThis.fetch = original })
  const requests = []
  globalThis.fetch = async (url, options) => { requests.push({ url: String(url), options }); return Response.json({ id: 'id', nome: 'Nome' }) }
  await consultarPerfil('sessao')
  await atualizarPerfil('sessao', { nome: 'Nome', telefone: null })
  await alterarSenha('sessao', 'atual', 'novaSenha')
  assert.equal(requests[0].url, '/api/usuarios/auth/me')
  assert.equal(requests[1].options.method, 'PATCH')
  assert.deepEqual(JSON.parse(requests[1].options.body), { nome: 'Nome', telefone: null })
  assert.equal(requests[2].url, '/api/usuarios/auth/me/senha')
  assert.deepEqual(JSON.parse(requests[2].options.body), { senha_atual: 'atual', nova_senha: 'novaSenha' })
  assert.ok(requests.every(r => r.options.headers.Authorization === 'Bearer sessao'))
})
