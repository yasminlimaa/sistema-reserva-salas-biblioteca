/** @format */

const amqp = require("amqplib");

function getAmqpUrl() {
  const amqpUrl = process.env.AMQP_URL?.trim();

  if (!amqpUrl) {
    throw new Error(
      "AMQP_URL não foi definida. Configure a variável de ambiente antes de executar o consumidor.",
    );
  }

  return amqpUrl;
}
// O padrão utilizado é o Publish/Subscribe
// Este arquivo representa o serviço de notificações onde irá receber o evento enviado pelo middleware (RabbitMQ)

async function main() {
  const connection = await amqp.connect(getAmqpUrl());

  const channel = await connection.createChannel();

  console.log("Conexão e canal abertos");

  const exchange = "logs";

  await channel.assertExchange(exchange, "fanout", { durable: false });

  const queueInfo = await channel.assertQueue("", { exclusive: true });

  await channel.bindQueue(queueInfo.queue, exchange, "");

  await channel.consume(
    queueInfo.queue,
    function (msg) {
      if (msg === null) {
        return;
      }
      console.log(msg.content.toString());
    },
    { noAck: true },
  );

  console.log("Aguardando mensagens na fila:", queueInfo.queue); // nome da queue está em queueInfo.queue
}

main().catch((error) => {
  console.error("Ocorreu um erro:", error);
  process.exitCode = 1;
});
