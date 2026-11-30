const rawBaseUrl = import.meta.env.VITE_PORTA_API_URL
const BASE_URL = (
  rawBaseUrl && rawBaseUrl.trim() !== '' ? rawBaseUrl : '/api/porta'
).replace(/\/$/, '')

export async function carregarAgendaDaPorta(salaId, dataIso, token) {
  const params = new URLSearchParams()
  if (dataIso) params.set('data', dataIso)

  try {
    const resposta = await fetch(
      `${BASE_URL}/porta/${encodeURIComponent(salaId)}/dia?${params.toString()}`,
      { headers: token ? { authorization: `Bearer ${token}` } : {} }
    )
    const dados = await resposta.json().catch(() => ({}))

    if (!resposta.ok) {
      return {
        sala: { id: salaId, nome: `Sala ${salaId}` },
        data: dataIso,
        reservas: [],
        aviso: dados.erro || `Serviço da porta retornou HTTP ${resposta.status}.`,
      }
    }

    return {
      sala: dados.sala ?? { id: salaId, nome: `Sala ${salaId}` },
      data: dados.data ?? dataIso,
      reservas: Array.isArray(dados.reservas) ? dados.reservas : [],
      aviso: '',
    }
  } catch {
    return {
      sala: { id: salaId, nome: `Sala ${salaId}` },
      data: dataIso,
      reservas: [],
      aviso: 'API da porta offline — exibindo dados locais da sala.',
    }
  }
}

export async function enviarQrCodeParaPorta({ salaId, qrConteudo, reservaIdEsperada, token }) {
  const resposta = await fetch(`${BASE_URL}/porta/validar-qr`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ salaId, qrConteudo, reservaIdEsperada }),
  })
  const dados = await resposta.json().catch(() => ({}))
  return { status: resposta.status, ...dados }
}
