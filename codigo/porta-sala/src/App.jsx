import { useCallback, useEffect, useState } from 'react';
import LeitorCameraQr from './components/LeitorCameraQr.jsx';
import { carregarAgendaDaPorta, enviarQrCodeParaPorta } from './services/portaApi.js';
import { entrarFuncionario, encerrarSessao } from './services/auth.js';
import './App.css';

function obterSalaInicial() {
  const params = new URLSearchParams(window.location.search);
  return params.get('sala') || import.meta.env.VITE_SALA_ID || '20000000-0000-4000-8000-000000000002';
}

function hojeIsoLocal() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Fortaleza', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

function formatarHora(iso) {
  if (!iso) return '--:--';
  const data = new Date(iso);
  if (!Number.isNaN(data.getTime())) {
    return data.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  }
  const str = String(iso);
  return str.length >= 16 ? str.slice(11, 16) : '--:--';
}

function rotuloReserva(reserva, idx, agoraMs = Date.now()) {
  const inicioMs = Date.parse(reserva?.inicio ?? '');
  const fimMs = Date.parse(reserva?.fim ?? '');
  if (!Number.isNaN(inicioMs) && !Number.isNaN(fimMs) && agoraMs >= inicioMs && agoraMs <= fimMs) {
    return { texto: 'Reserva atual', atual: true };
  }
  if (idx === 0) {
    return { texto: 'Reserva atual', atual: true };
  }
  return { texto: 'Próxima reserva', atual: false };
}

function IconeCalendario() {
  return (
    <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="18" rx="2" />
      <line x1="16" y1="2" x2="16" y2="6" />
      <line x1="8" y1="2" x2="8" y2="6" />
      <line x1="3" y1="10" x2="21" y2="10" />
    </svg>
  );
}

function IconeRelogio() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <polyline points="12 7 12 12 15.5 14" />
    </svg>
  );
}

function IconePin() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 21s-6-5.35-6-10a6 6 0 1 1 12 0c0 4.65-6 10-6 10z" />
      <circle cx="12" cy="11" r="2" />
    </svg>
  );
}

export default function App() {
  const [token, setToken] = useState('');
  const [email, setEmail] = useState('');
  const [senha, setSenha] = useState('');
  const [erroLogin, setErroLogin] = useState('');
  const [entrando, setEntrando] = useState(false);
  const [sessaoFuncionario, setSessaoFuncionario] = useState(false);
  const [salaId] = useState(obterSalaInicial);
  const [dataHoje] = useState(hojeIsoLocal);
  const [agenda, setAgenda] = useState(() => ({
    sala: { id: salaId, nome: `Sala ${salaId}` },
    data: hojeIsoLocal(),
    reservas: [],
    aviso: '',
  }));
  const [carregando, setCarregando] = useState(true);
  const [ultimaAtualizacao, setUltimaAtualizacao] = useState('');
  const [reservaSelecionada, setReservaSelecionada] = useState(null);
  const [cameraAtiva, setCameraAtiva] = useState(false);
  const [statusPorta, setStatusPorta] = useState({
    tipo: 'aguardando',
    mensagem: 'Selecione a reserva do horário para ligar a câmera e ler o QR Code.',
  });
  const [processando, setProcessando] = useState(false);

  const atualizarAgenda = useCallback(async () => {
    if (!token) { setCarregando(false); return; }
    setCarregando(true);
    try {
      const dados = await carregarAgendaDaPorta(salaId, dataHoje, token);
      setAgenda({
        sala: dados?.sala ?? { id: salaId, nome: `Sala ${salaId}` },
        data: dados?.data ?? dataHoje,
        reservas: Array.isArray(dados?.reservas) ? dados.reservas : [],
        aviso: dados?.aviso ?? '',
      });
      setUltimaAtualizacao(
        new Date().toLocaleTimeString('pt-BR', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        })
      );
    } catch {
      setAgenda((prev) => ({
        ...prev,
        aviso: 'Falha ao carregar agenda — exibindo informações da sala.',
      }));
    } finally {
      setCarregando(false);
    }
  }, [salaId, dataHoje, token]);

  useEffect(() => {
    atualizarAgenda();
    const intervalo = setInterval(atualizarAgenda, 15000);
    return () => clearInterval(intervalo);
  }, [atualizarAgenda]);

  useEffect(() => {
    if (statusPorta.tipo !== 'aberto') return;
    const timer = setTimeout(() => {
      setStatusPorta({
        tipo: 'aguardando',
        mensagem: 'Selecione a reserva do horário para ligar a câmera e ler o QR Code.',
      });
    }, 5000);
    return () => clearTimeout(timer);
  }, [statusPorta.tipo]);

  function selecionarReservaParaLeitura(reserva, idx) {
    const idReserva = reserva?.reserva_id ?? reserva?.id ?? idx;
    setReservaSelecionada({ ...reserva, _chave: idReserva });
    setCameraAtiva(true);
    setStatusPorta({
      tipo: 'aguardando',
      mensagem: `Câmera ligada para ${formatarHora(reserva?.inicio)} – ${formatarHora(reserva?.fim)}. Mostre o QR Code.`,
    });
  }

  function desligarCamera() {
    setCameraAtiva(false);
    setStatusPorta({
      tipo: 'aguardando',
      mensagem: 'Câmera desligada. Selecione uma reserva para ler novamente.',
    });
  }

  const handleLeituraQr = useCallback(
    async (qrConteudo) => {
      if (processando) return;
      setProcessando(true);
      try {
        const resultado = await enviarQrCodeParaPorta({
          salaId,
          qrConteudo,
          reservaIdEsperada: reservaSelecionada?.reserva_id ?? reservaSelecionada?.id ?? null,
          token,
        });

        if (resultado?.liberado) {
          setStatusPorta({
            tipo: 'aberto',
            mensagem: `Porta aberta — ${resultado?.reserva?.salaNome || agenda?.sala?.nome || salaId}`,
          });
          setCameraAtiva(false);
          setReservaSelecionada(null);
          atualizarAgenda();
        } else {
          setStatusPorta({
            tipo: 'negado',
            mensagem: resultado?.motivo || 'Acesso negado.',
          });
          setCameraAtiva(false);
        }
      } catch {
        setStatusPorta({
          tipo: 'negado',
          mensagem: 'Falha ao comunicar com o serviço de validação da porta.',
        });
        setCameraAtiva(false);
      } finally {
        setProcessando(false);
      }
    },
    [processando, salaId, reservaSelecionada?.reserva_id, reservaSelecionada?.id, agenda?.sala?.nome, atualizarAgenda, token]
  );

  const sala = agenda?.sala ?? { id: salaId, nome: `Sala ${salaId}` };
  const etiquetaSala = sala.nome || `Sala ${salaId}`;
  const infoLocal = sala.localizacao || sala.bloco || 'Biblioteca Central';
  const reservas = Array.isArray(agenda?.reservas) ? agenda.reservas : [];

  async function login(event) {
    event.preventDefault();
    setEntrando(true); setErroLogin('');
    try {
      const credencial = await entrarFuncionario(email, senha);
      setSenha(''); setToken(credencial); setSessaoFuncionario(true);
    } catch { setSenha(''); setErroLogin('Não foi possível entrar. Confira as credenciais de funcionário.'); }
    finally { setEntrando(false); }
  }

  async function sair() {
    const anterior = token;
    setToken(''); setSessaoFuncionario(false); setCameraAtiva(false); setReservaSelecionada(null);
    setAgenda({ sala: { id: salaId, nome: `Sala ${salaId}` }, data: dataHoje, reservas: [], aviso: '' });
    if (anterior && sessaoFuncionario) { try { await encerrarSessao(anterior); } catch { /* sessão local descartada */ } }
  }

  return (
    <main className="porta-layout">
      {!sessaoFuncionario ? <div>
        <form onSubmit={login}>
          <label>E-mail institucional <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required /></label>
          <label>Senha <input type="password" value={senha} onChange={(e) => setSenha(e.target.value)} autoComplete="current-password" required /></label>
          <button type="submit" disabled={entrando}>{entrando ? 'Entrando…' : 'Entrar como funcionário'}</button>
          {erroLogin && <p role="alert">{erroLogin}</p>}
        </form>
        <label>Credencial de terminal <input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" /></label>
      </div> : <button type="button" onClick={sair}>Sair</button>}
      <section className="porta-coluna-esquerda">
        <header className="porta-sala-header">
          <div className="porta-topo-meta">
            <span className="porta-data-info">
              {agenda?.data || dataHoje}
              {ultimaAtualizacao ? ` • ${ultimaAtualizacao}` : ''}
            </span>
            <span className="porta-sala-pill">
              <IconePin />
              {etiquetaSala}
            </span>
          </div>

          <div className="porta-titulo-linha">
            <div className="porta-icone-box">
              <IconeCalendario />
            </div>
            <div>
              <h1>{reservas.length > 0 ? 'Sala reservada' : 'Sala disponível'}</h1>
              <p>
                {infoLocal}
                {sala.capacidade ? ` • ${sala.capacidade} lugares` : ''}
              </p>
            </div>
          </div>
        </header>

        <div className={`porta-alerta ${statusPorta.tipo}`} role="status">
          <strong>
            {statusPorta.tipo === 'aberto' && 'PORTA LIBERADA'}
            {statusPorta.tipo === 'negado' && 'ACESSO NEGADO'}
            {statusPorta.tipo === 'aguardando' && 'CONTROLE DE ACESSO'}
          </strong>
          <p>{statusPorta.mensagem}</p>
        </div>

        <section className="porta-reservas-dia">
          <div className="porta-secao-topo">
            <h2>Reservas do dia</h2>
            <button
              type="button"
              onClick={atualizarAgenda}
              className="porta-btn-atualizar"
              disabled={carregando}
            >
              {carregando ? 'Atualizando…' : 'Atualizar'}
            </button>
          </div>

          {agenda?.aviso && (
            <p className="porta-erro" role="alert">
              {agenda.aviso}
            </p>
          )}

          {reservas.length === 0 ? (
            <p className="porta-vazio">
              {carregando
                ? 'Carregando reservas do dia…'
                : 'Nenhuma reserva registrada para hoje nesta sala.'}
            </p>
          ) : (
            <ul className="porta-lista-reservas">
              {reservas.map((reserva, idx) => {
                const chave = reserva?.reserva_id ?? reserva?.id ?? idx;
                const selecionada = reservaSelecionada?._chave === chave && cameraAtiva;
                const { texto: rotulo, atual } = rotuloReserva(reserva, idx);
                const responsavel =
                  reserva?.responsavelNome || reserva?.responsavel || 'Usuário da reserva';

                return (
                  <li
                    key={chave}
                    className={`porta-reserva-card ${atual ? 'atual' : ''} ${selecionada ? 'selecionada' : ''}`}
                  >
                    <div>
                      <span className="porta-reserva-rotulo">{rotulo}</span>
                      <div className="porta-reserva-responsavel">{responsavel}</div>
                      <div className="porta-reserva-horario">
                        <IconeRelogio />
                        <span>
                          {formatarHora(reserva?.inicio)} – {formatarHora(reserva?.fim)}
                        </span>
                      </div>
                    </div>

                    <div className="porta-reserva-acoes">
                      <span className="porta-status-pill">{reserva?.status || 'confirmada'}</span>
                      <button
                        type="button"
                        className={`porta-btn-ler-qr ${selecionada ? 'ativa' : ''}`}
                        onClick={() => selecionarReservaParaLeitura(reserva, idx)}
                      >
                        {selecionada ? 'Câmera ligada' : 'Ler QR Code'}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </section>

      <aside className="porta-coluna-direita">
        <h2>Leitura de QR Code</h2>
        {reservaSelecionada && (
          <p className="porta-reserva-ativa-info">
            Reserva selecionada:{' '}
            <strong>
              {formatarHora(reservaSelecionada?.inicio)} – {formatarHora(reservaSelecionada?.fim)}
            </strong>
          </p>
        )}

        <LeitorCameraQr
          ativa={cameraAtiva}
          pausado={processando}
          onLeitura={handleLeituraQr}
          onFechar={desligarCamera}
        />

      </aside>
    </main>
  );
}
