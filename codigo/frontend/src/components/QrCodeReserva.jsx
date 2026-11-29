import { useEffect, useState } from 'react';
import { QRCodeCanvas } from 'qrcode.react';
import { reservaPermiteQrCode } from '../services/qrcode/index.js';
import './QrCodeReserva.css';

export default function QrCodeReserva({ reserva, token }) {
  const [expandido, setExpandido] = useState(false);
  const [valorQr, setValorQr] = useState('');
  const [erro, setErro] = useState('');

  async function emitir() {
    setErro('');
    try {
      const base = (import.meta.env.VITE_PORTA_API_URL || '/api/porta').replace(/\/$/, '');
      const resposta = await fetch(`${base}/porta/reservas/${encodeURIComponent(reserva.id ?? reserva.reserva_id)}/qrcode`, { method: 'POST', headers: { authorization: `Bearer ${token}` } });
      const dados = await resposta.json();
      if (!resposta.ok || !dados.qrConteudo) throw new Error('Não foi possível emitir o QR Code.');
      setValorQr(dados.qrConteudo);
      setExpandido(true);
    } catch { setErro('Não foi possível emitir o QR Code.'); }
  }

  useEffect(() => {
    if (!expandido) return;

    function aoPressionarTecla(evento) {
      if (evento.key === 'Escape') {
        setExpandido(false);
      }
    }

    window.addEventListener('keydown', aoPressionarTecla);
    return () => window.removeEventListener('keydown', aoPressionarTecla);
  }, [expandido]);

  if (!reservaPermiteQrCode(reserva)) {
    return null;
  }

  const nomeSala = reserva.salaNome ?? reserva.sala ?? reserva.nomeSala ?? 'Sala reservada';

  return (
    <>
      <div className="qr-reserva-box">
        <button
          type="button"
          className="qr-reserva-gatilho"
          onClick={emitir}
          aria-label={`Expandir QR Code de acesso para ${nomeSala}`}
          title="Toque para ampliar o QR Code"
        >
          {valorQr ? <QRCodeCanvas value={valorQr} size={84} level="H" bgColor="#ffffff" fgColor="#0f172a" /> : 'Gerar QR Code'}
        </button>
        <span className="qr-reserva-legenda">Toque para ampliar</span>
        {erro && <span role="alert">{erro}</span>}
      </div>

      {expandido && (
        <div
          className="qr-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`QR Code ampliado — ${nomeSala}`}
          onClick={() => setExpandido(false)}
        >
          <div
            className="qr-modal-card"
            onClick={(evento) => evento.stopPropagation()}
          >
            <h3 className="qr-modal-titulo">{nomeSala}</h3>
            {reserva.id && (
              <p className="qr-modal-subtitulo">Reserva #{reserva.id}</p>
            )}

            <div className="qr-modal-canvas">
              <QRCodeCanvas
                value={valorQr}
                size={248}
                level="H"
                bgColor="#ffffff"
                fgColor="#0f172a"
              />
            </div>

            <p className="qr-modal-dica">
              Aproxime a tela do celular da câmera na porta da sala para leitura.
            </p>

            <button
              type="button"
              className="qr-modal-fechar"
              onClick={() => setExpandido(false)}
            >
              Fechar
            </button>
          </div>
        </div>
      )}
    </>
  );
}
