const amqp = require('amqplib');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { performance } = require('node:perf_hooks');
const fs = require('node:fs/promises');

const counts = process.argv.slice(2).map(Number);
const batchSize = 25;
const prefetch = 25;
const timeoutMs = 30000;

function percentile(sorted, p) {
  return sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)];
}

async function scenario(connection, count) {
  const id = randomUUID();
  const exchange = `benchmark.reservas.${id}`;
  const queue = `benchmark.reservas.${id}`;
  const publisher = await connection.createConfirmChannel();
  const consumer = await connection.createChannel();
  const sent = new Map();
  const received = new Set();
  const latencies = [];
  let duplicates = 0;
  let errors = 0;
  let returned = false;
  let timer;
  let rejectCompletion;
  const connectionError = () => rejectCompletion(new Error('Erro de conexão AMQP'));
  const connectionClose = () => rejectCompletion(new Error('Conexão fechada'));
  const done = new Promise((resolve, reject) => {
    rejectCompletion = reject;
    timer = setTimeout(() => reject(new Error('Prazo do cenário excedido')), timeoutMs);
    consumer.on('error', reject);
    consumer.on('close', () => reject(new Error('Canal consumidor fechado')));
    publisher.on('error', reject);
    connection.on('error', connectionError);
    connection.on('close', connectionClose);
    consumer.on('benchmark-complete', resolve);
  });
  // Observa rejeições enquanto o publicador ainda está trabalhando.
  done.catch(() => {});
  try {
    await publisher.assertExchange(exchange, 'direct', { durable: true, autoDelete: true });
    await consumer.assertQueue(queue, { durable: true, arguments: { 'x-expires': 60000 } });
    await consumer.bindQueue(queue, exchange, 'reserva.confirmada');
    await consumer.prefetch(prefetch);
    publisher.on('return', () => { returned = true; rejectCompletion(new Error('Mensagem não roteada')); });
    const subscription = await consumer.consume(queue, (message) => {
      if (!message) { rejectCompletion(new Error('Consumo cancelado')); return; }
      try {
        const event = JSON.parse(message.content.toString());
        const started = sent.get(event.event_id);
        if (started === undefined) throw new Error('Evento inesperado');
        if (received.has(event.event_id)) duplicates++;
        else { received.add(event.event_id); latencies.push(performance.now() - started); }
        consumer.ack(message);
        if (received.size === count) consumer.emit('benchmark-complete');
      } catch {
        errors++;
        consumer.nack(message, false, false);
        rejectCompletion(new Error('Falha ao processar mensagem'));
      }
    }, { noAck: false });
    const start = performance.now();
    for (let i = 0; i < count; i++) {
      const eventId = `${id}.${i}`;
      sent.set(eventId, performance.now());
      const payload = { event_id: eventId, event_type: 'reserva.confirmada', reservation_id: `sintetica-${i}`, simulated: true };
      const writable = publisher.publish(exchange, 'reserva.confirmada', Buffer.from(JSON.stringify(payload)), {
        persistent: true, mandatory: true, contentType: 'application/json', messageId: eventId,
      });
      if (!writable) await Promise.race([once(publisher, 'drain'), done.then(() => { throw new Error('Consumo terminou durante backpressure'); })]);
      if ((i + 1) % batchSize === 0 || i + 1 === count) await Promise.race([publisher.waitForConfirms(), done.then(() => new Promise(() => {}))]);
      if (returned) throw new Error('Mensagem não roteada');
    }
    await done;
    // Aguardar o cancelamento garante que entregas já enviadas ao consumidor sejam observadas.
    await consumer.cancel(subscription.consumerTag);
    const elapsed = performance.now() - start;
    latencies.sort((a, b) => a - b);
    return { count, received: received.size, duplicates, errors, elapsed, rate: count / (elapsed / 1000), mean: latencies.reduce((a, b) => a + b, 0) / latencies.length, p95: percentile(latencies, .95), max: latencies.at(-1) };
  } finally {
    clearTimeout(timer);
    connection.off('error', connectionError);
    connection.off('close', connectionClose);
    await consumer.close().catch(() => {});
    await publisher.close().catch(() => {});
  }
}

async function main() {
  if (!process.env.AMQP_URL?.trim()) throw new Error('Defina AMQP_URL no ambiente');
  if (!counts.length || counts.some(n => !Number.isInteger(n) || n < 1 || n > 1000)) {
    throw new Error('Informe quantidades inteiras entre 1 e 1000');
  }
  const results = [];
  const connection = await amqp.connect(process.env.AMQP_URL.trim(), { timeout: 10000 });
  try {
    for (const count of counts) {
      const result = await scenario(connection, count);
      results.push(result);
      console.log(`Cenário ${count}: recebidas=${result.received}, duplicadas=${result.duplicates}, erros=${result.errors}, tempo=${result.elapsed.toFixed(1)} ms, taxa=${result.rate.toFixed(1)} msg/s, latência p95=${result.p95.toFixed(1)} ms`);
      if (result.received !== count || result.duplicates || result.errors) throw new Error('Integridade do cenário falhou');
    }
  } finally { await connection.close().catch(() => {}); }
  const rows = results.map(r => `| ${r.count} | ${r.received} | ${r.duplicates} | ${r.errors} | ${r.elapsed.toFixed(1)} | ${r.rate.toFixed(1)} | ${r.mean.toFixed(1)} | ${r.p95.toFixed(1)} | ${r.max.toFixed(1)} |`).join('\n');
  const report = `# Benchmark RabbitMQ local\n\nData UTC: ${new Date().toISOString()}\n\nUma conexão, um publicador e um consumidor; lotes de até ${batchSize} confirmações, prefetch ${prefetch}. Mensagens persistentes, ACK manual e dados sintéticos. Latência medida no mesmo processo entre publicação e recebimento, incluindo espera no broker; processamento é apenas validação e ACK. Tempo total inclui publicação, recebimento e cancelamento do consumidor, exclui conexão e criação da topologia.\n\n| Enviadas | Recebidas únicas | Duplicadas | Erros | Tempo (ms) | msg/s | Média (ms) | p95 (ms) | Máxima (ms) |\n|---:|---:|---:|---:|---:|---:|---:|---:|---:|\n${rows}\n\n## Reprodução no PowerShell\n\nConfigure AMQP_URL na sessão, sem registrar credenciais, e execute em codigo/backend/demo-middleware:\n\n\`\`\`powershell\nnode .\\benchmark.cjs 10 100 500 1000\n\`\`\`\n\nCada fila tem nome aleatório e expira após 60 segundos sem uso; o exchange é removido automaticamente após o desaparecimento da fila. Resultados refletem somente AMQP local, sem banco ou serviços reais.\n`;
  const filename = `benchmark-resultado-${randomUUID()}.md`;
  await fs.writeFile(filename, report, { flag: 'wx' });
  console.log(`Relatório: ${filename}`);
}

main().catch(() => {
  console.error('Benchmark interrompido. Verifique AMQP_URL, conexão, permissões e limites do broker; nenhum cenário posterior foi executado.');
  process.exitCode = 1;
});
