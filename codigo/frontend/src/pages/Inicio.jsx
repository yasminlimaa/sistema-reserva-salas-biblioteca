import { useEffect, useState } from 'react'
import './Inicio.css'
import { dataDe, formatarData, formatarDataHora, horaDe, situacaoReserva } from '../lib/datas.js'
import { avisosProvider } from '../services/avisos/index.js'
import { minhasReservasProvider } from '../services/minhas-reservas/index.js'

export default function Inicio({ usuario, token, mensagemSucesso, avisos, erroAvisos, atualizarAvisos }) {
  const ehFuncionario = usuario.perfil === 'funcionario'
  const tipo = ehFuncionario ? 'Funcionário' : 'Discente'
  const [reservas, setReservas] = useState(null)
  const [erroReservas, setErroReservas] = useState('')
  const [erroLeitura, setErroLeitura] = useState('')
  const [lendo, setLendo] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    let ativa = true
    setReservas(null)
    setErroReservas('')
    minhasReservasProvider.listar({ usuario, token, sinal: controller.signal })
      .then((lista) => {
        if (ativa) setReservas(lista.filter((r) => situacaoReserva(r).chave === 'confirmada')
          .sort((a, b) => a.inicio.localeCompare(b.inicio)))
      })
      .catch((erro) => {
        if (ativa && erro?.name !== 'AbortError') setErroReservas(erro.message || 'Não foi possível carregar suas reservas.')
      })
    return () => { ativa = false; controller.abort() }
  }, [usuario, token])

  return (
    <div className="inicio">
      <span className="inicio-tipo">{tipo}</span>
      <h1>{usuario.nome ? `Olá, ${usuario.nome}` : 'Olá!'}</h1>
      <p>O que você quer fazer hoje?</p>

      {mensagemSucesso && <p className="inicio-sucesso" role="status">{mensagemSucesso}</p>}

      <section className="inicio-bloco">
        <h2>{ehFuncionario ? 'Próximas reservas dos discentes' : 'Próximas reservas'}</h2>
        {erroReservas && <p className="erro-geral" role="alert">{erroReservas}</p>}
        {reservas === null && !erroReservas && <p className="inicio-vazio">Carregando…</p>}
        {reservas?.length === 0 && (
          <p className="inicio-vazio">
            {ehFuncionario ? 'Nenhuma reserva de discentes futura.' : 'Você não tem reservas futuras.'}
          </p>
        )}
        {reservas?.slice(0, 3).map((r) => (
          <div key={r.id} className="inicio-item">
            <div>
              <strong>{r.salaNome}</strong>
              <span>
                {formatarData(dataDe(r.inicio))} · {horaDe(r.inicio)} – {horaDe(r.fim)}
              </span>
              {ehFuncionario && (
                <small>Responsável: {r.participantes.find((p) => p.id === r.responsavelId)?.nome ?? '—'}</small>
              )}
            </div>
          </div>
        ))}
      </section>

      <section className="inicio-bloco">
        <h2>Avisos recentes</h2>
        <button type="button" className="link" onClick={atualizarAvisos}>Atualizar avisos</button>
        {erroAvisos && <p className="erro-geral" role="alert">{erroAvisos}</p>}
        {erroLeitura && <p className="erro-geral" role="alert">{erroLeitura}</p>}
        {avisos === null && !erroAvisos && <p className="inicio-vazio">Carregando…</p>}
        {avisos?.length === 0 && <p className="inicio-vazio">Nenhum aviso.</p>}
        {avisos?.map((a) => (
          <div key={a.id} className={a.lido ? 'inicio-item' : 'inicio-item nao-lido'}>
            {!a.lido && <span className="inicio-ponto" aria-label="Não lido" />}
            <div>
              <p>{a.texto}</p>
              <small>{formatarDataHora(a.criadoEm)}</small>
              {!a.lido && avisosProvider.nome === 'api' && <button type="button" className="link" disabled={lendo} onClick={async () => {
                setLendo(true)
                setErroLeitura('')
                try { await avisosProvider.marcarLido({ token, id: a.id }); atualizarAvisos() }
                catch (err) { setErroLeitura(err.message) }
                finally { setLendo(false) }
              }}>Marcar como lido</button>}
            </div>
          </div>
        ))}
      </section>
    </div>
  )
}
