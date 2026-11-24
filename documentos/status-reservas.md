# Status para a equipe — 19/11/2026

## Entrega atual

Fluxo das telas existentes integrado aos cinco serviços: Usuários, Salas, Reservas, Chaves e Notificações. Login com sessão real do serviço de Usuários, banco PostgreSQL/Supabase com TLS e credenciais por schema, eventos pela outbox e RabbitMQ. Ensaio HTTP e visual completo aprovado neste checkout. Dados de apresentação são fictícios e identificados; o sistema ainda roda em configuração acadêmica local, com adaptadores que exigem DEMO_MODE e admitem tokens técnicos de demonstração. Não publicar essa configuração.

## Verificado

- Cadastro público restrito a discente; UUID gerado no servidor. Funcionário provisionado administrativamente. Senhas com scrypt e sessões opacas próprias: não usa Supabase Auth.
- Disponibilidade preserva minutos e intervalos adjacentes. Reserva exige sala ativa e pelo menos três discentes distintos, incluindo o responsável; duração máxima de duas horas.
- Conflitos por sala e participante protegidos em transação, com locks em ordem determinística. Escritas concorrentes não geraram reservas duplicadas nos ensaios SQL.
- Início, Minhas Reservas e Gestão usam API. Cancelamento autorizado para responsável/funcionário, preservando histórico e liberando horário.
- Retirada, devolução e histórico na tela Chaves. Cancelamento bloqueado até devolver a chave. Protocolo persistente de coordenação também impede retirada com snapshot antigo após o cancelamento.
- Confirmação/cancelamento gravam outbox na transação. Worker publica com confirm e roteamento obrigatório; consumidor deduplica event_id, persiste aviso e só então confirma processamento. Avisos visíveis e marcáveis como lidos pelo destinatário.
- Quarentena confirmada antes do ACK; retry com atraso e limite de cinco tentativas. Teste no broker real verificou limite e recuperação do original após interrupção da conexão antes do confirm chegar à lógica.
- Cinco schemas e históricos de migrações conferidos. Hashes de Usuários diferiam apenas entre LF e CRLF; comparação aceita ambas as representações, sem regravar histórico e ainda rejeita alterações no SQL. usuarios_app_local permite trabalhar sem redefinir a senha da role do colega.
- 95 testes locais passaram: 67 nos serviços, 27 no frontend e um da comparação de hashes. Build frontend aprovado. Integrações reais e seus escopos registrados nas evidências.

## Concorrência e distribuição

100 requisições totais, com até 10 simultâneas: um 201, 99 conflitos 409, zero erros inesperados e exatamente uma reserva/evento no banco. Mesma sessão e grupo sintético, não 100 pessoas distintas. 50 simultâneas reprovaram: um 201, 14 conflitos e 35 erros inesperados. Não executamos 100 simultâneas nem 1000 clientes.

Proxy distribuiu 100 consultas entre duas instâncias (50/50), sem erro. Uma disputa de escrita pelas duas APIs manteve uma vencedora. Comparação curta: 4,61 req/s com uma versus 4,83 com duas; sem controle de aquecimento/CPU e sem repetição, não comprova ganho de escala. Ver comandos e resultados em `codigo/carga/README.md`.

## Para executar e apresentar

Seguir `documentos/roteiro-apresentacao-reservas.md`. Scripts na raiz de codigo preparam fixtures, iniciam os processos e verificam o fluxo HTTP. Credenciais somente em `codigo/.env.apresentacao`, ignorado pelo Git. Não compartilhar arquivos .env, entrada da carga ou logs.

## Pendências e limites para a equipe

- Todos: revisar mudanças de seu domínio e reproduzir em outro ambiente. Login real e bancos funcionaram neste checkout; o provisionamento depende das configurações locais ignoradas.
- Gabriel: investigar timeouts/pools e dependências antes de elevar concorrência; repetir medições com orçamento de conexões e métricas de CPU/backlog. O critério original de 100 simultâneas continua não atingido (T11).
- Yasmin: substituir validação institucional fictícia e decidir autenticação de produção, recuperação de senha, verificação de email e fim dos tokens estáticos.
- Liah: validar gestão de salas e efeito de desativação nas reservas existentes. Roteiro atual confirmou consulta de salas ativas, não todos os fluxos administrativos de Salas.
- Euderlan: revisar políticas de retirada antecipada/atraso. Gestão ainda indica consulta de chave indisponível; o estado real está na tela Chaves. Falha após criar bloqueio de cancelamento exige repetir o cancelamento, sem remover o bloqueio automaticamente.
- Wanderson: revisar operação/monitoramento e recuperação do worker. Quarentena exige inspeção; avisos atuais são internos, sem envio de email/SMS e sem promessa exactly-once.
- Implantação: retirar configuração demo, preparar HTTPS, segredos, backups, observabilidade e execução empacotada dos cinco serviços. Docker nesta entrega foi usado no RabbitMQ e no k6, não em uma implantação completa.
- Cancelamento automático por ausência, espera entre reservas e edição de reserva não foram implementados nem tiveram suas regras aprovadas.
