import React, { useState, useEffect, useCallback, useRef } from 'react'
import HistoricoChavesModal from '../components/HistoricoChavesModal'
import BadgeAbertoQr from '../components/BadgeAbertoQr.jsx'
import { chavesProvider } from '../services/chaves/index.js'
import {
  buscarAcessosQrRecentes,
  obterLeituraQrParaItem,
} from '../services/chaves/qrAcesso.js'
import { hojeBibliotecaISO } from '../lib/datas.js'
import './ServicoChaves.css'
import './ServicoChavesData.css'

const p = (n) => String(n).padStart(2, '0')
const hojeLocal = (d = new Date()) => `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
const somarDias = (iso, dias) => {
  const [ano, mes, dia] = iso.split('-').map(Number)
  return hojeLocal(new Date(ano, mes - 1, dia + dias))
}

export default function ServicoChaves({ usuario, token }) {
  const isFuncionario = usuario?.perfil === 'funcionario'

  const [chaves, setChaves] = useState([])
  const [leiturasQr, setLeiturasQr] = useState([])
  const [carregando, setCarregando] = useState(true)
  const [buscaMatricula, setBuscaMatricula] = useState('')
  const [modalItem, setModalItem] = useState(null)
  const [data, setData] = useState(hojeBibliotecaISO)

  const [erro, setErro] = useState('')
  const [mensagem, setMensagem] = useState('')
  const [salvando, setSalvando] = useState(false)
  const operacao = useRef(false)
  const consulta = useRef(0)

  const carregarLeiturasQr = useCallback(async (sinal) => {
    const itens = await buscarAcessosQrRecentes({ dataIso: data, sinal, token })
    setLeiturasQr(itens)
  }, [data, token])

  const carregarChaves = useCallback(async (sinal) => {
    if (!isFuncionario) return
    const atual = ++consulta.current
    setCarregando(true)
    setErro('')
    try {
      const [lista] = await Promise.all([
        chavesProvider.listar({ data, token, sinal }),
        carregarLeiturasQr(sinal),
      ])
      if (atual === consulta.current) setChaves(lista)
    } catch (err) {
      if (atual === consulta.current && err?.name !== 'AbortError') { setChaves([]); setErro(err.message) }
    } finally {
      if (atual === consulta.current) setCarregando(false)
    }
  }, [data, token, isFuncionario, carregarLeiturasQr])

  useEffect(() => {
    const controller = new AbortController()
    setModalItem(null)
    setMensagem('')
    setChaves([])
    carregarChaves(controller.signal)
    const interval = setInterval(() => carregarChaves(controller.signal), 60000)
    return () => { consulta.current++; controller.abort(); clearInterval(interval) }
  }, [carregarChaves])

  async function movimentar(item, devolver = false) {
    if (operacao.current || !item.reservaId) return
    operacao.current = true
    setSalvando(true)
    setMensagem('')
    setErro('')
    try {
      await (devolver ? chavesProvider.devolver : chavesProvider.retirar)({ id: item.reservaId, token, usuario })
      setMensagem(devolver ? 'Devolução registrada.' : 'Retirada registrada.')
      await carregarChaves()
    } catch (err) { setErro(err.message) }
    finally { operacao.current = false; setSalvando(false) }
  }

  async function mostrarHistorico(item) {
    if (operacao.current) return
    operacao.current = true
    setSalvando(true)
    setErro('')
    try { setModalItem(await chavesProvider.historico({ item, token })) }
    catch (err) { setErro(err.message) }
    finally { operacao.current = false; setSalvando(false) }
  }

  const chavesFiltradas = chaves.filter(
    (item) =>
      item.matricula.toLowerCase().includes(buscaMatricula.toLowerCase().trim()) ||
      item.responsavel.toLowerCase().includes(buscaMatricula.toLowerCase().trim()) ||
      item.sala.toLowerCase().includes(buscaMatricula.toLowerCase().trim())
  )

  // Totais calculados considerando a presença física no claviculário da recepção:
  // Chaves na recepção = Sem reserva + Aguardando retirada + Devolvidas
  const salasRetidas = new Set(chaves.filter(c => c.status === 'retirada' || c.status === 'atrasada').map(c => c.salaId))
  const salasAtrasadas = new Set(chaves.filter(c => c.status === 'atrasada').map(c => c.salaId))
  const totalNaRecepcao = new Set(chaves.map(c => c.salaId)).size - salasRetidas.size
  const totalRetiradas = salasRetidas.size - salasAtrasadas.size
  const totalAtrasadas = salasAtrasadas.size
  const totalReservasDia = chaves.filter(c => c.temReserva).length

  if (!isFuncionario) {
    return (
      <div className="servico-chaves-page">
        <div className="acesso-negado-card">
          <div className="acesso-negado-title">Acesso Restrito</div>
          <div className="acesso-negado-text">
            A tela de <strong>Serviço de Chaves</strong> é de uso exclusivo para funcionários da recepção.
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="servico-chaves-page">
      {/* Topo / Header */}
      <div className="chaves-header">
        <div className="chaves-title-group">
          <h1 className="chaves-heading">{data === hojeBibliotecaISO() ? 'Chaves de hoje' : 'Chaves do dia'}</h1>
        </div>

        <div className="chaves-data-controle">
          <span className="chaves-data-rotulo">Data</span>
          <div className="chaves-data-linha">
            <button
              type="button"
              className="chaves-data-seta"
              disabled={salvando}
              aria-label="Dia anterior"
              onClick={() => setData((atual) => somarDias(atual, -1))}
            >
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M14 5l-7 7 7 7 M7 12h11" />
              </svg>
            </button>
            <input
              disabled={salvando}
              type="date"
              className="chaves-data-input"
              value={data}
              onChange={(e) => e.target.value && setData(e.target.value)}
              aria-label="Data do claviculário"
            />
            <button
              type="button"
              className="chaves-data-seta"
              disabled={salvando}
              aria-label="Próximo dia"
              onClick={() => setData((atual) => somarDias(atual, 1))}
            >
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M10 5l7 7-7 7 M6 12h11" />
              </svg>
            </button>
          </div>
          {data !== hojeBibliotecaISO() && (
            <button type="button" className="chaves-data-hoje" disabled={salvando} onClick={() => setData(hojeBibliotecaISO())}>
              Voltar para hoje
            </button>
          )}
        </div>

        <div className="chaves-search-box">
          <label className="chaves-search-label">Identificar discente no balcão</label>
          <div className="chaves-search-form">
            <input
              type="text"
              className="chaves-search-input"
              placeholder="Matrícula, nome ou sala"
              value={buscaMatricula}
              onChange={(e) => setBuscaMatricula(e.target.value)}
            />
            <button className="chaves-search-button" type="button" onClick={() => carregarChaves()}>
              Buscar
            </button>
          </div>
        </div>
      </div>

      {erro && <p role="alert">{erro}</p>}
      {mensagem && <p role="status">{mensagem}</p>}
      {/* Cards do Claviculário (Visão Global de 6 Chaves) */}
      <div className="chaves-summary-grid">
        <div className="summary-card">
          <span className="summary-card-label">Na recepção</span>
          <span className="summary-card-value">{erro || carregando ? '—' : totalNaRecepcao}</span>
        </div>

        <div className="summary-card">
          <span className="summary-card-label">Retiradas agora</span>
          <span className="summary-card-value">{erro || carregando ? '—' : totalRetiradas}</span>
        </div>

        <div className="summary-card alert">
          <span className="summary-card-label">Devolução atrasada</span>
          <span className="summary-card-value">{erro || carregando ? '—' : totalAtrasadas}</span>
        </div>

        <div className="summary-card">
          <span className="summary-card-label">Reservas no dia</span>
          <span className="summary-card-value">{erro || carregando ? '—' : totalReservasDia}</span>
        </div>
      </div>

      {/* Tabela do Claviculário Completo (Salas 01 a 06) */}
      <div className="chaves-table-section">
        <div className="chaves-table-wrapper">
          <table className="chaves-table">
            <thead>
              <tr>
                <th>Sala</th>
                <th>Horário</th>
                <th>Responsável</th>
                <th>Grupo</th>
                <th>Status da Chave</th>
                <th style={{ textAlign: 'right' }}>Ação</th>
              </tr>
            </thead>
            <tbody>
              {carregando ? (
                <tr>
                  <td colSpan="6" style={{ textAlign: 'center', padding: '32px', color: '#757575' }}>
                    Sincronizando claviculário...
                  </td>
                </tr>
              ) : (
                chavesFiltradas.map((item) => {
                  const leituraQr = obterLeituraQrParaItem(item, leiturasQr)
                  const abertoViaQr =
                    Boolean(leituraQr) &&
                    item.status !== 'retirada' &&
                    item.status !== 'devolvida' &&
                    item.status !== 'atrasada'

                  return (
                    <tr key={item.id}>
                      <td className="cell-sala">{item.sala}</td>
                      <td className="cell-horario">{item.horario}</td>
                      <td>
                        <div className="cell-responsavel">
                          <span className="responsavel-nome">{item.responsavel}</span>
                          {item.matricula !== '—' && (
                            <span className="responsavel-matricula">{item.matricula}</span>
                          )}
                        </div>
                      </td>
                      <td className="cell-grupo">{item.grupo}</td>
                      <td>
                        {abertoViaQr ? (
                          <span className="badge-status na-recepcao">
                            <span className="badge-dot"></span>
                            Aberto via QR Code
                          </span>
                        ) : (
                          <>
                            {item.status === 'atrasada' && (
                              <span className="badge-status atrasada">
                                <span className="badge-dot"></span>
                                Atrasada · {item.atrasoMinutos} min
                              </span>
                            )}
                            {item.status === 'devolvida' && (
                              <span className="badge-status devolvida">
                                <span className="badge-dot"></span>
                                Devolvida
                              </span>
                            )}
                            {item.status === 'retirada' && (
                              <span className="badge-status retirada">
                                <span className="badge-dot"></span>
                                Retirada
                              </span>
                            )}
                            {item.status === 'na-recepcao' && (
                              <span className="badge-status na-recepcao">
                                <span className="badge-dot"></span>
                                Na recepção
                              </span>
                            )}
                          </>
                        )}
                        {leituraQr && <BadgeAbertoQr leitura={leituraQr} />}
                      </td>
                      <td className="action-cell">
                        {item.status === 'atrasada' && (
                          <button
                            disabled={salvando || carregando || Boolean(erro)}
                            className="btn-action danger"
                            onClick={() => movimentar(item, true)}
                          >
                            Registrar devolução
                          </button>
                        )}
                        {item.status === 'retirada' && (
                          <button
                            disabled={salvando || carregando || Boolean(erro)}
                            className="btn-action secondary"
                            onClick={() => movimentar(item, true)}
                          >
                            Registrar devolução
                          </button>
                        )}
                        {item.status === 'na-recepcao' && item.temReserva && (
                          <button
                            disabled={salvando || carregando || Boolean(erro)}
                            className="btn-action primary"
                            onClick={() => movimentar(item)}
                          >
                            Registrar retirada
                          </button>
                        )}
                        {(item.status === 'devolvida' || (!item.temReserva && item.status === 'na-recepcao')) && (
                          <button
                            disabled={salvando || carregando || Boolean(erro)}
                            className="btn-action secondary"
                            onClick={() => mostrarHistorico(item)}
                          >
                            Ver histórico
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      <HistoricoChavesModal
        chaveData={modalItem}
        onClose={() => setModalItem(null)}
      />
    </div>
  )
}
