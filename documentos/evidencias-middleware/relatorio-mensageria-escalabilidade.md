# Entrega acadêmica — mensageria, confiabilidade e escalabilidade

Data de consolidação: 27/11/2026. Os resultados abaixo são dos relatórios reais aprovados, sem repetir cargas nesta consolidação.

## 1. Arquitetura e funcionamento

`Reservas` confirma a reserva e grava, na mesma transação PostgreSQL, uma linha na outbox. Um único worker de Reservas busca pendências, publica no exchange RabbitMQ com confirmação do broker e só então marca a linha como publicada. A fila durável de Notificações recebe o evento; um ou mais processos reais do worker de Notificações competem pela mesma fila, persistem o aviso e então enviam ACK.

Os ensaios de carga usam o vhost exclusivo de integração e os nomes fixos das filas dos serviços nesse vhost. Antes de iniciar workers, verificam ausência de pendências na outbox e de mensagens prontas e consumidores preexistentes nas filas; quando disponível, também verificam mensagens não confirmadas pela Management API. Os registros sintéticos têm UUIDs próprios. Não há purge; a limpeza é limitada aos registros sintéticos da execução.

## 2. Garantias e limites

- O commit da reserva e da outbox é atômico; a publicação não participa da transação do banco.
- Publisher confirm confirma aceitação pelo RabbitMQ, não a entrega final ao usuário.
- O ACK ocorre após a persistência do aviso. Falha antes do ACK permite reentrega.
- Reentrega pode gerar a mesma mensagem mais de uma vez. `event_id` é deduplicado persistentemente; a garantia é *at-least-once* com efeito idempotente, não *exactly-once*.
- Mensagens inválidas/retries/quarentena são contabilizados. O relatório consulta mensagens prontas por AMQP e, quando a Management API está disponível, também mensagens não confirmadas.

## 3. Ensaios já aprovados (10 a 500 eventos)

Os patamares de 10, 50, 100, 200 e 500 eventos foram aprovados na rodada anterior. O artefato completo do maior patamar é [workers-load-500…json](workers-load-500-2026-11-26T23-06-38-930Z-0e858bc8-51c1-4ede-807f-6bf98110157c.json).

No ensaio de 500: 500 reservas criadas, 500 eventos publicados, 500 avisos persistidos e 500 republicações ignoradas pela deduplicação. Não houve retry, quarentena, aviso duplicado ou perda. O throughput ponta a ponta foi 32,17 eventos/s; publicação e consumo nas suas janelas ativas foram 37,12 e 37,15 eventos/s. A latência ponta a ponta teve média 9.688,2 ms, p50 9.925,4 ms, p95 15.389,0 ms e p99 15.509,1 ms.

Os dois processos foram encerrados graciosamente (Reservas: 868,9 ms; Notificações: 23,2 ms). Ao fim, AMQP indicou zero mensagens prontas e consumidores; Management HTTP indicou zero mensagens não confirmadas. A limpeza removeu exatamente os 500 avisos, 500 outbox, 1.500 participantes e 500 reservas sintéticas, sem resíduos.

## 4. Comparação horizontal: 1, 2 e 4 consumidores

O comparador `integration/workers-horizontal-scale.mjs` executou uma vez e em ordem os cenários de 1, 2 e 4 consumidores independentes, com 200 eventos por cenário e um worker de publicação de Reservas. Todos são processos Node do worker existente e competem na mesma fila do vhost exclusivo. Em cada cenário foram submetidas 200 criações concorrentes pelo repository, com pool do orquestrador limitado a duas conexões e posterior republicação dos mesmos 200 eventos para testar deduplicação.

| Consumidores | Ponta a ponta (eventos/s) | Publicação ativa (eventos/s) | Consumo ativo (eventos/s) | Média / p50 / p95 / p99 (ms) | Distribuição |
| ---: | ---: | ---: | ---: | --- | --- |
| 1 | 38,10 | 62,73 | 63,46 | 3.680,5 / 2.695,8 / 5.191,2 / 5.235,8 | 200 |
| 2 | 38,04 | 62,29 | 62,61 | 3.671,6 / 2.670,7 / 5.198,9 / 5.246,5 | 101 / 99 |
| 4 | 37,96 | 62,29 | 62,47 | 3.676,0 / 2.675,9 / 5.210,9 / 5.256,7 | 51 / 51 / 49 / 49 |

Os três cenários foram aprovados: cada um criou, publicou e persistiu 200 eventos e ignorou 200 reenvios. Foram registrados zero perdas, retries, falhas de publicação ou consumo, quarentenas e duplicatas indevidas. Todos os workers tiveram saída graciosa confirmada. Em cada cenário, a limpeza removeu 200 avisos, 200 linhas da outbox, 600 participantes e 200 reservas, sem resíduos.

A distribuição foi equilibrada entre os processos, mas não houve ganho relevante no throughput ponta a ponta: 37,96/s com quatro consumidores é cerca de 0,37% inferior a 38,10/s com um. A amostra não sustenta afirmar ganho de escalabilidade de throughput.

Evidências: [comparação](workers-horizontal-scale-2026-11-27T19-13-19-246Z-a0ab0ebe-cc19-45e6-8367-b7d8bdaf43b2.json), [1 consumidor](workers-load-200-2026-11-27T19-13-02-888Z-ba3c18a3-79e3-415a-877f-51ee8c7b5b2c.json), [2 consumidores](workers-load-200-2026-11-27T19-13-10-843Z-a86b28a6-b51d-4046-bf9a-2b7dbf603d8f.json) e [4 consumidores](workers-load-200-2026-11-27T19-13-19-238Z-4929d045-401b-49eb-8cbb-3abe53c468c9.json).

O throughput ponta a ponta divide os eventos pelo tempo desde o início da submissição até o último log de consumo. Publicação e consumo ativos usam a janela entre o primeiro e o último log observado de cada etapa; são janelas distintas e não isolam capacidade máxima dos componentes. A latência ponta a ponta vai da submissão de cada criação até a observação do log do consumidor após persistência e chamada de ACK. Percentis usam nearest-rank; os logs atravessam processos e incluem atraso de observação.

Ao final, AMQP `checkQueue` informou zero mensagens prontas e zero consumidores nas duas filas; Management HTTP informou zero mensagens não confirmadas. Houve divergência na contagem de consumidores: no checkpoint final da fila principal, AMQP informou 0 enquanto Management informou 1, 2 e 2 nos cenários de 1, 2 e 4 consumidores, respectivamente. Atraso de atualização ou amostragem em instantes diferentes são hipóteses, não causas comprovadas nem evidência automática de defeito do broker. Os processos tiveram saída confirmada. `checkQueue` não mede mensagens não confirmadas; estas dependem da Management API.

## 5. Gargalos e limitações

O publicador é deliberadamente único e sequencial, com polling da outbox de até 2 s e lotes de até 100; o orquestrador e cada worker usam pools PostgreSQL limitados a duas conexões. Cada consumidor usa `prefetch=1` e processa uma mensagem por vez. O throughput de publicação ativa foi próximo ao de consumo ativo em todos os cenários. Isso é compatível com limitação no fornecimento de eventos, mas não identifica o gargalo: publicador, espera de polling, transações e contenção no banco são hipóteses que exigiriam medições específicas. Não se mediram CPU, espera no banco ou capacidade isolada dos consumidores.

O experimento mede um broker local e um PostgreSQL local com TLS; não prova alta disponibilidade, tolerância a queda do broker ou comportamento distribuído entre máquinas. Houve uma execução por cenário, em ordem fixa, com lote finito e sem repetições para estimar variabilidade. A distribuição por consumidor é observada pelos logs de persistência e pode variar entre execuções.

## 6. Conclusão técnica

O fluxo é confiável dentro do escopo ensaiado: a outbox evita a lacuna entre confirmação da reserva e publicação, o broker confirma a publicação, o consumidor só confirma depois do efeito persistido e a deduplicação resiste à republicação. O ensaio de 500 confirma integridade e limpeza sob carga sintética local.

Os processos compartilham efetivamente a fila e distribuíram o trabalho de modo equilibrado, com integridade nos três cenários. Neste perfil não houve ganho de throughput ao aumentar de um para quatro consumidores; não se pode extrapolar para outras cargas nem apontar um gargalo único como comprovado.

## 7. Reprodução

No PowerShell que já contém as credenciais de integração, a partir de `codigo/backend/notificacoes`:

```powershell
node --test test/workers-load.test.js test/workers-horizontal-scale.test.js
if ($LASTEXITCODE -ne 0) { throw 'Testes locais falharam' }
node integration/workers-horizontal-scale.mjs --timeout-ms 120000
```

O comando interrompe a sequência ao primeiro cenário reprovado, não faz purge e grava os relatórios completos em `documentos/evidencias-middleware/`. Para repetir o ensaio unitário de isolamento:

```powershell
node --test test/isolation.test.js test/worker-process.test.js test/consumer-shutdown.test.js
```
