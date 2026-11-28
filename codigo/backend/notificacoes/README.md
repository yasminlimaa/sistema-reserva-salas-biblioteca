# Serviço de Notificações — demo funcional local

Consumidor RabbitMQ (`notificacoes.reservas`) e API REST em Node.js 24/Fastify com PostgreSQL no Supabase. Atende a seção **Avisos recentes** da tela inicial (`Inicio.jsx`) e o indicador de **Notificações não lidas** do menu lateral (`App.jsx` e `MenuLateral.jsx`).

## Comandos para iniciar e testar

```bash
cd codigo/backend/notificacoes
nvm use
npm install
npm test
```

Porta padrão da API: `http://127.0.0.1:3005`.
Consumidor AMQP: `npm run worker`.

## Documentação

- `../../../documentos/contrato-notificacoes.md`: consumo idempotente de eventos, fila de quarentena e endpoints HTTP.


## Sessões emitidas por Usuários

Configure `USUARIOS_API_URL=http://127.0.0.1:3003` no `.env.demo` local e reinicie o serviço. Tokens que não correspondem à demo são verificados em `GET /auth/me`, a cada requisição, sem cache de permissões. Sessão recusada mantém 401/403; identidade inativa/inconsistente e indisponibilidade de Usuários retornam 503. O perfil vem da identidade respondida pelo serviço, não do navegador.

Os tokens estáticos da demo permanecem válidos apenas no modo demonstrativo existente. Se a URL não estiver configurada, somente esses tokens são aceitos. Esta alteração não remove a restrição atual de execução em modo demo.

## Retry e quarentena do consumidor

O consumidor usa confirm channel: encaminhamentos para `notificacoes.reservas.erros` ou de volta à fila principal precisam de publisher confirm antes do ACK da mensagem original. Publicações são persistentes e obrigatórias; retorno sem rota, nack ou confirmação ausente por 10 segundos interrompem o consumidor, fechando a conexão para reentrega da original. Reinicie `npm run worker` após recuperar o broker.

Falhas de processamento têm até cinco tentativas: cada retry mantém `attempts` e `retry_at` nos headers da cópia persistente, com atraso de dois segundos. O worker aguarda o prazo ao receber a mensagem; não depende de TTL/dead-letter automático nem plugin RabbitMQ. Com prefetch=1 essa espera ocupa um consumidor, uma escolha simples para esta etapa. Após a quinta falha, a mensagem vai para a fila durável de erros com motivo `TENTATIVAS_ESGOTADAS`; JSON/contrato inválido vai direto para quarentena.

Uma queda entre confirm da cópia e ACK da original pode duplicar entregas, inclusive de retry/quarentena. A deduplicação de avisos permanece transacional por event_id; o limite de cinco acompanha a linhagem de cada cópia e não promete um total global exato de execuções durante falhas. Não reaplique a fila de erros automaticamente: investigue o motivo antes de reprocessar.

Verificação: `node --test test/*.test.js` (Node 24). Não execute o observador antigo de Reservas junto ao consumidor real: ambos disputam a mesma fila.

## Ensaio com broker e banco reais

`npm run test:middleware` exige RabbitMQ local e os arquivos .env.app/.env.demo de Notificações e .env.app de Reservas. Pare consumidores que disputem notificacoes.reservas; o teste recusa iniciar quando há outro consumidor. Ele cria uma reserva sintética no futuro, publica pela outbox com o consumidor inicialmente parado, persiste os avisos de confirmação/cancelamento, repete o evento e testa autorização/leitura pela API com identidades de demo. Mantém histórico cancelado e avisos como evidência; imprime apenas os IDs. Pode consumir eventos pendentes existentes na fila. Não substitui o ensaio de login real ou navegador.

Após T10b, `test:middleware` também exige a API de Chaves rodando, com migration 004 e a credencial de coordenação correspondente à configuração local de Reservas. O script não contorna o bloqueio de cancelamento.
# Ensaio isolado de falhas no broker

Além dos testes locais, `npm run test:broker` usa RabbitMQ real em um vhost exclusivo, sem banco. A falha de persistência é injetada no repository: verifica quatro retries, quinta falha em quarentena e recuperação da original após interromper a conexão antes do callback de confirm. Não equivale a desligar o Supabase real.

```bash
docker exec reserva-rabbitmq rabbitmqctl add_vhost codex-ensaio-t7-20261119
docker exec reserva-rabbitmq rabbitmqctl set_permissions -p codex-ensaio-t7-20261119 guest '.*' '.*' '.*'
AMQP_TEST_URL=amqp://localhost/codex-ensaio-t7-20261119 npm run test:broker
```

O vhost acima já foi criado neste checkout. Repetições usam o mesmo endereço; não repetir o provisionamento se ele já existir. O teste recusa endereço sem `codex-ensaio-`, exige ausência de outro consumidor e esvazia **somente as filas desse vhost de teste** antes de começar. Não colocar outros dados nele. A fila da aplicação no vhost padrão é preservada.

