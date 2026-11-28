# Ensaios de integração isolados

Os ensaios exigem PostgreSQL `127.0.0.1:55432/postgres` e RabbitMQ
`127.0.0.1:5672`, vhost `biblioteca-integracao-local`. Não usam arquivos `.env`.
Defina no processo as variáveis `INTEGRATION_RESERVAS_DATABASE_URL`,
`INTEGRATION_NOTIFICACOES_DATABASE_URL`, `INTEGRATION_ADMIN_DATABASE_URL`,
`INTEGRATION_AMQP_URL` e, quando necessário, `INTEGRATION_PG_CA_CERT_PATH`.
As URLs PostgreSQL devem usar respectivamente as roles `reservas_app`,
`notificacoes_app` e `postgres`. Use credenciais próprias, codificadas para URL,
obtidas do gerenciador de segredos local; não as imprima nem versione.

Na pasta `codigo/backend/notificacoes`, com as variáveis já configuradas:

```powershell
node --test test/isolation.test.js
node --test integration/broker.integration.js
if ($LASTEXITCODE -ne 0) { throw 'Ensaio do broker falhou' }
node --test integration/middleware.integration.js
```

Cada execução mapeia a topologia dos serviços para nomes aleatórios no vhost
autorizado; filas duráveis expiram após 60 segundos sem uso. Não há purge. O
teste de middleware remove, via administrador, somente registros da reserva
criada por ele. Em caso de falha ou interrupção pode ser necessária limpeza
manual dos IDs sintéticos, após inspeção. O ensaio cobre confirmação e duplicata;
cancelamento, API e execução dos processos worker permanecem fora deste teste.
O adaptador de nomes é específico dos testes e ainda precisa ser validado com
o broker real antes de se concluir que a integração passou.

## Controle cooperativo de workers

O módulo `worker-process.mjs` oferece `startWorker(script, { env, cwd })`: o
chamador deve validar os destinos e fornecer um ambiente explícito. O objeto
retornado oferece `ready()`, `shutdown()` e `force()`. `shutdown()` retorna
`gracioso` somente após confirmação IPC e saída zero sem sinal; também pode
retornar `incompleto` ou `timeout`. `force()` é uma decisão explícita do
controlador e seu resultado é identificado como `forcado`.

O prazo padrão do controlador é 12 segundos para acomodar a drenagem de até
10 segundos e o fechamento AMQP de até um segundo. O pool PostgreSQL ainda
pode demorar mais: timeout não comprova saída do processo. O controlador deve
consumir e sanitizar stdout e stderr e inspecionar o resultado de saída. Não use
o antigo preload `worker-shutdown.mjs` com os workers que já falam o protocolo:
ele desconecta o IPC antes da confirmação. Nenhum ensaio real foi executado por
estes testes sintéticos.
