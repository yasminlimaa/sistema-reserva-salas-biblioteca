# Tarefas — apresentação de 19/11/2026

Estado em 24/11: T1–T10b implementadas; fluxo integrado HTTP e visual aprovado. T11 aprovada até 100 tentativas simultâneas após correção. T12 compara uma e duas instâncias locais. T13 consolidada com nova verificação após reinício. Parágrafos de resultados anteriores abaixo são históricos.

## Checkpoint final desta execução

- [x] Cinco APIs, dois workers, frontend e broker reais funcionando neste checkout.
- [x] Login, reserva, conflito, retirada, recusa de cancelamento, devolução, histórico, cancelamento e avisos verificados por HTTP e nas telas existentes.
- [x] Em 24/11, 96 testes locais, 18 verificações de Reservas no PostgreSQL real e build aprovados. O ensaio de falha no RabbitMQ real foi aprovado em 19/11.
- [x] Migrações conferidas sem alterar senhas existentes ou histórico. Hashes LF/CRLF compatíveis.
- [x] Comandos, fixtures, relatórios e limitações registrados em documentos/roteiro-apresentacao-reservas.md e codigo/carga/README.md.
- [x] Gabriel confirmou o funcionamento pela interface. Em 24/11, nova partida das cinco APIs e dos dois workers e ensaio HTTP completo aprovados. O roteiro agora espera o RabbitMQ abrir suas portas antes de subir a aplicação.
- [x] T11: 100 tentativas simultâneas no mesmo horário, um 201, 99 conflitos de horário e zero erros inesperados. PostgreSQL confirmou uma reserva e um evento. p95 de 37,38 s.


## T1: Bloquear privilégio no cadastro público

- [x] Concluída

**Descrição:** Restringir cadastro público a discente e gerar UUID no servidor; funcionário provisionado administrativamente.

**Aceitação:**
- [x] POST anônimo com funcionario é recusado e não cria sessão.
- [x] usuario_id arbitrário não é aceito; cadastro discente e login continuam funcionando.

**Verificação:** node --test test/api.test.js em usuarios; verificar recusa via HTTP.

**Dependências:** Nenhuma

**Arquivos prováveis:**
- `codigo/backend/usuarios/app.js`
- `codigo/backend/usuarios/domain.js`
- `codigo/backend/usuarios/repository.js`
- `codigo/backend/usuarios/test/api.test.js`

**Escopo:** Médio (até cinco arquivos); dividir se surgir outro subsistema independente.

**Resultado (19/11/2026):** 6 testes locais de Usuários e 17 do frontend passaram; build aprovado. Regressão de cadastro privilegiado falhou antes da correção e passou depois. Rotas exercitadas com Fastify.inject, sem banco real. Login de funcionário previamente cadastrado coberto pela integração em memória. A tela de login orienta funcionário a procurar a administração. Nenhuma credencial ou migração alterada.

## T2: Preparar execução integrada reproduzível

- [x] Concluída

**Descrição:** Verificar banco e configurar os três serviços centrais e frontend com providers api; criar apenas dados de ensaio identificados.

**Aceitação:**
- [x] Migrations e roles confirmadas, sem sobrescrever senhas ou histórico. Usuários usa a credencial independente usuarios_app_local.
- [x] Usuários, Salas e Reservas respondem readiness; login válido acessa todos com o mesmo token.
- [x] Registrar comandos, seeds, portas e resultado sem segredos.

**Verificação:** db:check:app em cada serviço; test:integration em ambiente de teste, worker parado; npm run build no frontend.

**Dependências:** T1

**Arquivos prováveis:**
- `codigo/backend/usuarios/README.md`
- `codigo/backend/salas/README.md`
- `codigo/backend/reservas/README.md`
- `codigo/frontend/README.md`
- `documentos/evidencias-integracao-2026-11-19.md`

**Escopo:** Médio (até cinco arquivos); dividir se surgir outro subsistema independente.

### Checkpoint após T2
- [x] Testes focados aprovados e build frontend quando afetado.
- [x] Fluxo deste bloco verificado em serviços/banco reais e evidência registrada.
- [ ] Revisão com Gabriel; decidir se há tempo para o próximo bloco.

**Progresso (19/11):** Salas criada e credencial restrita validada com TLS; 3 verificações de integração real passaram. Providers API e URLs locais preparados. Evidências em documentos/evidencias-integracao-2026-11-19.md. Bloqueio de credencial resolvido: usuarios_app_local criada sem alterar senha original. Readiness e login/logout via HTTP real passaram nos três processos; falta ensaio completo de reservas pela interface e conferência final das migrations.

## T3: Corrigir ocupação com minutos

- [x] Implementação concluída; conferência visual integrada pendente.

**Descrição:** Preservar precisão dos horários e usar sobreposição de intervalos na grade.

**Aceitação:**
- [x] 15:30–16:30 bloqueia ambas as células sobrepostas; 15:15–15:45 não desaparece.
- [x] Horários adjacentes continuam permitidos e respostas antigas continuam descartadas.

**Verificação:** node --test src/services/disponibilidade/index.test.js; build; conferir grade no navegador.

**Dependências:** T2 para ensaio integrado; correção e testes isolados antecipados por autorização de Gabriel.

**Arquivos prováveis:**
- `codigo/frontend/src/pages/Disponibilidade.jsx`
- `codigo/frontend/src/services/disponibilidade/index.test.js`

**Escopo:** Médio (até cinco arquivos); dividir se surgir outro subsistema independente.

**Resultado:** 20 testes frontend passaram e build aprovado. Três regressões cobrem minutos, intervalos curtos, adjacência e dados inválidos. A grade usa as mesmas funções testadas para posicionar blocos e bloquear células. Conferência visual com os serviços reais permanece pendente junto à T2.

## T4: Ligar resumo inicial ao banco

- [x] Implementação e ensaio conjunto com banco concluídos.

**Descrição:** Reutilizar provedor real de reservas e passar sessão para Inicio.

**Aceitação:**
- [x] Reserva criada na interface aparece nas consultas reais; ensaio integrado concluído.
- [x] Falha HTTP não vira lista vazia nem consulta localStorage no modo API.

**Verificação:** Testes frontend e build; criar, reler, cancelar e reler no navegador e SQL.

**Dependências:** T2 para ensaio integrado; implementação antecipada por autorização de Gabriel.

**Arquivos prováveis:**
- `codigo/frontend/src/App.jsx`
- `codigo/frontend/src/pages/Inicio.jsx`
- `codigo/frontend/src/services/minhas-reservas/index.js`
- `codigo/frontend/src/services/minhas-reservas/index.test.js`

**Escopo:** Médio (até cinco arquivos); dividir se surgir outro subsistema independente.

**Resultado:** Inicio recebe token e reutiliza minhasReservasProvider; filtra/ordena reservas atuais, trata erro sem lista vazia falsa e descarta respostas após cleanup. Nenhuma chamada ao mock de reservas no modo API. Avisos mock não são exibidos como dados reais: integração permanece T8. Testes HTTP simulados de criação→releitura→cancelamento→releitura sem localStorage e de 503 passaram. Total: 22 testes frontend e build aprovados.

## T5: Ligar gestão do funcionário à API

- [x] Implementação e autorização/persistência reais verificadas.

**Descrição:** Usar listagem/cancelamento reais na tela existente; estado de chave indisponível deve ser explícito até T10.

**Aceitação:**
- [x] Funcionário vê e cancela reserva de outro usuário no banco.
- [x] Permissões verificadas no backend, independentemente do perfil no navegador.

**Verificação:** Teste de token discente/funcionário e cancelamento persistido; build.

**Dependências:** T1; T2 para validação integrada (implementação antecipada autorizada).

**Arquivos prováveis:**
- `codigo/frontend/src/pages/GestaoReservas.jsx`
- `codigo/frontend/src/App.jsx`
- `codigo/frontend/src/services/minhas-reservas/index.js`
- `codigo/frontend/src/services/minhas-reservas/index.test.js`

**Escopo:** Médio (até cinco arquivos); dividir se surgir outro subsistema independente.

### Checkpoint após T5
- [ ] Testes focados aprovados e build frontend quando afetado.
- [ ] Fluxo deste bloco verificado em serviços/banco reais e evidência registrada.
- [ ] Revisão com Gabriel; decidir se há tempo para o próximo bloco.

**Resultado:** Gestão recebe token e usa provedor compartilhado com filtro de data, erros explícitos e abort/cleanup. Cancelamento usa retorno da API; não altera localStorage no modo API. Chaves aparecem como consulta indisponível até T10. Nome do responsável sem catálogo retorna UUID, sem inventar nome. Mantida política de cancelamento sem antecedência. 23 testes frontend e build passaram; teste HTTP simulado verifica data, token e propagação de 403 mesmo com perfil editado no estado. Critérios com banco e autorização real permanecem pendentes até T2.

## T6: Aceitar sessões em Chaves e Notificações

- [x] Implementação e sessão real entre processos verificadas.

**Descrição:** Reutilizar o contrato /auth/me já utilizado por Salas; adaptar erros sem criar nova arquitetura compartilhada.

**Aceitação:**
- [x] Login real aceito e logout recusado nas quatro APIs dependentes; expiração/inatividade cobertas nos testes locais.
- [x] Indisponibilidade de Usuários retorna 503, sem conceder identidade fallback.

**Verificação:** node --test test/*.test.js em ambos; login/logout real atravessando os serviços.

**Dependências:** T2 para ensaio real; adaptação e testes isolados antecipados.

**Arquivos prováveis:**
- `codigo/backend/chaves/demo.js`
- `codigo/backend/chaves/test/api.test.js`
- `codigo/backend/notificacoes/demo.js`
- `codigo/backend/notificacoes/test/api.test.js`

**Escopo:** Médio (até cinco arquivos); dividir se surgir outro subsistema independente.

**Resultado:** adapters locais de Chaves/Notificações consultam /auth/me com timeout e preservam 401/403/503; rejeitam identidade inativa, inconsistente e JSON inválido. Nenhuma nova camada/dependência; ServiceError próprio preserva o tratamento de cada API. Gerador/modelo de ambiente de Notificações agora inclui USUARIOS_API_URL. 10 testes locais passaram (5 por serviço). HTTP e banco simulados; logout/revogação entre processos reais ainda pendente. Tokens estáticos continuam restritos ao modo demo existente.

## T7: Garantir destino dos eventos e limitar retries

- [x] Implementação e ensaio no RabbitMQ real concluídos.

**Descrição:** Confirmar publicação na quarentena antes do ACK e implementar tentativas com atraso/limite persistente.

**Aceitação:**
- [x] Conexão interrompida antes do confirm chegar à lógica mantém original recuperável; broker real em vhost isolado.
- [x] Banco indisponível não gera requeue imediato infinito; limite termina em quarentena.
- [x] Reentrega do mesmo event_id persiste um aviso.

**Verificação:** Teste de confirm pendente/falha e retries; ensaio RabbitMQ com consumidor interrompido e retomado.

**Dependências:** Nenhuma

**Arquivos prováveis:**
- `codigo/backend/notificacoes/consumer.js`
- `codigo/backend/notificacoes/test/api.test.js`
- `codigo/backend/notificacoes/README.md`

**Escopo:** Médio (até cinco arquivos); dividir se surgir outro subsistema independente.

**Resultado:** 9 testes de Notificações passaram. Confirm e drain precedem ACK; retry persistente com attempts/retry_at, atraso de 2s e até 5 tentativas por cópia. Falha de encaminhamento interrompe worker e deixa original sem ACK para reentrega. Deduplicação existente preservada. Docker daemon indisponível nesta máquina: queda/retomada com broker real não ensaiadas. Nenhuma configuração de broker existente alterada.

## T8: Mostrar avisos persistidos na interface

- [x] Implementação e ensaio no navegador com login real concluídos.

**Descrição:** Ligar avisos e contador existentes à API de Notificações com sessão.

**Aceitação:**
- [x] Confirmação/cancelamento geram avisos persistidos; aviso e leitura conferidos na interface com login real.
- [x] Outro usuário não lê nem marca aviso alheio; repetição não duplica.

**Verificação:** Testes frontend/build; rastrear reservation_id/event_id no banco, broker e tela, sem usar observar-eventos como consumidor concorrente.

**Dependências:** T6,T7,T4

**Arquivos prováveis:**
- `codigo/frontend/src/services/api/notificacoes.js`
- `codigo/frontend/src/pages/Inicio.jsx`
- `codigo/frontend/src/App.jsx`
- `codigo/frontend/src/services/api/notificacoes.test.js`
- `codigo/frontend/vite.config.js`

**Escopo:** Médio (até cinco arquivos); dividir se surgir outro subsistema independente.

### Checkpoint após T8
- [ ] Testes focados aprovados e build frontend quando afetado.
- [ ] Fluxo deste bloco verificado em serviços/banco reais e evidência registrada.
- [ ] Revisão com Gabriel; decidir se há tempo para o próximo bloco.

**Resultado:** Provedor de avisos usa cliente HTTP existente, sessão, fuso Fortaleza e proxy de Notificações. Inicio mostra três avisos; App consulta contador/lista juntos e descarta respostas antigas. Leitura atualiza ambos; botão Atualizar avisos busca mensagens após processamento, sem polling. 25 testes frontend e build aprovados. Ensaio middleware real passou: reserva b6e2ef86-0f51-415d-b59b-77df2c944dd5 cancelada, dois avisos e duplicado ignorado. Não houve login real nem teste visual desta tela.

## T9: Ler retirada na mesma transação

- [x] Concluída

**Descrição:** Passar client adquirido até a leitura de status da retirada; preservar commit/rollback.

**Aceitação:**
- [x] Resposta de retirada retorna retirada e seu movimento recém-gravado.
- [x] Duas operações com pool=2 não esperam por terceira conexão; falha não deixa escrita parcial.

**Verificação:** Teste de conexões isoladas e test:integration em PostgreSQL real.

**Dependências:** Nenhuma

**Arquivos prováveis:**
- `codigo/backend/chaves/repository.js`
- `codigo/backend/chaves/test/api.test.js`
- `codigo/backend/chaves/integration/api.integration.js`

**Escopo:** Médio (até cinco arquivos); dividir se surgir outro subsistema independente.

**Resultado:** leitura de status/histórico agora recebe o client da retirada; chamadas HTTP de consulta mantêm pool padrão. Regressão falhou antes e passou depois. Seis testes locais aprovados, incluindo duas operações com clients isolados e rollback/liberação em falha de leitura. Integração PostgreSQL com role chaves_app e pool max=1 passou (2 testes contando agrupador), confirmando status retirada, movimento, devolução e histórico. A dependência Reservas foi simulada nesse teste. Schema/role ausentes foram preparados pelos scripts existentes; credencial restrita nova, arquivos ignorados. Teste removeu somente seu próprio registro.

## T10: Conectar tela de Chaves

- [x] Implementação de tela/API e ensaio visual com login real concluídos.

**Descrição:** Consumir endpoints existentes e histórico com sessão; corrigir paginação de listReservationsByDate antes de confiar no painel.

**Aceitação:**
- [x] Retirada/devolução e histórico consultados novamente pela API e na interface.
- [x] Reservas além de 100 e horários de Fortaleza são incluídos corretamente.
- [x] Política confirmada por Gabriel: bloquear cancelamento até devolver a chave. Implementação de integridade registrada em T10b abaixo.

**Verificação:** Testes backend/frontend e build; funcionário retira/devolve, discente recebe 403; atualizar passagem de token em App na tarefa T6/T8 conforme necessário.

**Dependências:** T6,T9; T2 configura banco de Chaves também

**Arquivos prováveis:**
- `codigo/frontend/src/pages/ServicoChaves.jsx`
- `codigo/frontend/src/components/HistoricoChavesModal.jsx`
- `codigo/frontend/src/services/api/chaves.js`
- `codigo/backend/chaves/demo.js`
- `codigo/backend/chaves/test/api.test.js`

**Escopo:** Médio (até cinco arquivos); dividir se surgir outro subsistema independente.

### Checkpoint após T10
- [ ] Testes focados aprovados e build frontend quando afetado.
- [ ] Fluxo deste bloco verificado em serviços/banco reais e evidência registrada.
- [ ] Revisão com Gabriel; decidir se há tempo para o próximo bloco.

**Resultado:** App passa token e tela usa provedor API existente no padrão do projeto, mantendo modo mock explícito. Listagem por data, retirada/devolução sem corpo vazio, histórico consultado ao abrir modal, erros visíveis, anti-duplo clique e descarte de respostas antigas. API de painel pagina Reservas/Salas e preserva filtro de Fortaleza do serviço de Reservas; todas as reservas da sala são exibidas, totais de chaves contam salas distintas. 27 testes frontend, 7 backend e build aprovados. Teste com 101 reservas e UTC na madrugada confirma dia de Fortaleza e múltiplas linhas na mesma sala. Integração real de Chaves repetida com sucesso (2 verificações, contando agrupador); dependência Reservas simulada. T2 ainda impede ensaio completo pelo login real.

## T10b: Bloquear cancelamento enquanto a chave estiver retirada

- [x] Concluída

**Descrição:** Regra aprovada por Gabriel nesta conversa. Bloquear no backend de Reservas, incluindo chave atrasada, até a devolução. A tela pode orientar, mas não é a barreira de integridade.

**Aceitação:**
- [x] Retirada confirmada impede cancelamento; após devolver, cancelamento libera horário e mantém históricos.
- [x] Retirada e cancelamento concorrentes não podem ambos ser confirmados em estado incompatível.
- [x] Falha de comunicação impede conclusão insegura e não é confundida com chave disponível.

**Verificação:** teste concorrente com banco real e dois serviços; confirmar ordem inversa das operações e recuperação de falha.

**Dependências:** T9/T10; definir protocolo atômico entre os domínios antes de editar. Uma consulta HTTP seguida de cancelamento sem coordenação é insuficiente. Preservar schemas/credenciais separados, sem acesso direto informal à tabela do outro serviço.

**Arquivos prováveis:** contratos de Reservas/Chaves, app/repository dos dois serviços e integração de concorrência. Dividir em protocolo, implementação por serviço e teste antes de executar se ultrapassar cinco arquivos.

**Escopo:** Planejamento de protocolo seguido de pequenos incrementos. Regra implementada e testada. Priorizar antes de teste de carga ou apresentar cancelamento com chave retirada.

**Resultado (19/11):** protocolo persistente em Chaves, endpoint com credencial exclusiva e chamada obrigatória no cancelamento de Reservas. Migração 004 aplicada. Configuração local segura preparada nos dois serviços. Duas APIs com roles distintas e PostgreSQL real passaram 5 verificações (incluindo agrupador) em ~82s: retirada→recusa→devolução→cancelamento, cancelamento anterior com snapshot antigo, cinco disputas concorrentes, perda da resposta após commit do bloqueio, retry idempotente, ausência de configuração e recusa de token de usuário no endpoint interno. Teste limpou apenas seus IDs. Mais 35 testes locais de Chaves/Reservas/Usuários aprovados (33 existentes + 2 novos do cliente/autorização). Falha após bloquear exige repetir cancelamento; não expirar/remover o tombstone automaticamente. Contratos e READMEs atualizados. Login real/navegador ainda aguardam T2.

## T11: Demonstrar disputa concorrente com k6

- [x] Concluída

**Descrição:** Cenário HTTP implementado, fixtures e verificação SQL vinculadas à execução. Shared iterations permite limitar concorrência; não há retry das escritas.

**Aceitação:**
- [x] Patamares 2/10/50/100 aprovados na versão corrigida; 100 tentativas válidas têm um 201 e 99 conflitos `409 CONFLITO_HORARIO`, sem erros inesperados.
- [x] SQL comprova uma reserva e um evento por intervalo de execução; mesma sessão/grupo fictício em todas as tentativas, sem alegar pessoas distintas.
- [x] HTML real exportado, incluindo o resultado reprovado de 50 simultâneas.

**Verificação:** k6 run codigo/carga/disputa.js com N parametrizado; asserts pós-teste, logs sem tokens; parar se ocorrerem timeouts/5xx.

**Dependências:** T2,T3,T4,T5 e checkpoint central

**Arquivos prováveis:**
- `codigo/carga/disputa.js`
- `codigo/carga/preparar.js`
- `codigo/carga/verificar.js`
- `codigo/carga/README.md`

**Escopo:** Médio (até cinco arquivos); dividir se surgir outro subsistema independente.

**Resultado final (24/11):** antes da correção, 50 simultâneas repetiram 35 erros inesperados. Após limitar criações em andamento e encurtar o caminho de conflitos confirmados, 2, 10, 50 e 100 simultâneas tiveram uma vencedora, N−1 conflitos e zero erros inesperados. PostgreSQL confirmou uma reserva e um evento em cada rodada; as reservas de ensaio foram canceladas. No maior cenário o p95 foi de 37,38 s. Evidências na pasta `documentos/evidencias-middleware/carga-2026-11-24`.

## T12: Comparar uma e duas instâncias — opcional

- [x] Experimento local concluído em quatro rodadas; distribuição confirmada.

**Descrição:** Adicionar proxy local para duas instâncias de Reservas; repetir carga não disputada e corrida de integridade.

**Aceitação:**
- [x] Header e contadores: 50 consultas em cada instância, zero erros.
- [x] Comparar mesmos dados, duração e carga com 1 e 2 réplicas: req/s, p95/p99, CPU das APIs e erros.
- [x] Disputa de duas escritas: uma por réplica, um 201, um 409, uma reserva/evento no SQL.

**Verificação:** Configurar proxy, executar k6 nos dois cenários e conferir SQL; banco e dependências compartilhados, portas locais, pools documentados.

**Dependências:** T11

**Arquivos prováveis:**
- `codigo/carga/compose.yaml`
- `codigo/carga/nginx.conf`
- `codigo/carga/capacidade.js`
- `codigo/carga/README.md`

**Escopo:** Médio (até cinco arquivos); dividir se surgir outro subsistema independente.

### Checkpoint após T12
- [x] Verificações do k6 e do PostgreSQL aprovadas.
- [x] Fluxo verificado em serviços e banco reais, com evidências registradas.

**Resultado final:** proxy Node nativo em 3010, APIs 3001/3006, sem dependência nova. Cinco VUs por 20 s: uma API 4,61 req/s, p95 1,73 s/p99 3,82 s; duas 4,83 req/s, p95 0,99 s/p99 4,06 s. Sem CPU, repetição controlada ou garantia de aquecimento equivalente; comparação robusta permanece aberta. Distribuição e integridade comprovadas, escala não. Comandos em codigo/carga/README.md.

**Reteste de 24/11:** sequência 1–2–2–1, aquecimento antes de cada rodada. A vazão ficou entre 5,66 e 5,72 req/s, sem erros. Nas duas rodadas com duas APIs, a divisão foi 59/59. A disputa posterior teve um pedido por API, uma vencedora e um evento no banco. Medições de p95, p99 e CPU estão nas evidências de 24/11. Sem ganho de vazão observado no cenário medido.

## T13: Ensaiar apresentação e consolidar evidências

- [x] Concluída

**Descrição:** Atualizar status e roteiro com apenas o que foi verificado, limitações e tarefas da equipe.

**Aceitação:**
- [x] Login, reserva, conflito, cancelamento e avisos demonstrados com persistência.
- [x] Chaves validada; capacidade e distribuição apresentadas com os limites observados.
- [x] Diff e testes revisados; integração registrada no commit local `ac7923b`.

**Verificação:** Reexecutar testes focados após mudanças e build; ensaio manual completo com professor como público-alvo.

**Dependências:** T11; T8/T10/T12 conforme escopo concluído

**Arquivos prováveis:**
- `documentos/status-reservas.md`
- `documentos/roteiro-apresentacao-reservas.md`
- `documentos/evidencias-integracao-2026-11-19.md`

**Escopo:** Médio (até cinco arquivos); dividir se surgir outro subsistema independente.
