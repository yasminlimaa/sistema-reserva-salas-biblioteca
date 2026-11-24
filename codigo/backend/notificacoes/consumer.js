import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import amqp from 'amqplib';
import { InvalidEventError } from './domain.js';

export const exchange = 'reservas.eventos';
export const notificationQueue = 'notificacoes.reservas';
export const errorQueue = 'notificacoes.reservas.erros';
export const routingKeys = ['reserva.confirmada', 'reserva.cancelada', 'reserva.alterada'];
const MAX_ATTEMPTS = 5;
const RETRY_DELAY_MS = 2_000;

async function forward(channel, message, queue, headers) {
  let timer;
  let returned = false;
  const onReturn = () => { returned = true; };
  channel.on('return', onReturn);
  try {
    let accepted;
    const confirmed = new Promise((resolve, reject) => {
      accepted = channel.sendToQueue(queue, message.content, {
        persistent: true, mandatory: true,
        contentType: message.properties?.contentType || 'application/octet-stream',
        messageId: message.properties?.messageId,
        headers,
      }, (error) => error || returned ? reject(new Error('ENCAMINHAMENTO_NAO_CONFIRMADO')) : resolve());
    });
    await Promise.race([
      Promise.all([confirmed, accepted ? Promise.resolve() : once(channel, 'drain')]),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('TIMEOUT_ENCAMINHAMENTO')), 10_000); }),
    ]);
    channel.ack(message);
  } finally {
    clearTimeout(timer);
    channel.off('return', onReturn);
  }
}

export async function processDelivery(channel, message, repository) {
  if (!message) return null;
  const headers = message.properties?.headers || {};
  const attempts = Number.isInteger(headers.attempts) && headers.attempts >= 0 ? headers.attempts : 0;
  const wait = Math.min(RETRY_DELAY_MS, Math.max(0, Number(headers.retry_at) - Date.now()) || 0);
  if (wait) await delay(wait);
  async function quarantine(reason) {
    await forward(channel, message, errorQueue, { ...headers, attempts: attempts + 1, reason, rejected_at: new Date().toISOString() });
    return { status: 'quarentena', motivo: reason };
  }
  let parsed;
  try { parsed = JSON.parse(message.content.toString('utf8')); }
  catch { return quarantine('JSON_INVALIDO'); }

  let result;
  try {
    result = await repository.recordEvent(parsed, message.properties?.messageId || null);
  } catch (error) {
    if (error instanceof InvalidEventError) return quarantine('EVENTO_INVALIDO');
    if (attempts + 1 >= MAX_ATTEMPTS) return quarantine('TENTATIVAS_ESGOTADAS');
    // Tentativa e prazo ficam na mensagem persistente; reiniciar o worker não zera a contagem.
    await forward(channel, message, notificationQueue, {
      ...headers, attempts: attempts + 1, retry_at: Date.now() + RETRY_DELAY_MS,
    });
    return { status: 'retry_agendado', tentativa: attempts + 1 };
  }
  channel.ack(message);
  return { status: result.duplicado ? 'duplicado_ignorado' : 'processado',
    event_id: result.aviso.event_id, aviso_id: result.aviso.aviso_id };
}

export async function startConsumer({ amqpUrl, repository, onEvent = () => {} }) {
  const connection = await amqp.connect(amqpUrl, { timeout: 10_000 });
  let channel;
  let closing = false;
  async function close() {
    if (closing) return;
    closing = true;
    // Fecha a conexão para devolver entregas sem ACK ao broker, inclusive confirm pendente.
    let timer;
    try {
      await Promise.race([connection.close(), new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('TIMEOUT_FECHAMENTO')), 1_000);
      })]);
    } catch {
      // shortcut: socket interno de amqplib 2.2.1; revalidar ao atualizar a dependência.
      connection.connection.stream.destroy();
    } finally { clearTimeout(timer); }
  }
  async function fail() {
    if (closing) return;
    await close();
    onEvent({ status: 'erro_consumidor', code: 'REINICIAR_CONSUMIDOR' });
  }
  connection.on('error', () => { void fail(); });
  connection.on('close', () => { if (!closing) void fail(); });
  try {
    channel = await connection.createConfirmChannel();
    channel.on('error', () => { void fail(); });
    await channel.assertExchange(exchange, 'topic', { durable: true });
    await channel.assertQueue(notificationQueue, { durable: true });
    await channel.assertQueue(errorQueue, { durable: true });
    for (const key of routingKeys) await channel.bindQueue(notificationQueue, exchange, key);
    // shortcut: espera de retry ocupa este consumidor por até 2s; separar fila se houver gargalo medido.
    await channel.prefetch(1);
    await channel.consume(notificationQueue, async (message) => {
      if (!message) { await fail(); return; }
      try { onEvent(await processDelivery(channel, message, repository)); }
      catch { await fail(); }
    }, { noAck: false });
    return { connection, channel, close };
  } catch (error) { await close(); throw error; }
}
