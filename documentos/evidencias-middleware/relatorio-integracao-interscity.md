# Relatorio de integracao RabbitMQ e InterSCity

Data: 27/11/2026
Resultado: APROVADO

## Objetivo

Integrar o sistema de reserva de salas da biblioteca
a plataforma de cidades inteligentes InterSCity,
preservando a arquitetura de mensageria existente.

## Arquitetura

A API de Reservas persiste a reserva e o evento
por meio do Transactional Outbox.

O RabbitMQ distribui os eventos pelo exchange
reservas.eventos, do tipo topic.

O integrador utiliza uma fila independente do
servico de notificacoes e envia os dados ao
InterSCity por meio da API REST do Kong.

O Resource Adaptor recebe os dados e o Data
Collector permite sua consulta posterior.

## Ambiente

InterSCity 0.2.1, executado em Docker Compose
adaptado da configuracao oficial do Docker Swarm.

- PostgreSQL 9.5
- RabbitMQ 3.6.5
- MongoDB 3.6
- Redis 5.0.2
- Kong 0.11.0
- Cinco microsservicos Rails
- Worker Sidekiq

Foram utilizados 11 containers independentes.
As imagens foram fixadas por digest SHA-256.
Os cinco endpoints de healthcheck retornaram HTTP 200.

Os bancos, volumes e brokers dos dois sistemas
permaneceram isolados.

## Validacao experimental

- Reservas criadas via HTTP: 1
- Status HTTP: 201
- Eventos registrados: 1
- Eventos publicados: 1
- Notificacoes persistidas: 1
- Eventos recuperados no InterSCity: 1
- Falhas de publicacao: 0
- Retentativas registradas: 0
- Quarentena: 0
- Duplicidades observadas: 0
- Encerramento gracioso: confirmado
- Limpeza dos registros sinteticos: confirmada

## Rastreabilidade

Event ID:
f70ccc41-4e88-4dfb-aed2-e3238c29ed71

Reserva ID:
5396ed85-d5f4-4bc3-8bdd-373a4bbd0677

Recurso InterSCity:
eb593914-79f4-42fb-8fd3-af378c12145e

## Evidencia experimental

interscity-integracao-4fa65bb7-a6bd-4e15-8863-9459219ecb9c.json

## Limitacoes

O ensaio utilizou uma reserva sintetica e uma
fila temporaria independente.

A Management API do RabbitMQ retornou HTTP 401.
A verificacao alternativa por AMQP nao permite
medir diretamente mensagens unacknowledged.

Os intervalos de 2000 ms registrados no banco
nao representam a latencia exata de ACK.

Nao foram realizados testes de escalabilidade,
deduplicacao ou operacao permanente do integrador.

As dependencias antigas do InterSCity devem
permanecer restritas ao ambiente de laboratorio.

Os testes de carga anteriores constituem evidencias
da arquitetura anterior a esta integracao.

## Conclusao

A integracao funcional foi demonstrada de ponta
a ponta, preservando o RabbitMQ e o processamento
das notificacoes existentes.

O sistema demonstrou interoperabilidade entre
microsservicos e uma plataforma de cidades
inteligentes, sem necessidade de substituir
a infraestrutura original.
