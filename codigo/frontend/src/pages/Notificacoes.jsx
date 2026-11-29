import { useEffect, useState } from 'react'
import { avisosProvider } from '../services/avisos/index.js'
import { formatarDataHora } from '../lib/datas.js'
import './Notificacoes.css'

const LIMITE = 20

export default function Notificacoes({ token, atualizarAvisos }) {
  const [avisos, setAvisos] = useState(null)
  const [offset, setOffset] = useState(0)
  const [erro, setErro] = useState('')
  const [lendo, setLendo] = useState(null)
  const [revisao, setRevisao] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    let ativa = true
    setAvisos(null)
    setErro('')
    if (avisosProvider.nome !== 'api') {
      setErro('A página de notificações exige o serviço de avisos da API.')
      return () => { ativa = false; controller.abort() }
    }
    avisosProvider.listarPagina({ token, limite: LIMITE, offset, sinal: controller.signal })
      .then((resultado) => { if (ativa) setAvisos(resultado.avisos) })
      .catch((err) => { if (ativa && err?.name !== 'AbortError') setErro(err.message || 'Não foi possível carregar as notificações.') })
    return () => { ativa = false; controller.abort() }
  }, [token, offset, revisao])

  async function marcarLido(aviso) {
    if (lendo) return
    setLendo(aviso.id)
    setErro('')
    try {
      await avisosProvider.marcarLido({ token, id: aviso.id })
      setAvisos((atuais) => atuais?.map((item) => item.id === aviso.id ? { ...item, lido: true } : item))
      atualizarAvisos()
    } catch (err) {
      setErro(err.message || 'Não foi possível marcar a notificação como lida.')
    } finally { setLendo(null) }
  }

  return (
    <div className="notificacoes-page">
      <header className="notificacoes-cabecalho">
        <div>
          <h1>Notificações</h1>
          <p>Acompanhe os avisos sobre suas reservas.</p>
        </div>
        <button type="button" className="notificacoes-atualizar" onClick={() => setRevisao((n) => n + 1)} disabled={Boolean(lendo)}>Atualizar</button>
      </header>

      {erro && <p className="notificacoes-erro" role="alert">{erro}</p>}
      {avisos === null && !erro && <p className="notificacoes-estado" role="status">Carregando notificações…</p>}
      {avisos?.length === 0 && <p className="notificacoes-estado">{offset ? 'Não há mais notificações.' : 'Você ainda não tem notificações.'}</p>}
      {avisos?.length > 0 && (
        <ul className="notificacoes-lista">
          {avisos.map((aviso) => (
            <li key={aviso.id} className={`notificacao-item ${aviso.lido ? '' : 'nao-lida'}`}>
              <div className="notificacao-conteudo">
                <span className="notificacao-status">{aviso.lido ? 'Lida' : 'Não lida'}</span>
                <p>{aviso.texto}</p>
                <time>{formatarDataHora(aviso.criadoEm)}</time>
              </div>
              {!aviso.lido && <button type="button" className="notificacao-acao" disabled={Boolean(lendo)} onClick={() => marcarLido(aviso)}>{lendo === aviso.id ? 'Salvando…' : 'Marcar como lida'}</button>}
            </li>
          ))}
        </ul>
      )}
      {(offset > 0 || avisos?.length === LIMITE) && (
        <nav className="notificacoes-paginacao" aria-label="Paginação das notificações">
          <button type="button" disabled={offset === 0 || avisos === null || Boolean(lendo)} onClick={() => setOffset((n) => Math.max(0, n - LIMITE))}>Anteriores</button>
          <span>Página {Math.floor(offset / LIMITE) + 1}</span>
          <button type="button" disabled={!avisos || avisos.length < LIMITE || Boolean(lendo)} onClick={() => setOffset((n) => n + LIMITE)}>Próximas</button>
        </nav>
      )}
    </div>
  )
}
