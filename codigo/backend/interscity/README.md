# Integração RabbitMQ → InterSCity (laboratório local)

O serviço usa o exchange `reservas.eventos` (topic) e uma fila própria. Não consome nem altera a fila de notificações. Reutiliza amqplib já instalado no serviço de notificações e o validador do ambiente local.

## Demonstração de ponta a ponta

Com o InterSCity local em `127.0.0.1:18000`, a capacidade `biblioteca_reserva` e um recurso sintético já cadastrados, use o terminal com as variáveis `INTEGRATION_*` dos ensaios HTTP anteriores. As portas 3001, 3002 e 3003 devem estar livres. Não execute junto com outros ensaios/workers. Defina `ISC_RESOURCE_UUID` com o UUID do recurso de teste e execute:

```powershell
node --test codigo/backend/interscity/bridge.test.mjs
node codigo/carga/demonstrar-interscity.mjs
```

O supervisor cria três discentes sintéticos e salas de teste, inicia as APIs e workers reais, associa a sala sintética ao UUID fornecido, cria uma reserva via POST HTTP e verifica o mesmo evento no Collector e no banco de notificações. Usa fila exclusiva temporária, removida ao fechar a conexão. Remove dados sintéticos do PostgreSQL apenas após conferir os registros e a finalização dos serviços; o registro no InterSCity permanece para demonstração (não representa uma reserva ativa real). Se falhar, leia o relatório antes de repetir. Relatório em `documentos/evidencias-middleware/interscity-integracao-*.json`.

## Uso independente do integrador

`worker.mjs` aceita `INTEGRATION_AMQP_URL` (vhost e usuário locais validados) e `ISC_ROOM_MAP` (objeto JSON de UUID de sala → UUID de recurso InterSCity). Cadastre e associe cada sala antes de executar. Exemplo com identificadores fictícios: `{"00000000-0000-4000-8000-000000000001":"00000000-0000-4000-8000-000000000002"}`. Execute `node codigo/backend/interscity/worker.mjs`. Esse modo usa fila durável `interscity.reservas` e fila de erros própria; não use simultaneamente com a demonstração. O worker consulta sua fila sequencialmente, confirma após HTTP 2xx e reencaminha para a própria fila em falha de envio, encerrando para evitar loop imediato. Reiniciar manualmente após resolver a falha. Eventos inválidos vão para a fila de erros. Salas sem mapa são ignoradas explicitamente. Não há alteração do publicador.

O envio contém ID do evento, reserva e sala, status e intervalo, sem ID de estudante, token ou matrícula. Confirmação/cancelamento têm representação prevista; a demonstração verifica somente confirmação. Eventos de alteração não são integrados. O PostgreSQL permanece fonte de verdade. O InterSCity recebe histórico de eventos, não uma consulta autoritativa de disponibilidade. A entrega é pelo menos uma vez no modo durável; não há garantia de deduplicação no InterSCity, e HTTP 2xx não equivale à persistência confirmada pelo Collector. A demonstração consulta o Collector separadamente. O modo durável não foi exercitado neste ensaio. Não há benchmark novo. As dependências antigas do InterSCity destinam-se apenas ao laboratório local.
