import { useEffect, useRef, useState } from 'react';
import { Html5Qrcode } from 'html5-qrcode';

export default function LeitorCameraQr({
  ativa = false,
  pausado = false,
  onLeitura,
  onFechar,
}) {
  const containerId = 'leitor-qr-camera-porta';
  const [estadoCamera, setEstadoCamera] = useState('Aguardando seleção de reserva');
  const [erroCamera, setErroCamera] = useState('');

  const ultimoCodigoRef = useRef({ texto: '', tempo: 0 });
  const callbackRef = useRef(onLeitura);
  callbackRef.current = onLeitura;

  useEffect(() => {
    if (!ativa) {
      setErroCamera('');
      setEstadoCamera('Câmera desligada — selecione uma reserva para ler o QR Code.');
      return;
    }

    let cancelado = false;
    let rodando = false;
    const scanner = new Html5Qrcode(containerId);

    setErroCamera('');
    setEstadoCamera('Solicitando acesso à câmera…');

    scanner
      .start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: { width: 220, height: 220 } },
        (textoDecodificado) => {
          if (cancelado || pausado) return;
          const agora = Date.now();
          const mesmoCodigoRecente =
            ultimoCodigoRef.current.texto === textoDecodificado &&
            agora - ultimoCodigoRef.current.tempo < 3000;

          if (mesmoCodigoRecente) return;
          ultimoCodigoRef.current = { texto: textoDecodificado, tempo: agora };
          setEstadoCamera('QR Code detectado! Validando acesso…');
          callbackRef.current?.(textoDecodificado);
        },
        () => {}
      )
      .then(() => {
        if (cancelado) {
          return scanner.stop().catch(() => {});
        }
        rodando = true;
        setEstadoCamera('Câmera ativa — mostre o QR Code do celular');
      })
      .catch((err) => {
        if (cancelado) return;
        const msg =
          err?.message ||
          'Não foi possível acessar a câmera. Verifique a permissão do navegador ou use localhost/HTTPS.';
        setErroCamera(msg);
        setEstadoCamera('Câmera indisponível');
      });

    return () => {
      cancelado = true;
      if (rodando) {
        rodando = false;
        scanner
          .stop()
          .then(() => scanner.clear())
          .catch(() => {});
      } else {
        try {
          scanner.clear();
        } catch {
          // Ignora se ainda não estava inicializado
        }
      }
    };
  }, [ativa, pausado]);

  if (!ativa) {
    return (
      <div className="leitor-camera-box leitor-camera-inativa">
        <p className="leitor-camera-status">{estadoCamera}</p>
        <p className="leitor-camera-dica">
          Escolha uma reserva na lista ao lado para ativar a câmera e ler o QR Code.
        </p>
      </div>
    );
  }

  return (
    <div className="leitor-camera-box">
      <div className="leitor-camera-topo">
        <span className="leitor-camera-status">{estadoCamera}</span>
        {onFechar && (
          <button type="button" className="porta-btn-atualizar" onClick={onFechar}>
            Desligar câmera
          </button>
        )}
      </div>

      <div id={containerId} />

      {erroCamera ? (
        <p className="leitor-camera-erro" role="alert">
          {erroCamera}
        </p>
      ) : (
        <p className="leitor-camera-dica">
          Aproxime o QR Code ampliado do celular da câmera.
        </p>
      )}
    </div>
  );
}