export function reservaPermiteQrCode(reserva) {
  if (!reserva) return false;
  const status = String(reserva.status ?? '').toLowerCase();
  return status === 'confirmada';
}
