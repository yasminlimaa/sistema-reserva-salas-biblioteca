# Apresentação integrada — atualização de 24/11/2026

## Preparação local

Requisitos deste checkout: Node 24, dependências já instaladas, configurações locais por serviço (.env.app/.env.demo), PostgreSQL acessível e RabbitMQ local. Arquivos com credenciais não entram no Git. Não executar db:setup para trocar senhas existentes. A execução permanece acadêmica/local, com dados sintéticos.

Com o Docker Desktop aberto, entre na pasta `sistema-reserva-salas-biblioteca` (a pasta que contém `codigo` e `documentos`). Se estiver em `codigo`, rode `cd ..` primeiro.

```bash
nvm use 24
docker start reserva-rabbitmq && \
  docker exec reserva-rabbitmq rabbitmqctl -t 30 await_startup && \
  docker exec reserva-rabbitmq rabbitmq-diagnostics -t 10 -q check_port_connectivity && \
  node codigo/iniciar-local.mjs
```

O comando espera o RabbitMQ terminar de iniciar antes de subir as APIs. Se a espera falhar, confira `docker logs --tail 40 reserva-rabbitmq`. O iniciador usa credenciais restritas por serviço, aguarda readiness das cinco APIs e inicia os dois workers e Vite. Se já estiverem rodando, abra a interface. Ctrl+C no terminal do iniciador encerra seu conjunto. Logs em `codigo/.logs-local`.

As contas e a sala já existem neste checkout. Em outro ambiente, `node codigo/preparar-apresentacao.mjs` cria os dados de ensaio usando a credencial administrativa local. O preparo é idempotente e preserva contas existentes modificadas.

Frontend: http://127.0.0.1:5173. Broker: http://127.0.0.1:15672. APIs: Usuários 3003, Salas 3002, Reservas 3001, Chaves 3004 e Notificações 3005. Credenciais de apresentação estão em codigo/.env.apresentacao: EMAIL_A/B/C, EMAIL_FUNCIONARIO e SENHA. Não projetar esse arquivo. Sala: **Sala Apresentação dc967847** neste ambiente; outro preparo usa sua própria TAG.

Para repetir o ensaio HTTP, em outro terminal:

```bash
nvm use 24
node codigo/verificar-apresentacao.mjs
```

Esse script verifica login, readiness, reserva para o próximo dia útil, conflito, permissões, retirada, bloqueio de cancelamento, devolução, histórico, cancelamento, liberação do horário, dois avisos, leitura e revogação da sessão. Cancela somente sua própria reserva e mantém histórico. Uma reserva manual ainda ativa com os mesmos participantes/horário pode causar conflito: cancelar essa reserva pelo fluxo normal antes de repetir.

## Sequência pela interface

1. Login Discente com EMAIL_A. Em Disponibilidade, escolher a sala identificada e um horário livre de até duas horas em dia útil futuro.
2. Selecionar Discente Apresentação B e C junto ao responsável A e confirmar. Mostrar o registro em Minhas Reservas/Início. Em outro login ou pelo roteiro HTTP, tentar o mesmo intervalo para mostrar o conflito retornado pelo backend.
3. Em Início, usar Atualizar avisos e abrir/marcar a confirmação. Pode levar alguns segundos enquanto worker e consumidor processam o evento.
4. Sair e entrar como Funcionário. Na tela Chaves, escolher a data da reserva e registrar retirada. Em Gestão de Reservas, tentar cancelar: deve orientar a devolver a chave.
5. Devolver na tela Chaves, abrir Histórico e conferir movimentações. Cancelar em Gestão. Consultar novamente: histórico preservado e horário liberado. Voltar ao discente e atualizar avisos para ver cancelamento.
6. Mostrar outbox no SQL Editor e topologia no RabbitMQ. Não iniciar um observador na fila de Notificações: ele competiria com o consumidor real.

## Fala curta sobre middleware

“O serviço de Reservas confirma a reserva e grava um evento na outbox na mesma transação. Um worker lê os eventos pendentes e publica no RabbitMQ. O exchange encaminha à fila de Notificações, e um consumidor grava o aviso para o responsável. Assim Reservas não precisa executar a notificação durante a resposta ao usuário. A outbox é uma tabela de pendências de publicação; a fila fica no RabbitMQ. Como pode haver reentrega, Notificações deduplica pelo event_id. Publisher confirm comprova aceitação pelo broker; o aviso na interface comprova a etapa de processamento. Hoje o aviso é interno, sem email.”

```sql
SELECT event_id, reservation_id, event_type, tentativas, publicada_em, falhou_em
FROM reservas.outbox
ORDER BY criada_em DESC LIMIT 20;
```

Painel: exchange reservas.eventos, fila notificacoes.reservas, bindings, conexões e consumidores. Uma fila vazia pode significar que o consumidor processou rapidamente; verificar SQL/avisos junto. Não apagar filas nem desligar broker compartilhado durante a apresentação.

## Carga e duas instâncias

Abra o [painel HTML de 100 tentativas simultâneas](evidencias-middleware/carga-2026-11-24/reteste-ajustado-100.html). Os comandos para reprodução estão no [guia de carga](../codigo/carga/README.md).

“O primeiro teste de 50 tentativas simultâneas teve 35 erros. Depois do ajuste, enviamos 100 requisições simultâneas para a mesma sala. Uma criou a reserva e 99 receberam conflito de horário. O banco confirmou uma reserva e um evento de confirmação. O p95 foi de 37 segundos, então ainda temos trabalho para reduzir a espera.”

“O proxy também dividiu as consultas igualmente entre duas instâncias. Uma e duas instâncias ficaram perto de 5,7 consultas por segundo no cenário de leitura. Na escrita, duas tentativas passaram por instâncias diferentes e só uma criou a reserva.”

Não dizer 100 ou 1000 pessoas simultâneas, não esconder erros e não descrever a aplicação como pronta para produção. Dados fictícios, autenticação própria, pools pequenos e dependências/banco compartilhados fazem parte do escopo apresentado.
