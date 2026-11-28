import assert from 'node:assert/strict'
import test from 'node:test'
import { criarProvedorChaves } from './index.js'

test('chaves usa data, sessão, retirada/devolução e histórico da API sem JSON vazio', async t => {
  const original=globalThis.fetch
  const calls=[]
  let status='na-recepcao'
  globalThis.fetch=async(url,options)=>{
    calls.push({url:String(url),options})
    if(String(url).endsWith('/retirada'))status='retirada'
    if(String(url).endsWith('/devolucao'))status='devolvida'
    if(String(url).includes('/dia'))return Response.json({chaves:[{id:'r',reservaId:'r',status}]})
    return Response.json({status,historico:[{acao:status}]})
  }
  t.after(()=>{globalThis.fetch=original})
  const api=criarProvedorChaves('api'),token='sessao'
  const listar=()=>api.listar({data:'2080-01-01',token})
  assert.equal((await listar())[0].status,'na-recepcao')
  await api.retirar({id:'r',token})
  assert.equal((await listar())[0].status,'retirada')
  await api.devolver({id:'r',token})
  assert.equal((await listar())[0].status,'devolvida')
  const h=await api.historico({item:{reservaId:'r'},token})
  assert.equal(h.historico[0].acao,'devolvida')
  assert.ok(calls.every(c=>c.options.headers.Authorization==='Bearer sessao'))
  assert.ok(calls.filter(c=>c.options.method==='POST').every(c=>c.options.body===undefined))
  assert.equal(new URL(calls[0].url,'http://localhost').searchParams.get('data'),'2080-01-01')
})
test('chaves preserva 403 e 503 sem inventar estado ou ler mock',async t=>{
  const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original})
  const api=criarProvedorChaves('api')
  await assert.rejects(api.listar({}),/Entre novamente/)
  for(const status of [403,503]){
    globalThis.fetch=async()=>Response.json({mensagem:'Recusado'},{status})
    await assert.rejects(api.listar({token:'discente'}),e=>e.status===status)
    await assert.rejects(api.retirar({token:'discente',id:'r'}),e=>e.status===status)
  }
})
