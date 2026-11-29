const rawBaseUrl = import.meta.env.VITE_PORTA_API_URL;
const PORTA_BASE_URL = (
  rawBaseUrl && rawBaseUrl.trim() !== '' ? rawBaseUrl : '/api/porta'
).replace(/\/$/, '');

export async function buscarAcessosQrRecentes({ dataIso, sinal } = {}) {
  const params = new URLSearchParams();
  if (dataIso) params.set('data', dataIso);

  const query = params.toString();
  const url = `${PORTA_BASE_URL}/porta/leituras-qr${query ? `?${query}` : ''}`;

  try {
    const resposta = await fetch(url, {
      signal: sinal ?? AbortSignal.timeout(4000),
    });
    if (!resposta.ok) return [];
    const dados = await resposta.json().catch(() => ({}));
    return Array.isArray(dados?.leituras) ? dados.leituras : [];
  } catch {
    return [];
  }
}

export function obterLeituraQrParaItem(item, leituras = []) {
  if (!item || !Array.isArray(leituras) || leituras.length === 0) return null;

  const reservaId = item.reservaId ?? item.reserva_id ?? null;
  if (reservaId) {
    const porReserva = leituras.find((l) => String(l.reservaId) === String(reservaId));
    if (porReserva) return porReserva;
  }

  const salaId = item.salaId ?? item.sala_id ?? null;
  if (salaId) {
    return leituras.find((l) => String(l.salaId) === String(salaId)) ?? null;
  }

  return null;
}