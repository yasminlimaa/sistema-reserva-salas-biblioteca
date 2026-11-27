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

export async function startConsumer({ amqpUrl, repository, onEvent = () => {}, shouldStop = () => false }) {
  const connection = await amqp.connect(amqpUrl, { timeout: 10_000 });
  let channel;
  let closing = false;
  let closePromise;
  let consumerTag;
  let abandoned = false;
  let deliveryFailure;
  const active = new Set();
  async function close() {
    if (closePromise) return closePromise;
    closing = true;
    closePromise = (async () => {
      let timer;
      let failure;
      try {
        // Limite igual ao timeout existente de operações de encaminhamento.
        await Promise.race([
          (async () => {
            if (consumerTag) await channel.cancel(consumerTag);
            await Promise.all([...active]);
            if (deliveryFailure) throw new Error('PROCESSAMENTO_INCOMPLETO');
          })(),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('TIMEOUT_DRENAGEM')), 10_000); }),
        ]);
      } catch (error) { failure = error; abandoned = true; }
      finally { clearTimeout(timer); }
      try {
        let closeTimer;
        try {
          await Promise.race([connection.close(), new Promise((_, reject) => {
            closeTimer = setTimeout(() => reject(new Error('TIMEOUT_FECHAMENTO')), 1_000);
          })]);
        } finally { clearTimeout(closeTimer); }
      } catch (error) {
        abandoned = true;
        connection.connection.stream.destroy();
        failure ||= error;
      }
      if (failure) throw failure;
    })();
    return closePromise;
  }
  async function fail() {
    if (closing) return;
    try { await close(); } catch { /* notificar falha abaixo */ }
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
    if (shouldStop()) return { connection, channel, close };
    const guardedChannel = new Proxy(channel, { get(target, prop) {
      if (prop === 'ack') return message => { if (!abandoned) target.ack(message); };
      const value = target[prop];
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    const subscription = await channel.consume(notificationQueue, (message) => {
      if (!message) { void fail(); return; }
      // Se o shutdown chegou durante a inscrição, não confirme a entrega.
      if (shouldStop()) return;
      const work = (async () => {
        try { onEvent(await processDelivery(guardedChannel, message, repository)); }
        catch { deliveryFailure = true; if (!closing) void fail(); }
      })();
      active.add(work);
      void work.finally(() => active.delete(work));
    }, { noAck: false });
    consumerTag = subscription.consumerTag;
    return { connection, channel, close };
  } catch (error) { await close(); throw error; }
}
