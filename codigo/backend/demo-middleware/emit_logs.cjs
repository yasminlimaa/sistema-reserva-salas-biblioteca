/** @format */

const amqp = require("amqplib");

function getAmqpUrl() {
  const amqpUrl = process.env.AMQP_URL?.trim();

  if (!amqpUrl) {
    throw new Error(
      "AMQP_URL não foi definida. Configure a variável de ambiente antes de executar o publicador.",
    );
  }

  return amqpUrl;
}

// Este arquivo representa o serviço de reservas onde irá publicar um evento dizendo "reserva confirmada"

async function main() {
  const connection = await amqp.connect(getAmqpUrl());
  const channel = await connection.createChannel();

  const exchange = "logs";
  await channel.assertExchange(exchange, "fanout", { durable: false });

  const event = {
    event_id: "demo-001",
    event_type: "reserva.confirmada",
    reservation_id: "reserva-demo",
    simulated: true,
  };

  const eventText = JSON.stringify(event);
  const buffer = Buffer.from(eventText);

  channel.publish(exchange, "", buffer);
  console.log("Publicação solicitada: ", eventText);

  setTimeout(() => {
    connection.close().catch((error) => {
      console.error("Erro ao fechar conexão: ", error);
      process.exitCode = 1;
    });
  }, 500);
}

main().catch((error) => {
  console.error("Ocorreu um erro: ", error);
  process.exitCode = 1;
});
