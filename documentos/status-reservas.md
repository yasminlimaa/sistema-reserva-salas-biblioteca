# Status para a equipe — 24/11/2026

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
- Em 24/11, 96 testes locais passaram (68 nos serviços, 27 no frontend e um da comparação de hashes). Build frontend aprovado. A suíte de Reservas com PostgreSQL real passou nas 18 verificações, incluindo conflitos por sala e por participante, intervalos adjacentes e rollback da outbox.

## Concorrência e distribuição

O reteste de 24/11 reproduziu 35 erros inesperados com 50 tentativas simultâneas. Após limitar criações em andamento e recusar cedo conflitos já confirmados, 50 e 100 tentativas simultâneas passaram com uma criação, 49 e 99 conflitos, respectivamente, e zero erros inesperados. O banco confirmou uma reserva e um evento de confirmação por rodada. No teste de 100, o p95 foi de 37,38 s. O cenário usa a mesma sessão e o mesmo grupo fictício; são requisições, e a espera na fila entra na latência medida.

Em quatro rodadas com aquecimento, uma e duas instâncias entregaram entre 5,66 e 5,72 req/s, sem erros. O proxy dividiu igualmente as leituras entre duas APIs, e uma disputa de escrita pelas duas preservou uma reserva vencedora. A segunda instância não mostrou ganho de vazão nessa carga. CPU das APIs, p95 e p99 foram registrados nas [evidências de 24/11](evidencias-middleware/carga-2026-11-24/README.md).

## Para executar e apresentar

Seguir `documentos/roteiro-apresentacao-reservas.md`. Scripts na raiz de codigo preparam fixtures, iniciam os processos e verificam o fluxo HTTP. Credenciais somente em `codigo/.env.apresentacao`, ignorado pelo Git. Não compartilhar arquivos .env, entrada da carga ou logs.

## Pendências e limites para a equipe

- Todos: revisar mudanças de seu domínio e reproduzir em outro ambiente. Login real e bancos funcionaram neste checkout; o provisionamento depende das configurações locais ignoradas.
- Gabriel: reduzir a latência de cauda antes de ampliar carga. O cenário da T11 preservou a integridade e respondeu às 100 tentativas, mas ainda não estabelece capacidade para 1000 clientes ou desempenho de produção.
- Yasmin: substituir validação institucional fictícia e decidir autenticação de produção, recuperação de senha, verificação de email e fim dos tokens estáticos.
- Liah: validar gestão de salas e efeito de desativação nas reservas existentes. Roteiro atual confirmou consulta de salas ativas, não todos os fluxos administrativos de Salas.
- Euderlan: revisar políticas de retirada antecipada/atraso. Gestão ainda indica consulta de chave indisponível; o estado real está na tela Chaves. Falha após criar bloqueio de cancelamento exige repetir o cancelamento, sem remover o bloqueio automaticamente.
- Wanderson: revisar operação/monitoramento e recuperação do worker. Quarentena exige inspeção; avisos atuais são internos, sem envio de email/SMS e sem promessa exactly-once.
- Implantação: retirar configuração demo, preparar HTTPS, segredos, backups, observabilidade e execução empacotada dos cinco serviços. Docker nesta entrega foi usado no RabbitMQ e no k6, não em uma implantação completa.
- Cancelamento automático por ausência, espera entre reservas e edição de reserva não foram implementados nem tiveram suas regras aprovadas.
