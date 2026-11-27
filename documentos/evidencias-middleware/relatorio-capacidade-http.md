# Relatorio de escalabilidade HTTP e mensageria

Data: 27/11/2026

## Objetivo

Avaliar a capacidade do sistema distribuido de reservas
sob carga HTTP, integrando PostgreSQL, Transactional
Outbox, RabbitMQ e o consumidor de notificacoes.

## Testes de leitura

| Taxa nominal | Duracao | Requisicoes | p95 (ms) | Falhas |
|---|---:|---:|---:|---:|
| 5 req/s | 60s | 300 | 18.36 | 0 |
| 10 req/s | 60s | 601 | 20.14 | 1 |
| 20 req/s | 60s | 1200 | 16.74 | 0 |
| 30 req/s | 60s | 1801 | 16.38 | 0 |
| 30 req/s | 300s | 9000 | 16.27 | 0 |

A falha HTTP 403 no teste de 10 req/s foi compativel
com o limite de autorizacao do gate. A causa nao foi
isoladamente comprovada. O limite foi ajustado e
a falha nao reapareceu nos ensaios seguintes.

## Carga mista

Distribuicao aproximada: 95% consultas e 5% criacoes.

| Indicador | 30 req/s | 100 req/s | 300 req/s |
|---|---:|---:|---:|
| Duracao (s) | 300 | 60 | 60 |
| Requisicoes | 9000 | 6001 | 18001 |
| Throughput | 30.00 | 99.99 | 299.90 |
| Consultas | 8550 | 5701 | 17101 |
| Criacoes | 450 | 300 | 900 |
| Latencia media (ms) | 13.63 | 13.21 | 12.00 |
| p95 geral (ms) | 27.36 | 24.88 | 25.42 |
| p99 geral (ms) | 38.81 | 34.45 | 36.09 |
| p95 leitura (ms) | 14.56 | 16.36 | 15.96 |
| p95 escrita (ms) | 43.38 | 40.94 | 41.59 |
| Eventos publicados | 450 | 300 | 900 |
| Avisos persistidos | 450 | 300 | 900 |
| Falhas HTTP | 0 | 0 | 0 |
| Iteracoes descartadas | 0 | 0 | 0 |
| Retries | 0 | 0 | 0 |
| Quarentena | 0 | 0 | 0 |
| Drenagem final (ms) | 1231 | 618 | 1245 |

## Resultado consolidado

- 33002 requisicoes HTTP na carga mista.
- 31352 consultas bem-sucedidas.
- 1650 reservas criadas.
- 1650 eventos publicados.
- 1650 notificacoes persistidas.
- Nenhuma perda observada na carga mista.
- Limpeza dos registros sinteticos confirmada.
- p95 da mensageria de 2000 ms nos tres ensaios,
  medido por timestamps do banco, nao pelo ACK exato.

## Limitacoes

Os testes foram realizados em ambiente local isolado,
com dados sinteticos e intervalos sem conflitos.

A taxa nominal de 300 req/s equivale a 1080000
requisicoes por hora, mas nao representa um ensaio
sustentado durante uma hora inteira.

A capacidade maxima nao foi determinada.
Cancelamentos nao foram incluidos na carga mista.
Nao houve medicao de saturacao de CPU ou memoria.
A Management API apresentou HTTP 401 no ensaio de
30 req/s, com fallback AMQP sem medicao direta
das mensagens unacknowledged.

## Conclusao

O sistema demonstrou capacidade de processar carga
HTTP mista de aproximadamente 300 requisicoes por
segundo, mantendo a consistencia entre reservas,
eventos publicados e notificacoes persistidas.

A arquitetura apresentou estabilidade nos patamares
avaliados, sem necessidade comprovada de novas
otimizacoes durante esses ensaios.

Os relatorios JSON individuais constituem as
evidencias experimentais complementares.
