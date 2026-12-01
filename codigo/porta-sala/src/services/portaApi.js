const rawBaseUrl = import.meta.env.VITE_PORTA_API_URL
const BASE_URL = (
  rawBaseUrl && rawBaseUrl.trim() !== '' ? rawBaseUrl : '/api/porta'
).replace(/\/$/, '')

export async function carregarAgendaDaPorta(dataIso, token) {
  const params = new URLSearchParams()
  if (dataIso) params.set('data', dataIso)

  try {
    const resposta = await fetch(
      `${BASE_URL}/porta/dia?${params.toString()}`,
      {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: token ? { authorization: `Bearer ${token}` } : {},
      }
    )
    const dados = await resposta.json().catch(() => ({}))

    if (!resposta.ok) {
      return {
        status: resposta.status,
        sala: null,
        data: dataIso,
        reservas: [],
        aviso: dados.erro || `Serviço da porta retornou HTTP ${resposta.status}.`,
      }
    }

    return {
      status: resposta.status,
      sala: dados.sala ?? null,
      data: dados.data ?? dataIso,
      reservas: Array.isArray(dados.reservas) ? dados.reservas : [],
      aviso: '',
    }
  } catch {
    return {
      status: 0,
      sala: null,
      data: dataIso,
      reservas: [],
      aviso: 'API da porta offline — exibindo dados locais da sala.',
    }
  }
}

export async function enviarQrCodeParaPorta({ qrConteudo, reservaIdEsperada, token }) {
  const resposta = await fetch(`${BASE_URL}/porta/validar-qr`, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ qrConteudo, reservaIdEsperada }),
  })
  const dados = await resposta.json().catch(() => ({}))
  return { status: resposta.status, ...dados }
}

export async function consultarDispositivo() {
  const resposta = await fetch(`${BASE_URL}/porta/dispositivo`, { credentials: 'same-origin', cache: 'no-store' });
  if (!resposta.ok) throw new Error('Não foi possível verificar o dispositivo.');
  return resposta.json();
}

export async function parearDispositivo(codigo) {
  const resposta = await fetch(`${BASE_URL}/porta/parear`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ codigo }), cache: 'no-store' });
  const dados = await resposta.json().catch(() => ({}));
  if (!resposta.ok) throw new Error(dados.erro || 'Não foi possível parear o dispositivo.');
  return dados;
}
