export function interpretarQrCode(rawValor) {
  if (!rawValor || typeof rawValor !== 'string') {
    return { ok: false, motivo: 'QR Code vazio ou inválido.' };
  }

  try {
    const parsed = JSON.parse(rawValor.trim());
    if (parsed?.tipo !== 'ACESSO_SALA_RESERVA' || !parsed?.reservaId) {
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
  if (salaIdEsperada && salaReserva && String(salaReserva) !== String(salaIdEsperada)) {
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

  if (agoraMs > fimMs) {
    return { permitido: false, motivo: 'O horário desta reserva já encerrou.' };
  }

  return { permitido: true, motivo: 'Acesso autorizado. Porta liberada.' };
}