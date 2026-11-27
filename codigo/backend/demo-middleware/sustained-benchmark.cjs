const amqp = require('amqplib');
const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { setTimeout: delay } = require('node:timers/promises');
const fs = require('node:fs/promises');

async function run() {
  const [duration = 30, rate = 100, consumers = 1] = process.argv.slice(2).map(Number);
  if (![duration, rate, consumers].every(Number.isInteger) || duration < 1 || duration > 30 || rate < 1 || rate > 1000 || ![1, 2].includes(consumers)) throw new Error('Parâmetros inválidos');
  if (!process.env.AMQP_URL?.trim()) throw new Error('AMQP_URL ausente');
  const id = randomUUID();
  const resource = `benchmark.sustentado.${id}`;
  const maxPending = 100;
  const pending = new Map();
  const latencies = [];
  let sent = 0, confirmed = 0, received = 0, duplicates = 0, errors = 0, peak = 0;
  let failure = null;
  let connection, publisher;
  const channels = [];
  const seen = new Set();
  const fail = message => { if (!failure) failure = message; };
  try {
    connection = await amqp.connect(process.env.AMQP_URL.trim(), { timeout: 10000 });
    connection.on('error', () => fail('Erro de conexão'));
    connection.on('close', () => fail('Conexão fechada'));
    publisher = await connection.createConfirmChannel();
    publisher.on('error', () => fail('Erro no canal publicador'));
    publisher.on('close', () => fail('Canal publicador fechado'));
    publisher.on('return', () => fail('Mensagem não roteada'));
    await publisher.assertExchange(resource, 'direct', { durable: true, autoDelete: true });
    await publisher.assertQueue(resource, { durable: true, arguments: { 'x-expires': 60000 } });
    await publisher.bindQueue(resource, resource, 'reserva.confirmada');
    for (let i = 0; i < consumers; i++) {
      const channel = await connection.createChannel();
      channels.push(channel);
      channel.on('error', () => fail('Erro no consumidor'));
      channel.on('close', () => fail('Canal consumidor fechado'));
      await channel.prefetch(25);
      await channel.consume(resource, msg => {
        if (!msg) { fail('Consumo cancelado'); return; }
        try {
          const event = JSON.parse(msg.content.toString());
          if (seen.has(event.event_id)) duplicates++;
          else {
            const start = pending.get(event.event_id);
            if (start === undefined) throw new Error('Evento desconhecido');
            seen.add(event.event_id); pending.delete(event.event_id); received++;
            latencies.push(performance.now() - start);
          }
          channel.ack(msg);
        } catch { errors++; channel.nack(msg, false, false); fail('Erro no processamento'); }
      }, { noAck: false });
    }
    const start = performance.now();
    const end = start + duration * 1000;
    let maxUnconfirmed = 0, unconfirmed = 0;
    while (performance.now() < end && !failure) {
      const now = performance.now();
      const scheduled = start + sent * 1000 / rate;
      if (now < scheduled) { await delay(Math.min(10, scheduled - now)); continue; }
      if (pending.size >= maxPending || unconfirmed >= maxPending) { fail('Limite de pendências atingido; possível saturação'); break; }
      const eventId = `${id}.${sent}`;
      pending.set(eventId, performance.now());
      const payload = Buffer.from(JSON.stringify({ event_id: eventId, event_type: 'reserva.confirmada', reservation_id: `sintetica-${sent}`, simulated: true }));
      sent++; unconfirmed++;
      peak = Math.max(peak, pending.size);
      maxUnconfirmed = Math.max(maxUnconfirmed, unconfirmed);
      const writable = publisher.publish(resource, 'reserva.confirmada', payload, { persistent: true, mandatory: true, messageId: eventId }, err => {
        unconfirmed--;
        if (err) { errors++; fail('Publicação não confirmada'); } else confirmed++;
      });
      if (!writable) { fail('Buffer do publicador cheio; possível saturação'); break; }
    }
    const publicationMs = performance.now() - start;
    const drainDeadline = performance.now() + 10000;
    while (!failure && (pending.size || unconfirmed) && performance.now() < drainDeadline) await delay(10);
    if (pending.size || unconfirmed) fail('Prazo de drenagem excedido');
    const totalMs = performance.now() - start;
    // checkQueue cria uma barreira de protocolo após os ACKs enviados neste canal.
    for (const channel of channels) await channel.checkQueue(resource);
    const state = await publisher.checkQueue(resource);
    latencies.sort((a, b) => a - b);
    const pct = p => latencies.length ? latencies[Math.ceil(latencies.length * p) - 1] : null;
    const result = { duration, rate, consumers, sent, confirmed, received, duplicates, errors, pending: pending.size, unconfirmed, brokerReady: state.messageCount, peakPending: peak, maxUnconfirmed, publicationMs, totalMs, throughput: received / (totalMs / 1000), p95: pct(.95), p99: pct(.99), failure };
    const file = `sustentado-${id}.md`;
    const rows = Object.entries(result).map(([key, value]) => `| ${key} | ${typeof value === 'number' ? Number(value.toFixed(3)) : value ?? 'nenhuma'} |`).join('\n');
    await fs.writeFile(file, `# Benchmark sustentado\n\nUTC: ${new Date().toISOString()}\n\n| Métrica | Valor |\n|---|---:|\n${rows}\n\nLatência em ms: publicação até recebimento antes do ACK. Throughput: recebimentos únicos / tempo total, incluindo drenagem; duração de publicação e tempo total em ms. ACKs enviados são seguidos por barreira de protocolo nos canais. Recursos exclusivos; fila expira após 60 s sem uso.\n`, { flag: 'wx' });
    console.log(`Resultado: ${file}; enviadas=${sent}, recebidas=${received}, pendentes=${pending.size}, falha=${failure || 'nenhuma'}`);
    if (failure || errors || duplicates || sent !== received || sent !== confirmed || state.messageCount) process.exitCode = 1;
  } finally {
    for (const channel of channels) await channel.close().catch(() => {});
    await publisher?.close().catch(() => {});
    await connection?.close().catch(() => {});
  }
}

run().catch(() => { console.error('Benchmark interrompido: confira configuração, conexão e permissões; nenhuma credencial foi exibida.'); process.exitCode = 1; });
