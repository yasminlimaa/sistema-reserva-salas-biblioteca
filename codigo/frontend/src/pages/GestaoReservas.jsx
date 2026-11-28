import { useEffect, useState } from 'react'
import Dialogo from '../components/Dialogo.jsx'
import { formatarData, horaDe, hojeBibliotecaISO } from '../lib/datas.js'
import { statusChaveDaReserva } from '../services/reservas/index.js'
import { minhasReservasProvider } from '../services/minhas-reservas/index.js'
import './GestaoReservas.css'

const ROTULO_CHAVE = {
  'na-recepcao': 'Na recepção',
  retirada: 'Retirada',
  atrasada: 'Atrasada',
  devolvida: 'Devolvida',
}

const p = (n) => String(n).padStart(2, '0')

function hojeLocal(d = new Date()) {
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

// Soma dias a uma data 'AAAA-MM-DD' sem depender de fuso horário.
function somarDias(iso, dias) {
  const [ano, mes, dia] = iso.split('-').map(Number)
  return hojeLocal(new Date(ano, mes - 1, dia + dias))
}

export default function GestaoReservas({ usuario, token }) {
  const [data, setData] = useState(hojeBibliotecaISO)
  const [reservas, setReservas] = useState(null)
  const [mensagem, setMensagem] = useState('')
  const [erro, setErro] = useState('')
  const [cancelando, setCancelando] = useState(null)
  const [paraCancelar, setParaCancelar] = useState(null)

  useEffect(() => {
    if (usuario.perfil !== 'funcionario') return
    const controller = new AbortController()
    let ativa = true
    setReservas(null)
    setErro('')
    setMensagem('')
    setParaCancelar(null)
    minhasReservasProvider.listar({ usuario, token, data, sinal: controller.signal }).then((lista) => {
      if (!ativa) return
      setReservas(lista.map((r) => ({
        ...r,
        responsavelNome: r.participantes.find((x) => x.id === r.responsavelId)?.nome ?? r.responsavelId,
        chave: minhasReservasProvider.nome === 'mock' ? statusChaveDaReserva(r) : null,
      })))
    }).catch((err) => {
      if (ativa && err?.name !== 'AbortError') setErro(err.message || 'Não foi possível carregar as reservas.')
    })
    return () => { ativa = false; controller.abort() }
  }, [data, usuario, token])

  async function cancelar(reserva) {
    if (cancelando || usuario.perfil !== 'funcionario') return
    setCancelando(reserva.id)
    setMensagem('')
    setErro('')
    try {
      const cancelada = await minhasReservasProvider.cancelar({ reservaId: reserva.id, usuario, token })
      setReservas((lista) => lista?.map((r) => r.id === reserva.id ? { ...r, ...cancelada, salaNome: r.salaNome } : r) ?? null)
      setMensagem('Reserva cancelada. O horário foi liberado.')
    } catch (err) {
      setErro(err.message || 'Não foi possível cancelar a reserva.')
    } finally {
      setCancelando(null)
    }
  }

  if (usuario.perfil !== 'funcionario') return <p role="alert">A gestão de reservas é exclusiva para funcionários.</p>

  return (
    <div className="gestao">
      <header className="gestao-cabecalho">
        <div>
          <span>{formatarData(data)}</span>
          <h1>Gestão de reservas</h1>
          <p>Cancele reservas e acompanhe a situação das chaves.</p>
        </div>
        <div className="gestao-data">
          <span className="gestao-data-rotulo">Data</span>
          <div className="gestao-data-controle">
            <button
              type="button"
              className="gestao-seta"
              aria-label="Dia anterior"
              onClick={() => setData((atual) => somarDias(atual, -1))}
            >
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M14 5l-7 7 7 7 M7 12h11" />
              </svg>
            </button>
            <input
              id="gestao-data"
              type="date"
              className="input"
              value={data}
              onChange={(e) => { if (e.target.value) setData(e.target.value) }}
              aria-label="Data das reservas"
            />
            <button
              type="button"
              className="gestao-seta"
              aria-label="Próximo dia"
              onClick={() => setData((atual) => somarDias(atual, 1))}
            >
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M10 5l7 7-7 7 M6 12h11" />
              </svg>
            </button>
          </div>
        </div>
      </header>

      {mensagem && <p className="gestao-sucesso" role="status">{mensagem}</p>}
      {erro && <p className="gestao-erro" role="alert">{erro}</p>}

      {reservas === null ? (!erro && <p className="gestao-carregando">Carregando reservas…</p>) : reservas.length === 0 ? (
        <p className="gestao-vazio">Nenhuma reserva nesta data.</p>
      ) : (
        <div className="gestao-tabela-wrap">
          <table className="gestao-tabela">
            <thead>
              <tr>
                <th>Sala</th>
                <th>Horário</th>
                <th>Responsável</th>
                <th>Grupo</th>
                <th>Reserva</th>
                <th>Chave</th>
                <th><span className="sr-only">Ação</span></th>
              </tr>
            </thead>
            <tbody>
              {reservas.map((r) => {
                const podeCancelar = r.status === 'confirmada'
                return (
                  <tr key={r.id}>
                    <td><strong>{r.salaNome}</strong></td>
                    <td>{horaDe(r.inicio)} – {horaDe(r.fim)}</td>
                    <td>{r.responsavelNome}</td>
                    <td>{r.participantes.length} discentes</td>
                    <td>
                      <span className={`gestao-situacao ${r.status}`}>
                        {r.status === 'cancelada' ? 'Cancelada' : 'Confirmada'}
                      </span>
                    </td>
                    <td>
                      {r.status === 'confirmada'
                        ? r.chave === null ? 'Consulta de chave indisponível' : <span className={`gestao-chave chave-${r.chave}`}>{ROTULO_CHAVE[r.chave]}</span>
                        : '—'}
                    </td>
                    <td className="gestao-acao">
                      {podeCancelar && (
                        <button
                          type="button"
                          className="gestao-cancelar"
                          disabled={Boolean(cancelando)}
                          onClick={() => setParaCancelar(r)}
                        >
                          {cancelando === r.id ? 'Cancelando…' : 'Cancelar'}
                        </button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {paraCancelar && (
        <Dialogo
          titulo="Cancelar reserva?"
          mensagem={
            <>
              <strong>{paraCancelar.salaNome}</strong>, {formatarData(paraCancelar.inicio.slice(0, 10))}, das{' '}
              {horaDe(paraCancelar.inicio)} às {horaDe(paraCancelar.fim)}. O horário será liberado.
            </>
          }
          textoConfirmar="Sim, cancelar"
          textoVoltar="Manter reserva"
          aoFechar={() => setParaCancelar(null)}
          aoConfirmar={() => {
            const reserva = paraCancelar
            setParaCancelar(null)
            cancelar(reserva)
          }}
        />
      )}
    </div>
  )
}
