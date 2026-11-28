export function construirPayloadQrReserva(reserva) {
  if (!reserva) return '';

  const payload = {
    tipo: 'ACESSO_SALA_RESERVA',
    versao: 1,
    reservaId: reserva.id ?? reserva.reservaId ?? reserva.codigo ?? null,
    salaId: reserva.salaId ?? reserva.sala_id ?? null,
    salaNome: reserva.salaNome ?? reserva.sala ?? reserva.nomeSala ?? null,
    inicio: reserva.inicio ?? reserva.dataInicio ?? reserva.horaInicio ?? null,
    fim: reserva.fim ?? reserva.dataFim ?? reserva.horaFim ?? null,
    geradoEm: new Date().toISOString(),
  };

  return JSON.stringify(payload);
}

export function reservaPermiteQrCode(reserva) {
  if (!reserva) return false;
  const status = String(reserva.status ?? '').toLowerCase();
  const bloqueados = ['cancelada', 'cancelado', 'recusada', 'expirada', 'concluida', 'concluída'];
  return !bloqueados.some((item) => status.includes(item));
}