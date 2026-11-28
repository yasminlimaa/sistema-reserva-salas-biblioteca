const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const amqp = require('amqplib');

test('fila durável mantém mensagem persistente e reentrega sem ACK', { skip: !process.env.AMQP_URL, timeout: 20000 }, async () => {
  const connection = await amqp.connect(process.env.AMQP_URL);
  const queue = `teste.confiabilidade.${randomUUID()}`;
  try {
    const publisher = await connection.createConfirmChannel();
    await publisher.assertQueue(queue, { durable: true, arguments: { 'x-expires': 60000 } });
    publisher.sendToQueue(queue, Buffer.from('evento-sintetico'), { persistent: true });
    await publisher.waitForConfirms();
    await publisher.close();

    const first = await connection.createChannel();
    const delivery = await first.get(queue, { noAck: false });
    assert.ok(delivery);
    assert.equal(delivery.properties.deliveryMode, 2);
    assert.equal(delivery.content.toString(), 'evento-sintetico');
    await first.close();

    const second = await connection.createChannel();
    const redelivery = await second.get(queue, { noAck: false });
    assert.ok(redelivery);
    assert.equal(redelivery.fields.redelivered, true);
    second.ack(redelivery);
    assert.equal(await second.get(queue, { noAck: false }), false);
    await second.close();
  } finally {
    await connection.close();
  }
});
