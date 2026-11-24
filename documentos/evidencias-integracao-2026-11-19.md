# Preparação da integração — 19/11/2026

T2 em andamento. Branch codex/integracao-front-back, base b97e1a1 com correções T1 não commitadas. Node 24.16.0.

## Verificado no Supabase
- Reservas e Usuários já existiam. usuarios_app e reservas_app com login ativo. Nenhuma senha existente foi alterada.
- Este checkout não possui usuarios/.env nem usuarios/.env.app. Solicitação enviada a Gabriel para recuperar .env.app com a responsável, sem transmitir senha pelo chat.
- Salas não existia. Scripts aplicar-migracoes.js (001–003) e configurar-acesso.js executados: schema e role salas_app criados. Credencial nova no arquivo ignorado .env.app, modo 0600.
- Configuração administrativa local de Salas reutiliza o mesmo banco e CA de Reservas, com caminho absoluto da CA; não foi criada nova instância Supabase.
- Diagnóstico de Salas confirmou current_user=salas_app e TLS validado.
- Teste integration/api.integration.js de Salas passou: 3 verificações contando teste agrupador, incluindo permissões restritas, cadastro/edição/ativação e disponibilidade. A dependência HTTP de disponibilidade desse teste é simulada: isso não comprova o fluxo dos três processos juntos.

## Configuração local
- Usuários e Salas: .env.demo gerados pelos scripts existentes, reaproveitando os tokens locais de Reservas sem imprimi-los.
- Reservas: USUARIOS_API_URL=http://127.0.0.1:3003 e SALAS_API_URL=http://127.0.0.1:3002.
- Salas: USUARIOS_API_URL=http://127.0.0.1:3003 e RESERVAS_API_URL=http://127.0.0.1:3001.
- Frontend: .env.local com VITE_AUTH_PROVIDER=api e VITE_DISPONIBILIDADE_PROVIDER=api; demais URLs usam os defaults relativos do proxy Vite.
- Todos os arquivos de ambiente conferidos como ignorados pelo Git.

## Como continuar
1. Recuperar usuarios/.env.app existente e conferir PG_CA_CERT_PATH nesta máquina; não executar db:setup para uma role que já tem login ativo. Não copiar a credencial administrativa para .env.app.
2. Executar `nvm use` e `npm run db:check:app` em Usuarios, Salas e Reservas. Para Usuarios, verificar também tabelas e permissões antes de criar seeds ou migrations; não sobrescrever migrações já aplicadas.
3. Em três terminais, executar `nvm use` e `npm start` em cada serviço. Em outro, `nvm use 24` e `npm run dev` no frontend. Portas 3003/3002/3001 e endereço exibido pelo Vite, somente localhost.
4. Conferir /ready em cada serviço; criar dados sintéticos identificados para o ensaio e usar login/sessão reais. Não incluir credenciais de fixtures na documentação versionada.
5. Mesma sessão deve acessar /auth/me, /salas e /reservas; após logout, os três devem recusar a sessão. Criar/cancelar reserva e conferir persistência/outbox. Registrar IDs de ensaio e resultado sem tokens.

T2 não concluída: ainda falta credencial local de Usuários, verificação de seu schema e fluxo HTTP/browser conjunto com persistência. Nenhum teste de carga realizado. Nenhum processo da aplicação foi deixado rodando nesta etapa.

## T3 antecipada enquanto a credencial de Usuários está indisponível

A grade preserva minutos e segundos na posição/duração dos blocos e usa sobreposição de intervalos para bloquear cada célula de uma hora. Rótulos exibem HH:MM; intervalo inválido gera erro em vez de disponibilidade aparente. Testes: `node --test src/services/**/*.test.js` no frontend, com Node 24.16.0, 20 aprovados; `npm run build` aprovado. Testados 15:30–16:30, 15:15–15:45, adjacência, sala diferente e intervalos inválidos. Nenhuma dependência adicionada. Não houve ensaio visual integrado nesta etapa.

## T4 — resumo inicial

Inicio agora recebe a sessão e reutiliza minhasReservasProvider. Carregamento tem abort/cleanup, erro explícito e ordenação das próximas reservas. Modo mock preserva a visão global de funcionários; modo API usa a autorização de Reservas. Avisos recentes do mock são ocultados em modo API até T8. Testes HTTP simulados verificaram criação, releitura normalizada, cancelamento, releitura, propagação de 503, token e sinal; localStorage bloqueado no ensaio do provedor. 22 testes frontend e build aprovados. A montagem da tela e a persistência conjunta real ainda aguardam T2, não foram comprovadas por esses testes.

## T5 — gestão do funcionário

GestaoReservas recebe token, usa minhasReservasProvider com filtro de data e cancelamento HTTP, mantém erro visível e aborta consultas antigas. No modo API não consulta situação fictícia da chave. Servidor continua autoridade das permissões; guarda de perfil na tela é apenas apresentação. Teste HTTP simulado verificou token/data, cancelamento de reserva de outro responsável e propagação de 403 com perfil de funcionário adulterado no estado local. 23 testes frontend e build passaram. Ainda não comprova autorização/persistência contra serviços reais: falta .env.app de Usuários.

## T6 — autenticação de Chaves e Notificações

Tokens de sessão são encaminhados a /auth/me quando USUARIOS_API_URL está definida; identidade ativa e perfil válido são obrigatórios, sem cache local. Erros de autenticação preservam 401/403; rede, timeout, JSON inválido e identidade incompatível retornam 503. Dez testes locais aprovados com Node 24.16.0 (`node --test test/*.test.js` em ambos os serviços). Testes exercitam rotas protegidas via Fastify.inject com banco/fetch simulados, incluindo mudança de 200 para recusa na chamada seguinte; não constituem ensaio de logout real entre processos. Gerador e modelo de ambiente de Notificações atualizados. Nenhum .env existente alterado nesta etapa.

## T7 — confirmação de encaminhamento e retry

Consumer agora usa confirm channel e só confirma a original após confirm+drain do envio obrigatório/persistente. Tentativas e prazo ficam nos headers persistentes; até cinco falhas por linhagem, com 2s de espera, depois quarentena. Publicação não confirmada encerra o consumidor para recuperar entregas sem ACK. Nove testes locais passaram: confirm pendente/sucesso/nack/return, timeout, contagem até quinta falha, espera, commit antes de ACK, backpressure e deduplicação existente. Worker deve ser reiniciado após falha fatal.

O teste de retry usou repository/broker simulados, recriados entre entregas, e durou aproximadamente 8s. Não comprova reinício real do RabbitMQ. `docker info` falhou pois o socket do daemon não existe; ensaio real de interrupção/retomada permanece pendente. Entrega pode duplicar após confirm e antes de ACK; limite por cópia não é exatamente-cinco global sob crashes.

## T8 — avisos no frontend e ensaio real

Schema/role de Notificações estavam ausentes: migrations 001–003 aplicadas e primeira credencial notificacoes_app criada por scripts existentes. Arquivos locais .env, .env.app e .env.demo ignorados pelo Git, sem exposição de segredos. RabbitMQ container reserva-rabbitmq, imagem rabbitmq:4-management, portas 5672/15672 restritas a 127.0.0.1.

Frontend: cliente/provedor de avisos reutiliza criarClienteHttp; sessão em memória, três avisos recentes, contador não lido e leitura individual. Atualização manual ou ao navegar, com abort/cleanup; sem polling e sem email. Datas normalizadas para Fortaleza. 25 testes frontend passaram; build aprovado.

`node --test integration/middleware.integration.js` em Notificações passou com PostgreSQL e RabbitMQ reais, em cerca de 16s. Reserva b6e2ef86-0f51-415d-b59b-77df2c944dd5; confirmação 05b27af1-8280-45b2-8709-6d5067ea2f0c; cancelamento fa7f8fbd-03d5-4c79-952f-362678660b96. Reserva criada pelo repository real e publicada por dispatchOne real, não pelo login/frontend. Consumidor iniciado após publicação recuperou pendência. Republicação da confirmação foi ignorada como duplicada; SQL mostrou exatamente um aviso para esse event_id. Cancelamento gerou outro aviso. API via Fastify.inject listou dois avisos para o responsável, não para outro usuário, recusou leitura alheia com 403 e aceitou leitura pelo destinatário. Tokens estáticos de demo usados somente para o teste da API.

Nenhum processo do ensaio ficou rodando; container preservado. Histórico da reserva cancelada e dois avisos permanecem como evidência. Esta execução também verifica recuperação de evento publicado com consumidor parado; não verifica queda no meio do confirm nem retry/quarentena com broker real (T7). Ensaio no navegador e autenticação real entre serviços ainda aguardam T2.

## T9 — leitura da retirada na mesma transação

getStatusForReservation aceita o client transacional e withdraw o repassa. As consultas HTTP independentes preservam o uso padrão do pool. Correção em três linhas no repository, sem dependências novas. O teste de regressão com clientes isolados falhou antes (leitura fora da transação) e passou depois; verifica duas retiradas em paralelo, leitura do movimento e rollback/liberação de conexão em falha de leitura. Seis testes locais de Chaves passaram.

Chaves ainda não tinha schema/role neste banco. Aplicadas migrations 001–003 e criada primeira credencial restrita chaves_app com os scripts existentes; nenhum segredo exibido ou versionado, nenhum login existente redefinido. Configuração de CA usa caminho absoluto da CA de Reservas.

`node --env-file=.env --env-file=.env.demo --test --test-concurrency=1 integration/api.integration.js` em Chaves: 2 verificações aprovadas contando agrupador, aproximadamente 7s, com PostgreSQL/Supabase real e pool limitado a uma conexão. Retirada retornou 201, status retirada e dois itens de histórico (base + movimento), seguida de devolução e histórico completo. O teste limpou apenas seu próprio ID. HTTP para Reservas foi simulado; não comprova ainda tela/login real ou política de cancelamento com chave retirada.

## T10 — integração da tela de Chaves

Tela existente conectada ao cliente HTTP compartilhado, com token do login, listagem por data, retirada/devolução e histórico. Modo mock permanece explícito. Backend pagina salas e reservas (limite de 100 por página, até 100 páginas), confia no filtro de dia America/Fortaleza da API Reservas em vez de cortar data UTC e exibe todas as reservas da mesma sala. Totais físicos contam salas, não linhas de reservas.

27 testes frontend e 7 backend passaram; build aprovado. Teste de 101 reservas em uma sala, incluindo UTC que corresponde ao dia anterior em Fortaleza, confirmou paginação, horário, 101 linhas reservadas e três chaves físicas. Teste frontend HTTP simulado cobre reler após retirada/devolução, histórico, token e erros 403/503. Integração PostgreSQL real de Chaves repetida: 2 verificações aprovadas (agrupador incluído); chamada a Reservas simulada e cleanup limitado ao ID do teste. Não houve ensaio visual/login real (T2).

Decisão de Gabriel: bloquear cancelamento até a devolução da chave. Registrada T10b para implementação com coordenação concorrente entre serviços; proteção ainda não implementada. Não alegar que consulta simples à API de Chaves seguida de cancelamento elimina essa corrida.

## T10b — bloqueio de cancelamento com chave retirada

Nova migração 004 de Chaves aplicada sem alterar migrações antigas; tabla de tombstones restrita à role chaves_app. Serviços não leem tabelas privadas um do outro. Segredo exclusivo de serviço criado nos arquivos locais de Chaves e Reservas, ignorados pelo Git; não usa sessão de funcionário. Chaves exige essa credencial para gravar o bloqueio. Cancelamento exige bloqueio confirmado; retirada verifica bloqueio na transação, sob o mesmo advisory lock por reserva. Após perda de resposta, retry conclui com segurança; não há expiração automática ou compensação que reabra retirada.

`node --env-file=.env --test integration/cancelamento.integration.js` em Chaves: 5 verificações passaram (4 subtestes + agrupador), ~82s. PostgreSQL real com roles chaves_app e reservas_app; APIs Fastify reais, chamadas entre elas via inject/Response, sem transporte TCP nem serviço de Usuários. Cenários: retirada bloqueia cancelamento, devolução permite, cancelamento primeiro impede retirada com snapshot antigo, cinco disputas simultâneas com uma vencedora, perda de resposta após bloqueio, retry, configuração ausente e credencial de usuário recusada no endpoint interno. Histórico preservado durante as verificações, limpeza final limitada aos IDs do teste. Nenhuma mensagem publicada no RabbitMQ por esse teste.

35 testes locais de Chaves/Reservas/Usuários passaram (33 anteriores e 2 novos do cliente/autorização). Testes existentes focados em autenticação ou regras isoladas usam bloqueio stub explicitamente; apenas o novo teste de coordenação comprova o protocolo completo com duas roles no banco. O teste middleware de Notificações agora exige Chaves rodando para cancelar, sem bypass.

Reiniciar os processos de ambas as APIs com a versão e configuração novas. A reserva pode permanecer confirmada após falha técnica do cancelamento, com retirada bloqueada: repetir cancelamento é o caminho de recuperação. Ensaio de login real e interface permanecem na T2.

## Credencial independente de Usuários e sessão HTTP real

Gabriel autorizou alternativa à espera do arquivo do colega. `configurar-acesso.js --local` cria usuarios_app_local INHERIT e concede membership em usuarios_app, sem ADMIN OPTION, sem alterar senha ou login da role original. Não é uma cópia de banco. Nova senha aleatória guardada somente em .env.app ignorado e 0600; .env administrativo local preparado a partir da configuração já disponível, com CA absoluta. API admite apenas as duas identidades restritas conhecidas.

Verificado no PostgreSQL: current_user=usuarios_app_local, acesso a usuarios.usuarios; DELETE negado, USAGE em schemas reservas/chaves/salas negado e atributos SUPERUSER/CREATEDB/CREATEROLE/BYPASSRLS falsos. Teste de integração de Usuários passou (2 verificações com agrupador): cadastro, login, consulta e logout com banco real. Sete testes locais passaram, incluindo novo teste de preservação de .env.app existente e ausência de vazamento de senha.

Três servidores iniciados nas portas 3003/3002/3001. Readiness via HTTP real retornou 200 nos três. Conta discente sintética criada por POST /auth/cadastro; login por POST /auth/login emitiu sessão real, aceita em /auth/me, /salas e /reservas. Depois de POST /auth/logout, as mesmas três rotas retornaram 401 com essa sessão. Conta e sessões desse ensaio removidas apenas pelos respectivos IDs; nenhuma credencial foi impressa. Processos usados no teste encerrados ao final.

T2 já não está bloqueada por senha: falta ensaio completo de criação/cancelamento pela interface e conferência final de migrations. T11/T12/T13 não foram executadas nesta etapa.

## Fechamento — execução integrada, interface e migrações

Este checkpoint substitui as pendências de ambiente/login dos registros históricos acima. Branch codex/integracao-front-back, base b97e1a1, com alterações locais ainda não commitadas. Node 24.16.0, cinco APIs nas portas 3003/3002/3001/3004/3005, PostgreSQL Supabase remoto com TLS, broker reserva-rabbitmq e frontend Vite 5173. Runtime com roles por serviço; nenhum segredo incluído nestas evidências.

Contas Discente Apresentação A/B/C e Funcionário Apresentação e sala identificada por TAG dc967847 provisionadas com IDs próprios. Senha aleatória e IDs apenas em codigo/.env.apresentacao (ignorado, 0600). preparar-apresentacao.mjs confere fixtures existentes sem sobrescrevê-las. iniciar-local.mjs sobe os cinco servidores, aguarda readiness e inicia dois workers e frontend; verificar-apresentacao.mjs exercita HTTP real, incluindo autenticação, banco e broker.

Ensaio HTTP aprovado: reserva 55fb906e-cc8d-47a6-83b3-d2875ea8a71f, confirmação acb06024-2b4c-4fc2-82a6-f45f7aa11f4b e cancelamento 7f380445-4bc0-419e-9628-4b81854d8a23. Resultado: conflito 409, retirada de discente 403, retirada pelo funcionário 201, cancelamento com chave retirada 409, devolução 200, histórico com três itens, cancelamento 200 e horário disponível. Dois avisos persistidos, aviso alheio não listado e leitura alheia 403; leitura do destinatário aceita. Logout invalidou a mesma sessão nas quatro APIs dependentes. Histórico da reserva cancelada preservado.

Navegador real, telas existentes: login discente → disponibilidade do próximo dia útil → participantes → confirmação → reserva consultada e aviso marcado → logout → login funcionário → retirada → recusa de cancelamento em Gestão → devolução → histórico de três itens → cancelamento → logout. Contas exclusivas desse teste visual foram desativadas e sessões revogadas; contas de apresentação permanecem ativas. Esse ensaio não cobriu cada fluxo de cadastro/administração de salas nem inspeção visual específica de reservas com minutos; estes casos têm cobertura automática nos respectivos escopos.

Históricos conferidos: Usuários 001–003, Salas 001–003, Reservas 001–004, Chaves 001–004 e Notificações 001–003. Os três hashes antigos de Usuários correspondem exatamente aos arquivos com CRLF; fontes atuais usam LF. Helper compartilhado aceita essas representações de quebra de linha, preserva os hashes já gravados e recusa mudança no conteúdo/whitespace restante. Teste local passou e runner de Usuários real concluiu sem reaplicar SQL antigo ou regravar hashes. Não houve redefinição de senha da role original.

Verificação final local: Usuários 7, Salas 22, Reservas 22, Chaves 7, Notificações 9, frontend 27 e hash de migrações 1: **95 aprovados**. Build Vite aprovado; sintaxe dos scripts e cinco runners aprovada; git diff --check sem problemas. Integrações reais anteriores não foram todas repetidas após mudanças apenas de documentação/comparação de hashes.

## T7 — falha com broker real

Teste integration/broker.integration.js aprovado duas vezes no vhost exclusivo codex-ensaio-t7-20261119. Quatro encaminhamentos com retry, quinta falha em quarentena, attempts=5. Repository lança falha de banco deliberadamente: transporte AMQP é real, queda do banco é injetada. Segunda fase interrompe a conexão depois de publicar a cópia e antes de o confirm chegar à lógica; original reaparece na fila. Consumidor reiniciado encaminha JSON inválido à quarentena; original processada e fila principal esvaziada. Teste ~8,2 s, processo ~18,2 s pelo timer pendente do confirm simulado. Vhost padrão da aplicação preservado. Repetição esvazia apenas filas do vhost de teste, verificando ausência de consumidores externos.

## T11 — disputa e limite encontrado

Comandos reproduzíveis em codigo/carga/README.md. Docker grafana/k6:1.4.2, digest sha256:3656673de3f30424e8ebcfa46acd9558d83b6a43612d0f668ffeac953950c6c7. POST /reservas, mesma sessão/grupo de três discentes e sala de apresentação, intervalo futuro isolado por execução. Não representa pessoas distintas nem mede publicação AMQP diretamente.

| Tentativas | Máximo simultâneo | 201 | 409 | Inesperados | p95 | p99 |
|---:|---:|---:|---:|---:|---:|---:|
| 2 | 2 | 1 | 1 | 0 | 6,20 s | 6,23 s |
| 10 | 10 | 1 | 9 | 0 | 12,35 s | 12,63 s |
| 50 | 50 | 1 | 14 | 35 | 22,34 s | 23,15 s |
| 100 | 10 | 1 | 99 | 0 | 8,91 s | 11,93 s |

50 simultâneas reprovaram, com 500/503 e timeouts; logs apontam espera de pool e dependências HTTP. Pool Reservas=2, limite da role=5 e timeouts locais não foram aumentados para esconder saturação. Progressão a 100 simultâneas interrompida. Depois, cenário explicitamente limitado a dez VUs processou 100 totais em ~83,5 s (1,20 req/s), sem erro inesperado. Thresholds de uma criação e N−1 conflitos passaram nos cenários aprovados.

SQL por execução comprovou exatamente uma reserva e um evento reserva.confirmada, inclusive no cenário reprovado. Registros cancelados via API, preservando histórico; sessões revogadas. IDs: 7d63796e-cb38-4e1b-908d-2a05131d311e (2), 0e26ab24-dabd-4c6c-bfab-9af47f26582b (10), 02d5c2cb-ce8b-47b9-ab96-cb25646c2149 (50) e d09d0a0b-2a0c-4ae8-848c-18fcd4795dc0 (100/c10). Critério original de 100 simultâneas continua aberto; 1000 clientes não foram testados.

## T12 — distribuição local entre réplicas

Proxy round-robin Node em 3010; API principal 3001 e réplica 3006. Header x-reservas-instancia identifica destino. Sem retry automático das escritas; mesmos banco, roles e dependências. Duas APIs com pool=2 e um worker compartilham limite de cinco conexões de Reservas.

GET autenticado /disponibilidade, mesmos dados, cinco VUs, 20 s e pausa de 200 ms. Uma API: 96 requisições, 4,61 req/s, p95 1,73 s, p99 3,82 s. Duas: 100 requisições, 4,83 req/s, p95 0,99 s, p99 4,06 s; 50 requisições em cada instância. Zero falhas HTTP/checks nas duas execuções. Sem métricas de CPU, repetição ou controle de cache/aquecimento: **não comprova ganho de escala**.

Disputa adicional via proxy: duas tentativas, uma para cada API, um 201/um 409/zero inesperados. SQL: uma reserva e um evento; reserva 2da5a29a-a5d5-43ad-a0cd-1ac9b7e5fc63 cancelada após verificar. Proxy e réplica encerrados ao final; sistema principal preservado para teste manual.

HTMLs originais e resumos JSON sem tokens exportados em documentos/evidencias-middleware/carga-2026-11-19/. Incluído o relatório reprovado de 50. entrada.json e logs não exportados; conferência automática recusaria exportação contendo as credenciais locais conhecidas. A verificação de duas instâncias usa verificacao-2.json, gerado por último; o primeiro cenário de duas tentativas tem ID registrado acima e resumo próprio.
