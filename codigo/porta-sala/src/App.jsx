import { useCallback, useEffect, useState } from 'react';
import LeitorCameraQr from './components/LeitorCameraQr.jsx';
import { carregarAgendaDaPorta, enviarQrCodeParaPorta, consultarDispositivo, parearDispositivo } from './services/portaApi.js';
import { entrarFuncionario, encerrarSessao } from './services/auth.js';
import './App.css';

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
  const [estadoDispositivo, setEstadoDispositivo] = useState('verificando');
  const [codigoPareamento, setCodigoPareamento] = useState('');
  const [erroPareamento, setErroPareamento] = useState('');
  const [pareando, setPareando] = useState(false);
  const [token, setToken] = useState('');
  const [email, setEmail] = useState('');
  const [senha, setSenha] = useState('');
  const [erroLogin, setErroLogin] = useState('');
  const [entrando, setEntrando] = useState(false);
  const [sessaoFuncionario, setSessaoFuncionario] = useState(false);
  const [mostrarSenha, setMostrarSenha] = useState(false);
  const [dataHoje] = useState(hojeIsoLocal);
  const [agenda, setAgenda] = useState(() => ({
    sala: null,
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
      const dados = await carregarAgendaDaPorta(dataHoje, token);
      if (dados?.status === 401) {
        setToken(''); setSessaoFuncionario(false); setCameraAtiva(false); setReservaSelecionada(null);
        setErroLogin('Sessão encerrada ou expirada. Faça login novamente.');
        return;
      }
      if (dados?.status === 403) {
        const estado = await consultarDispositivo().catch(() => null);
        if (estado && !estado.pareado) {
          setCameraAtiva(false); setReservaSelecionada(null);
          setAgenda({ sala: null, data: dataHoje, reservas: [], aviso: '' });
          setErroPareamento('Dispositivo revogado ou não pareado. Informe um novo código.');
          setEstadoDispositivo('nao-pareado');
          return;
        }
      }
      setAgenda({
        sala: dados?.sala ?? null,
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
  }, [dataHoje, token]);

  useEffect(() => {
    consultarDispositivo().then((dados) => setEstadoDispositivo(dados.pareado ? 'pareado' : 'nao-pareado')).catch(() => setEstadoDispositivo('erro'));
  }, []);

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
          qrConteudo,
          reservaIdEsperada: reservaSelecionada?.reserva_id ?? reservaSelecionada?.id ?? null,
          token,
        });

        if (resultado?.status === 401) {
          setToken(''); setSessaoFuncionario(false); setCameraAtiva(false); setReservaSelecionada(null);
          setErroLogin('Sessão encerrada ou expirada. Faça login novamente.');
          return;
        }
        if (resultado?.status === 403) {
          const estado = await consultarDispositivo().catch(() => null);
          if (estado && !estado.pareado) {
            setCameraAtiva(false); setReservaSelecionada(null);
            setAgenda({ sala: null, data: dataHoje, reservas: [], aviso: '' });
            setErroPareamento('Dispositivo revogado ou não pareado. Informe um novo código.');
            setEstadoDispositivo('nao-pareado');
            return;
          }
        }
        if (resultado?.liberado) {
          setStatusPorta({
            tipo: 'aberto',
            mensagem: `Porta aberta — ${resultado?.reserva?.salaNome || agenda?.sala?.nome || 'sala vinculada'}`,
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
    [processando, reservaSelecionada?.reserva_id, reservaSelecionada?.id, agenda?.sala?.nome, atualizarAgenda, token]
  );

  const sala = agenda?.sala ?? { nome: 'Sala não disponível' };
  const etiquetaSala = sala.nome || 'Sala não disponível';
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
    setAgenda({ sala: null, data: dataHoje, reservas: [], aviso: '' });
    if (anterior && sessaoFuncionario) { try { await encerrarSessao(anterior); } catch { /* sessão local descartada */ } }
  }

  if (estadoDispositivo !== 'pareado') return (
    <main className="login-layout"><section className="login-card" aria-labelledby="parear-titulo">
      <div className="login-marca"><span className="login-marca-icone" aria-hidden="true"><IconeCalendario /></span><span>Biblioteca UFMA<small>PORTA-SALA</small></span></div>
      <h1 id="parear-titulo">Configuração do dispositivo</h1>
      {estadoDispositivo === 'verificando' ? <p className="login-subtitulo">Verificando dispositivo…</p> : estadoDispositivo === 'erro' ? <p className="login-erro" role="alert">Não foi possível verificar o dispositivo. Recarregue a página.</p> : <><p className="login-subtitulo">Dispositivo não pareado. Informe o código fornecido pelo administrador.</p><form className="login-form" onSubmit={async (event) => { event.preventDefault(); setPareando(true); setErroPareamento(''); try { await parearDispositivo(codigoPareamento); setCodigoPareamento(''); const estado = await consultarDispositivo(); if (!estado.pareado) throw new Error('O navegador não aceitou a credencial. Verifique se a conexão usa HTTPS.'); setEstadoDispositivo('pareado'); } catch (erro) { setCodigoPareamento(''); setErroPareamento(erro.message); } finally { setPareando(false); } }}><label htmlFor="codigo-pareamento">Código de pareamento</label><input id="codigo-pareamento" type="password" value={codigoPareamento} onChange={(e) => setCodigoPareamento(e.target.value)} autoComplete="off" required />{erroPareamento && <p className="login-erro" role="alert">{erroPareamento}</p>}<button className="login-entrar" type="submit" disabled={pareando}>{pareando ? 'Pareando…' : 'Parear dispositivo'}</button></form></>}
    </section></main>
  );

  if (!sessaoFuncionario) return (
    <main className="login-layout">
      <section className="login-card" aria-labelledby="login-titulo">
        <div className="login-marca"><span className="login-marca-icone" aria-hidden="true"><IconeCalendario /></span><span>Biblioteca UFMA<small>PORTA-SALA</small></span></div>
        <h1 id="login-titulo">Acesso do funcionário</h1>
        <p className="login-subtitulo">Entre com suas credenciais institucionais</p>
        <p className="login-subtitulo" role="status">Dispositivo pareado.</p>
        <form className="login-form" onSubmit={login}>
          <label htmlFor="email">E-mail institucional</label>
          <input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" placeholder="nome@ufma.br" required />
          <label htmlFor="senha">Senha</label>
          <div className="login-senha"><input id="senha" type={mostrarSenha ? 'text' : 'password'} value={senha} onChange={(e) => setSenha(e.target.value)} autoComplete="current-password" required /><button type="button" onClick={() => setMostrarSenha(!mostrarSenha)} aria-label={mostrarSenha ? 'Ocultar senha' : 'Mostrar senha'}>{mostrarSenha ? 'Ocultar' : 'Mostrar'}</button></div>
          {erroLogin && <p className="login-erro" role="alert">{erroLogin}</p>}
          <button className="login-entrar" type="submit" disabled={entrando}>{entrando && <span className="login-spinner" aria-hidden="true" />}{entrando ? 'Entrando…' : 'Entrar'}</button>
        </form>
      </section>
    </main>
  );

  return (
    <main className="porta-layout">
      <div className="porta-sessao"><button type="button" onClick={sair}>Sair</button></div>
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
