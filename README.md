# Sistema de Reserva de Salas em Bibliotecas

Projeto da disciplina de **Sistemas Distribuídos** que informatiza a reserva de salas de estudo em bibliotecas universitárias: consulta de disponibilidade, reservas com participantes, controle de retirada e devolução de chaves, acesso por QR Code e notificações assíncronas.

A arquitetura é formada por **cinco serviços independentes** que se comunicam por APIs REST e mensageria, com foco em integridade sob concorrência: duas tentativas simultâneas de reservar a mesma sala, ou de incluir o mesmo discente em reservas sobrepostas, não podem terminar confirmadas.

**Acesse o sistema:** https://35-209-141-172.sslip.io/

## Funcionalidades

- Cadastro e autenticação de discentes e funcionários, com sessões próprias e senhas com hash (scrypt)
- Cadastro, ativação/desativação e consulta de salas e horários disponíveis
- Reserva com sala, data, intervalo e participantes, exigindo no mínimo **três discentes distintos** e duração máxima de duas horas
- Prevenção de conflitos por sala e por participante, inclusive entre salas diferentes
- Cancelamento com preservação de histórico e liberação do horário, bloqueado enquanto a chave estiver retirada
- Retirada, devolução, atrasos e histórico de movimentação de chaves
- Acesso à sala por QR Code, com painel de status na porta
- Notificações internas de confirmação e cancelamento, entregues de forma assíncrona e deduplicadas
- Integração opcional com a plataforma InterSCity, publicando eventos de reserva como dados de contexto

## Arquitetura

```mermaid
flowchart LR
    FE[Frontend React + Vite] --> US[Usuários]
    FE --> SA[Salas]
    FE --> RE[Reservas]
    FE --> CH[Chaves]
    FE --> NO[Notificações]
    RE -->|outbox transacional| MQ[(RabbitMQ)]
    MQ --> NO
    MQ --> ISC[InterSCity]
    US --> DB[(PostgreSQL / Supabase)]
    SA --> DB
    RE --> DB
    CH --> DB
    NO --> DB
```

Cada serviço tem responsabilidade e schema próprios no PostgreSQL, com credenciais restritas por serviço e Row Level Security habilitado. Nenhum serviço escreve diretamente nos dados privados de outro; a comunicação acontece por contratos REST documentados em [`documentos/`](documentos/).

| Serviço | Responsabilidade | Porta local |
|---|---|---|
| Usuários | Cadastro, autenticação, perfis e validação de participantes | 3003 |
| Salas | Cadastro, ativação/desativação e disponibilidade integrada | 3002 |
| Reservas | Autoridade sobre ocupação, conflitos, cancelamento e eventos | 3001 |
| Chaves | Retirada, devolução, atrasos, histórico e QR Code de acesso | 3004 |
| Notificações | Consumo de eventos, deduplicação e avisos ao destinatário | 3005 |

## Integridade e mensageria

Os pontos centrais do projeto são as garantias de consistência em um sistema distribuído:

- **Conflitos sob concorrência:** a criação de reserva roda em uma única transação que bloqueia a sala e todos os participantes em ordem determinística, revalida os conflitos após os bloqueios e só então grava reserva, participantes e evento. Intervalos seguem a convenção `[início, fim)`, então reservas adjacentes são permitidas.
- **Outbox transacional:** confirmação e cancelamento gravam o evento na mesma transação da reserva, eliminando a lacuna entre commit no banco e publicação. Um worker publica no RabbitMQ com publisher confirm, roteamento obrigatório, backoff e limite de cinco tentativas; falhas permanentes vão para quarentena em vez de retry infinito.
- **Entrega pelo menos uma vez, sem duplicar efeito:** o consumidor deduplica por `event_id` com persistência e só confirma o processamento (ACK) depois de gravar o aviso. O projeto não promete exactly-once.
- **Ordem de publicação:** o cancelamento de uma reserva só é publicado depois da confirmação correspondente, mesmo com retries ou quarentena de outros eventos.

## Stack

- **Backend:** Node.js 24, Fastify, PostgreSQL (Supabase) com `pg`, migrações SQL versionadas
- **Mensageria:** RabbitMQ com `amqplib` (filas duráveis, mensagens persistentes, publisher confirms)
- **Frontend:** React + Vite (JavaScript)
- **Testes e carga:** `node:test`, testes de integração com PostgreSQL e broker reais, k6 para carga HTTP
- **Infra local:** Docker para RabbitMQ e k6

## Estrutura do repositório

```text
codigo/
  backend/
    usuarios/       # serviço de Usuários
    salas/          # serviço de Salas
    reservas/       # serviço de Reservas (API + worker da outbox)
    chaves/         # serviço de Chaves
    notificacoes/   # serviço de Notificações (API + consumidor)
    acesso-porta/   # painel de acesso por QR Code
    interscity/     # integração RabbitMQ → InterSCity
    demo-middleware/ # demo e benchmarks do middleware de mensageria
  frontend/         # React + Vite
  carga/            # scripts de carga e demonstração
documentos/         # contratos entre serviços, modelagem, evidências e roteiros
```

## Como executar

O sistema roda em configuração acadêmica local, com dados de apresentação fictícios e credenciais próprias por serviço. O passo a passo completo, incluindo preparação de ambiente e ordem de subida dos processos, está em [`documentos/roteiro-apresentacao-reservas.md`](documentos/roteiro-apresentacao-reservas.md). Cada serviço também tem seu próprio README com setup, variáveis de ambiente e testes, por exemplo o do [serviço de Reservas](codigo/backend/reservas/README.md).

Pré-requisitos gerais: Node.js 24, um PostgreSQL/Supabase de desenvolvimento e RabbitMQ local via Docker. Arquivos `.env` nunca são versionados; use os `.env.example` de cada serviço como referência.

## Testes e evidências

- 96 testes locais passando (68 nos serviços, 27 no frontend e 1 de comparação de hashes de migração), além de suíte de integração de Reservas com PostgreSQL real cobrindo conflitos por sala e participante, intervalos adjacentes e rollback da outbox
- Teste de concorrência com 50 e 100 tentativas simultâneas pela mesma sala: uma criação confirmada, os demais conflitos recusados e zero erros inesperados, com um único evento de confirmação por rodada
- Teste com o broker real verificando limite de retries, quarentena e recuperação após interrupção da conexão

Resultados, comandos e limitações estão registrados em [`documentos/status-reservas.md`](documentos/status-reservas.md) e nas evidências em `documentos/evidencias-middleware/`. Os números são de ambiente local acadêmico e não representam capacidade de produção.

## Equipe

| Integrante | Domínio |
|---|---|
| Yasmin | Usuários, autenticação e perfis |
| Liah | Salas e disponibilidade |
| Gabriel | Reservas, conflitos e cancelamento |
| Euderlan | Chaves e histórico |
| Wanderson | Notificações e middleware |

## Limitações conhecidas

- Configuração atual é de demonstração acadêmica local; não é uma implantação de produção
- Avisos são internos ao sistema, sem envio de e-mail/SMS
- Cancelamento automático por ausência, lista de espera e edição de reserva não foram implementados
- Implantação completa com HTTPS, segredos gerenciados, backups e observabilidade é trabalho futuro
