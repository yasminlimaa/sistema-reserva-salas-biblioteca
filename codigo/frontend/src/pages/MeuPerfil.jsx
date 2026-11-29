import { useEffect, useState } from 'react'
import { consultarPerfil, atualizarPerfil, alterarSenha } from '../services/perfil/index.js'
import './MeuPerfil.css'

function dataCadastro(valor) {
  const data = new Date(valor)
  return valor && !Number.isNaN(data.getTime()) ? data.toLocaleDateString('pt-BR', { timeZone: 'America/Fortaleza' }) : 'Não informada'
}

export default function MeuPerfil({ token, aoAtualizar }) {
  const [perfil, setPerfil] = useState(null)
  const [nome, setNome] = useState('')
  const [telefone, setTelefone] = useState('')
  const [atual, setAtual] = useState('')
  const [nova, setNova] = useState('')
  const [confirmacao, setConfirmacao] = useState('')
  const [mostrar, setMostrar] = useState(false)
  const [salvando, setSalvando] = useState(false)
  const [erro, setErro] = useState('')
  const [sucesso, setSucesso] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    setPerfil(null); setErro('')
    if (!token) { setErro('Entre com uma sessão válida para consultar seu perfil.'); return () => controller.abort() }
    consultarPerfil(token, controller.signal).then((dados) => {
      setPerfil(dados); setNome(dados.nome || ''); setTelefone(dados.telefone || '')
    }).catch((err) => { if (err.name !== 'AbortError') setErro(err.message || 'Não foi possível carregar seu perfil.') })
    return () => controller.abort()
  }, [token])

  async function salvar(evento) {
    evento.preventDefault(); if (salvando) return
    setErro(''); setSucesso(''); setSalvando(true)
    try {
      const dados = await atualizarPerfil(token, { nome, telefone: telefone.trim() || null })
      setPerfil(dados); setNome(dados.nome); setTelefone(dados.telefone || '')
      aoAtualizar(dados); setSucesso('Dados atualizados.')
    } catch (err) { setErro(err.message || 'Não foi possível atualizar os dados.') }
    finally { setSalvando(false) }
  }

  async function trocarSenha(evento) {
    evento.preventDefault(); if (salvando) return
    setErro(''); setSucesso('')
    if (nova !== confirmacao) { setErro('A confirmação da nova senha não corresponde.'); return }
    if (nova.length < 8) { setErro('A nova senha deve ter pelo menos 8 caracteres.'); return }
    setSalvando(true)
    try {
      await alterarSenha(token, atual, nova)
      setAtual(''); setNova(''); setConfirmacao(''); setSucesso('Senha alterada. As outras sessões foram encerradas.')
    } catch (err) { setErro(err.message || 'Não foi possível alterar a senha.') }
    finally { setSalvando(false) }
  }

  return (
    <div className="perfil-page">
      <header><h1>Meu Perfil</h1><p>Consulte seus dados e mantenha suas informações atualizadas.</p></header>
      {erro && <p className="perfil-erro" role="alert">{erro}</p>}
      {sucesso && <p className="perfil-sucesso" role="status">{sucesso}</p>}
      {!perfil && !erro && <p role="status">Carregando perfil…</p>}
      {perfil && <>
        <section className="perfil-card">
          <h2>Dados pessoais</h2>
          <form onSubmit={salvar}>
            <div className="perfil-grid">
              <label>Nome<input value={nome} onChange={e => setNome(e.target.value)} required minLength={3} maxLength={120} /></label>
              <label>Telefone<input type="tel" value={telefone} onChange={e => setTelefone(e.target.value)} maxLength={30} autoComplete="tel" /></label>
            </div>
            <button disabled={salvando} type="submit">{salvando ? 'Salvando…' : 'Salvar dados'}</button>
          </form>
        </section>
        <section className="perfil-card">
          <h2>Dados institucionais</h2>
          <dl className="perfil-detalhes">
            <div><dt>E-mail institucional</dt><dd>{perfil.email || 'Não informado'}</dd></div>
            <div><dt>Matrícula</dt><dd>{perfil.matricula || 'Não informada'}</dd></div>
            <div><dt>{perfil.perfil === 'discente' ? 'Curso' : 'Unidade de trabalho'}</dt><dd>{perfil.unidade || 'Não informada'}</dd></div>
            <div><dt>Perfil</dt><dd>{perfil.perfil === 'discente' ? 'Discente' : 'Funcionário'}</dd></div>
            <div><dt>Situação</dt><dd>{perfil.ativo === true ? 'Ativo' : perfil.ativo === false ? 'Inativo' : 'Não informada'}</dd></div>
            <div><dt>Data de cadastro</dt><dd>{dataCadastro(perfil.criado_em)}</dd></div>
          </dl>
        </section>
        <section className="perfil-card">
          <h2>Alterar senha</h2>
          <form onSubmit={trocarSenha}>
            <div className="perfil-grid">
              <label>Senha atual<input type={mostrar ? 'text' : 'password'} value={atual} onChange={e => setAtual(e.target.value)} autoComplete="current-password" required maxLength={128} /></label>
              <label>Nova senha<input type={mostrar ? 'text' : 'password'} value={nova} onChange={e => setNova(e.target.value)} autoComplete="new-password" required minLength={8} maxLength={128} /></label>
              <label>Confirmar nova senha<input type={mostrar ? 'text' : 'password'} value={confirmacao} onChange={e => setConfirmacao(e.target.value)} autoComplete="new-password" required minLength={8} maxLength={128} /></label>
            </div>
            <label className="perfil-mostrar"><input type="checkbox" checked={mostrar} onChange={e => setMostrar(e.target.checked)} /> Mostrar senhas</label>
            <button disabled={salvando} type="submit">{salvando ? 'Salvando…' : 'Alterar senha'}</button>
          </form>
        </section>
      </>}
    </div>
  )
}
