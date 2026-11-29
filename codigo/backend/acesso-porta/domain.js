import { createHmac, timingSafeEqual } from 'node:crypto';

export function assinarQr(reservaId, salaId, segredo, agoraMs, validadeMs = 300_000) {
  const payload = Buffer.from(JSON.stringify({ tipo: 'ACESSO_SALA_RESERVA', versao: 2, reservaId, salaId, exp: Math.floor((agoraMs + validadeMs) / 1000) })).toString('base64url');
  const assinatura = createHmac('sha256', segredo).update(payload).digest('base64url');
  return `${payload}.${assinatura}`;
}

export function interpretarQrCode(rawValor, segredo, agoraMs = Date.now()) {
  if (!rawValor || typeof rawValor !== 'string') {
    return { ok: false, motivo: 'QR Code vazio ou inválido.' };
  }

  try {
    if (typeof segredo !== 'string' || Buffer.byteLength(segredo) < 32) return { ok: false, motivo: 'Assinatura não configurada.' };
    const partes = rawValor.trim().split('.');
    if (partes.length !== 2 || !partes.every(p => /^[A-Za-z0-9_-]+$/.test(p))) return { ok: false, motivo: 'QR Code inválido.' };
    const assinatura = Buffer.from(partes[1], 'base64url');
    const esperada = createHmac('sha256', segredo).update(partes[0]).digest();
    if (assinatura.length !== esperada.length || !timingSafeEqual(assinatura, esperada)) return { ok: false, motivo: 'Assinatura inválida.' };
    const parsed = JSON.parse(Buffer.from(partes[0], 'base64url').toString('utf8'));
    if (parsed?.tipo !== 'ACESSO_SALA_RESERVA' || parsed.versao !== 2 || typeof parsed.reservaId !== 'string' || typeof parsed.salaId !== 'string' || !Number.isSafeInteger(parsed.exp) || agoraMs >= parsed.exp * 1000) {
      return { ok: false, motivo: 'Formato de QR Code não reconhecido para acesso.' };
    }
    return {
      ok: true,
      dados: {
        reservaId: String(parsed.reservaId),
        salaId: parsed.salaId ? String(parsed.salaId) : null,
      },
    };
  } catch {
    return { ok: false, motivo: 'Conteúdo do QR Code não é um JSON válido.' };
  }
}

export function avaliarAcessoReserva({
  reserva,
  salaIdEsperada,
  agoraMs = Date.now(),
  toleranciaAntesMinutos = 15,
}) {
  if (!reserva) {
    return { permitido: false, motivo: 'Reserva não encontrada.' };
  }

  const status = String(reserva.status ?? '').toLowerCase();
  if (status !== 'confirmada') {
    return { permitido: false, motivo: `Reserva com status "${reserva.status || 'indisponível'}".` };
  }

  const salaReserva = reserva.salaId ?? reserva.sala_id ?? null;
  if (salaIdEsperada && (!salaReserva || String(salaReserva) !== String(salaIdEsperada))) {
    return { permitido: false, motivo: 'Este QR Code pertence a outra sala.' };
  }

  const inicioMs = Date.parse(reserva.inicio ?? reserva.dataInicio ?? '');
  const fimMs = Date.parse(reserva.fim ?? reserva.dataFim ?? '');

  if (Number.isNaN(inicioMs) || Number.isNaN(fimMs)) {
    return { permitido: false, motivo: 'Horário da reserva inválido.' };
  }

  const janelaInicioMs = inicioMs - toleranciaAntesMinutos * 60 * 1000;
  if (agoraMs < janelaInicioMs) {
    return {
      permitido: false,
      motivo: `Acesso liberado a partir de ${toleranciaAntesMinutos} min antes do início.`,
    };
  }

  // Reservas usam o intervalo [inicio, fim): no instante do fim a sala ja
  // pode ser utilizada pela reserva seguinte.
  if (agoraMs >= fimMs) {
    return { permitido: false, motivo: 'O horário desta reserva já encerrou.' };
  }

  return { permitido: true, motivo: 'Acesso autorizado. Porta liberada.' };
}
