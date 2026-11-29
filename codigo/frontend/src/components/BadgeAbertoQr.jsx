// codigo/frontend/src/components/BadgeAbertoQr.jsx
import './BadgeAbertoQr.css';

function formatarHoraLeitura(iso) {
  if (!iso) return '';
  const data = new Date(iso);
  if (Number.isNaN(data.getTime())) return '';
  return data.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

export default function BadgeAbertoQr({ leitura }) {
  if (!leitura) return null;

  const hora = formatarHoraLeitura(leitura.liberadoEm);

  return (
    <span
      className="badge-aberto-qr"
      title={hora ? `Porta liberada via QR Code às ${hora}` : 'Porta liberada via QR Code'}
    >
      Aberto via QR Code{hora ? ` • ${hora}` : ''}
    </span>
  );
}
