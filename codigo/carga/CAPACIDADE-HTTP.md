# Preparação de capacidade HTTP — taxa aberta

## Estado e objetivo

100.000 requisições/hora equivalem a 27,78 req/s em média; 1.000.000/h a 277,78 req/s. São objetivos, não resultados. O ensaio preparado aqui é uma primeira etapa **somente de leitura**; não comprova capacidade do sistema completo nem representa a mistura pretendida de 95% consultas e 5% escritas.

O sistema atual não expõe uma identidade verificável do banco ou vhost associado a um processo HTTP. Uma API em `127.0.0.1` pode estar conectada ao PostgreSQL remoto da apresentação. Os UUIDs sintéticos por si só também não provam isolamento. Por isso este incremento não envia POST, não cancela e não apaga registros. Para habilitar a mistura será necessário um controlador que inicie e supervisione os próprios processos com URLs validadas para o PostgreSQL e vhost de integração, assegure fixtures realmente sintéticas e confirme o destino de cada processo e dependência; somente depois poderá liberar escritas e verificações de integridade por IDs do ensaio. Um simples indicador de ambiente não oferece essa garantia. O schema de Salas tem `bloco`, mas não possui entidade biblioteca; múltiplas bibliotecas não podem ser afirmadas como cobertas.

## Evidências e gargalos

Em 24/11, 100 tentativas simultâneas disputaram a mesma sala, intervalo, sessão e participantes, no PostgreSQL remoto via TLS: uma criação, 99 conflitos e p95 37,38 s. O limite de oito criações simultâneas por instância e a fila interna contribuem para o tempo observado; não foi medido o custo isolado de cada componente. Nas leituras, quatro rodadas 1–2–2–1 com cinco VUs, 200 ms de pausa, sete segundos de aquecimento e 20 s de medição ficaram entre 5,66 e 5,72 req/s, com dependências e banco compartilhados. Não são limites gerais. Consulte [evidências originais](../../documentos/evidencias-middleware/carga-2026-11-24/README.md).

Reservas, Salas e Usuários usam pools de até duas conexões por processo e timeouts de 10 s. Disponibilidade autentica via Usuários quando configurado, valida sala via Salas e consulta Reservas; cada chamada HTTP entre serviços tem timeout de 5 s. Criação valida sala e participantes via HTTP, verifica conflito antes e dentro da transação, toma advisory locks por sala e por participante, insere reserva, participantes e outbox na mesma transação. O publicador único usa `SKIP LOCKED`, lotes até 100 e polling de 2 s. O cancelamento chama Chaves enquanto mantém a transação aberta, hipótese de aumento do tempo de retenção de conexão e locks.

Existem índices parciais de reservas confirmadas por sala/intervalo e de outbox pendente, além do índice de participantes. O predicado com `OR EXISTS` e as consultas de data com conversão de fuso merecem `EXPLAIN (ANALYZE, BUFFERS)` em dados sintéticos; não há plano medido aqui. Saturação do pool, tempo de rede interserviços, locks e custo de SQL são hipóteses, não causas comprovadas da vazão anterior. Não aumentar pools sem orçamento global de conexões.

## Primeiro patamar de leitura: procedimento

### Bootstrap local de Salas e Usuários

Com `INTEGRATION_ADMIN_DATABASE_URL`, `INTEGRATION_PG_CA_CERT_PATH` e `INTEGRATION_RESERVAS_DATABASE_URL` já configuradas no PowerShell integrado, na raiz do repositório:

```powershell
. .\codigo\carga\preparar-http-integracao.ps1
```

O ponto inicial é necessário para manter `INTEGRATION_SALAS_DATABASE_URL` e `INTEGRATION_USUARIOS_DATABASE_URL` na sessão atual. O script cria credenciais aleatórias guardadas com DPAPI do usuário Windows em `codigo/.carga-local/http-integracao-credenciais.json`, sem exibi-las. O bootstrap verifica a URL administrativa e a conexão efetiva local TLS, aplica as migrations oficiais 001–003 de Salas e Usuários em uma transação, cria a role local de Usuários e ativa a role de Salas somente quando criada nesta execução. Não altera `reservas_app`. Em repetição, autentica com as credenciais guardadas; se uma role existente tiver outra senha ou estado incompatível, para sem rotacioná-la. Se houver falha após commit durante a verificação final, as credenciais são mantidas para diagnóstico e repetição. Backups de credenciais DPAPI só são recuperáveis sob o mesmo usuário/contexto Windows. O arquivo é ignorado pelo Git.

Para uma consulta de teste, após interromper o supervisor antigo e mantendo as variáveis de integração na sessão:

```powershell
node codigo/carga/iniciar-http-integracao.mjs --verificar-get --preparar-k6
```

Após validar as três conexões dos processos supervisionados, o supervisor cria em transação três salas ativas, um discente e uma sessão sintética persistida, com identificadores aleatórios. Um manifesto sem token é salvo em `codigo/.carga-local/` antes da transação. Testa `/auth/me`, `/salas/:id` e `/disponibilidade` com a sessão real, mantendo as APIs até Ctrl+C. No encerramento normal, revoga o gate e remove apenas os IDs e marcadores da execução, verificando resíduos; se a limpeza falhar ou o processo for encerrado abruptamente, preserve o manifesto para inspeção. A limpeza exige novamente a conexão administrativa local validada e nunca apaga reservas preexistentes. Esse GET é uma verificação funcional única, não um teste de carga. Nenhuma destas operações foi executada com as credenciais reais nesta sessão.

`--preparar-k6` prepara um gate de leitura em loopback com capacidade aleatória, limitado às salas e intervalos desta execução e revogado ao encerrar o supervisor. O token não é impresso. O script k6 continua bloqueado: falta implementar a passagem da capacidade ao processo k6 supervisionado e comprovar conectividade do Docker até esse gate; não se deve abrir o gate em todas as interfaces para contornar isso.

**Bloqueado:** `capacidade-aberta.js` recusa iniciar. O iniciador `node codigo/carga/iniciar-http-integracao.mjs` prepara três processos Node com ambientes explícitos, portas 3003/3002/3001 e URLs HTTP locais fixas. Ele não usa os arquivos `.env` e verifica socket, role, banco e TLS por meio das conexões adquiridas pelos próprios pools dos processos; qualquer falha de inicialização encerra os filhos. Requer `INTEGRATION_RESERVAS_DATABASE_URL`, `INTEGRATION_SALAS_DATABASE_URL`, `INTEGRATION_USUARIOS_DATABASE_URL` e `INTEGRATION_PG_CA_CERT_PATH` já configuradas. As portas precisam estar livres. Não foi executado com banco real nesta sessão: sua operação e as dependências ainda precisam ser verificadas no ambiente configurado. A verificação adicional de identidade em cada aquisição de conexão adiciona uma consulta SQL ao perfil do teste e precisa ser contabilizada ao interpretar latência e throughput.

A ferramenta `node codigo/carga/preverificar-http.mjs` valida URLs locais, abre suas próprias conexões e verifica socket, usuário, banco, TLS e presença dos schemas/contagens, mas termina com `teste_http_autorizado: false`. Exige também `INTEGRATION_ADMIN_DATABASE_URL`; nunca imprime URLs ou credenciais. Contagem de registros ativos não comprova que sejam sintéticos. O manifesto de fixtures permanece em `codigo/.carga-local/`, fora do Git.

O iniciador `codigo/iniciar-local.mjs` carrega `.env.app` e `.env.demo` de cada serviço e herda o ambiente; não deve ser usado como prova de isolamento. O novo iniciador fixa as URLs de comunicação a localhost e supervisiona os filhos, mas ainda falta um mecanismo que vincule a autorização do teste e das fixtures à vida desses processos, além da validação real da conectividade Docker → API. Não executar os scripts existentes que configuram acesso ou alteram senhas.

O script existente `capacidade.js` faz leitura com cinco VUs em modelo fechado; `capacidade-aberta.js` usa chegada aberta. Antes de qualquer carga, o operador deve confirmar que a API local, todas as dependências e o banco por trás dela são de integração, sem dados reais e sem outros consumidores concorrentes. A variável de confirmação é apenas uma barreira operacional, não prova o destino. Configure uma sessão sintética já existente e crie manualmente `codigo/.carga-local/capacidade-aberta.json` (ignorado pelo Git, não compartilhe o token), com pelo menos uma sala ativa e intervalos sintéticos:

```json
{"token":"TOKEN_DA_SESSAO_SINTETICA","casos":[{"sala_id":"20000000-0000-4000-8000-000000000001","inicio":"2088-01-01T00:00:00Z","fim":"2088-01-01T01:00:00Z"}]}
```

Acrescente casos de salas e horários sintéticos efetivamente provisionados no ambiente isolado. Não use fixtures da apresentação em banco compartilhado. Não rode `preparar.mjs` ou `verificar.mjs` para este teste: eles fazem login, cancelamento ou logout e foram desenhados para outro ensaio.

Na raiz, em PowerShell, com o proxy existente em `3010`, k6 em Docker e a API local já verificada:

```powershell
docker run --rm -v "${PWD}/codigo/carga:/scripts:ro" -v "${PWD}/codigo/.carga-local:/dados" -e CARGA_INTEGRACAO=confirmada -e RATE=5 -e DURATION_SECONDS=60 -e MAX_VUS=300 grafana/k6:1.4.2 run --summary-export=/dados/capacidade-aberta-5.json /scripts/capacidade-aberta.js
```

Só após analisar resultados e ausência de saturação, repetir manualmente com `RATE=10`, depois `20` e `30`, usando nomes de saída distintos. Cada execução é um patamar separado; não há progressão automática. `RATE × DURATION_SECONDS` é a taxa nominal agendada (ex.: 300 iterações para 5/s por 60 s), `iteracoes_iniciadas` mede as iniciadas, `dropped_iterations` as não iniciadas por falta de VUs e `respostas_http_recebidas` as que receberam resposta HTTP. `http_reqs` e a duração efetiva incluindo drenagem permitem calcular throughput realizado; não confundir com taxa nominal. `http_req_duration` registra média, p95 e p99 do GET; o teste exige resposta 200 com `disponivel` booleano, e contabiliza falhas de transporte, status e contrato como inesperadas. Ajustar limites de latência e erros acordados antes de tratar qualquer resultado como aprovação de capacidade.

Guardar resumo JSON, configuração sem token, versões/commit, número de instâncias, limites de conexões, CPU/memória de todos os processos, métricas do gerador e duração. Em paralelo, quando autorizadas, obter amostras somente de leitura do pool (`totalCount`, `idleCount`, `waitingCount` se instrumentado), `pg_stat_activity`/wait events, planos de consulta, outbox pendente/atraso e filas ready/unacknowledged. Estas métricas ainda não estão instrumentadas automaticamente; não inferir zero quando ausentes. Numa futura etapa de escrita, registrar os IDs de cada solicitação, correlação e status e verificar conflitos, uma outbox por criação e aviso por evento, incluindo timeout com resultado ambíguo. Não executar limpeza até garantir destino isolado e rastreabilidade.

Parar a progressão ante `dropped_iterations`, erros inesperados, saturação sustentada ou violação dos limites de latência; uma medição de 30 req/s por um minuto não comprova 100.000 por hora nem estabilidade durante uma hora.
