# Plano: fluxo integrado e apresentação de 19/11/2026

## Estado e escopo
Pull realizado de origin/feat/integracao-telas-reservas (0a94eee) na branch codex/integracao-front-back; merge local b97e1a1. A branch remota develop ainda estava antiga. Sem push. Alterações anteriores da demo preservadas no stash `backup-demo-local-antes-review-2026-11-19`; não reaplicar automaticamente sobre as telas novas.

Revisão cobre a integração 0a94eee e os serviços adicionados que ela chama. Verificação atual: Node 24.16.0, 55 testes locais backend (Usuários 5, Salas 22, Reservas 20, Chaves 4, Notificações 4), 17 frontend e build aprovado. As contagens incluem subtestes; não representam cobertura integral. Banco real, navegador integrado e carga não foram exercitados nesta revisão. Relato anterior de 64 testes e ensaio manual é evidência fornecida pela equipe, não ensaio desta sessão.

## Decisões de arquitetura
- Integrar as telas existentes; não criar outra interface de reservas.
- Reservas continua autoridade de conflitos, usando transação, locks por sala/participante e outbox.
- O backend recebido usa senhas scrypt e sessões opacas próprias, NÃO Supabase Auth. Manter esse mecanismo durante os reparos de hoje; migrar para Supabase Auth exige decisão explícita e uma tarefa própria. Não ativar VITE_AUTH_PROVIDER=supabase esperando compatibilidade com as sessões atuais.
- Priorizar login → disponibilidade → participantes → criar → consultar → cancelar com banco real. Em seguida avisos persistentes e Chaves, se houver tempo para verificar.
- Modo integrado deve exigir URLs/identidade reais e falhar quando dependências falham; tokens estáticos e catálogos fallback ficam restritos ao modo demonstrativo.
- Usar o painel nativo do k6 em vez de desenvolver dashboard. Separar integridade concorrente, capacidade observada e ganho de escalabilidade.

## Achados que guiam o plano
1. P1: cadastro anônimo aceita perfil funcionario e emite sessão privilegiada (usuarios/app.js:86-113; repository.js:43-63). Também aceita usuario_id fornecido pelo cliente. Reproduzido via Fastify.inject com banco simulado.
2. P1: withdraw chama getStatusForReservation antes de COMMIT, mas essa leitura usa pool em vez do client transacional (chaves/repository.js:155 e 50-51). Outra conexão não vê o INSERT. Com duas retiradas ocupando o pool max=2, ambas ainda precisam de conexão adicional. Reproduzido com conexões simuladas isoladas: resposta na-recepcao após retirada.
3. P1: Inicio, GestaoReservas, ServicoChaves e contador de avisos usam exports mock de services/reservas/index.js. Após criar pela API, Inicio pode dizer que não há reserva; gestão cancela somente localStorage.
4. P1: Chaves e Notificações só aceitam tokens estáticos (respectivos demo.js). Sessão emitida por Usuarios/auth/login recebe 401 nesses serviços. Não basta ligar suas telas ao HTTP.
5. P1: consumer.js envia evento inválido à fila de erro e dá ACK sem publisher confirm (linhas 20-25 e 39-45, canal comum em 56). Queda de conexão nessa janela pode perder o evento.
6. P2: o mesmo consumidor dá nack(requeue=true) imediato em toda falha de banco (49), sem atraso/limite; falha persistente mantém reentrega e logs indefinidamente.
7. P2: Disponibilidade descarta minutos (horaDeDT e linha 116); reserva 15:30–16:30 libera indevidamente a célula 16–17 e intervalo 15:15–15:45 vira bloco de largura zero. A API impede duplicidade, mas a interface oferece horário ocupado.

## Prioridade e dependências
T1 → T2 → T3 → T4/T5 → checkpoint do fluxo central.
T6 e T7 → T8 → checkpoint do middleware.
T6 e T9 → T10 → checkpoint de Chaves.
Fluxo central validado → T11 → T12 opcional → T13.
Checklist detalhado em tasks/todo.md. Implementação incremental autorizada por Gabriel após a revisão. T1 concluída; resultados em tasks/todo.md.

## Demonstração de concorrência e capacidade
Primeiro ensaiar 2, 10, 50 e 100 tentativas HTTP para uma sala/intervalo inicialmente livre. Usar uma tentativa por usuário virtual, sem retry automático. Para afirmar 100 grupos distintos: preparar 100 responsáveis/sessões e três participantes distintos por grupo; se reutilizar uma sessão/grupo, descrever como 100 requisições, não 100 pessoas. Pré-validar cadastro, atividade, tokens e sala antes da disputa. Resultado-alvo: exatamente um 201, 99 respostas 409, uma reserva e um evento de confirmação no banco. Contar separadamente 401, 422, 5xx e timeouts: não são prova de conflito resolvido. Limpar/cancelar apenas IDs dessa execução após verificar a evidência.

Para throughput, usar outro cenário sem disputa pelo mesmo recurso, com leitura autenticada de disponibilidade e, se necessário, escritas distribuídas. Registrar VUs, total de requisições, duração, req/s, p50/p95/p99, erros, CPU, pool e backlog. A serialização de uma única sala é esperada e não mede ganho de escala.

Só alegar balanceamento/escalabilidade após comparar uma versus duas instâncias de Reservas atrás de proxy, mesmo banco e carga, registrar instância atendente e verificar integridade nas duas. O pool atual é 2 por processo; latência do Supabase e Usuários/Salas podem ser gargalos. Não prometer melhoria. 1000 requisições totais não equivalem a 1000 simultâneas. Subir para 1000 apenas após patamares anteriores, em ambiente autorizado e sem erros de saturação; não faz parte do mínimo de hoje.

Painel: https://grafana.com/docs/k6/latest/results-output/web-dashboard/
Execução proposta: `K6_WEB_DASHBOARD=true K6_WEB_DASHBOARD_EXPORT=relatorio.html k6 run <cenario>`; cenário ainda será criado. Relatório com gráficos exige duração maior que três períodos de agregação; corrida curta pode usar período menor ou resumo final explícito.

## Riscos e dúvidas
- Cadastro de funcionário deve ser provisionado administrativamente; confirmação institucional/matrícula não é comprovada pelo domínio do email. Definir a fonte real, sem afirmar integração SIGAA inexistente.
- Gabriel confirmou: bloquear cancelamento até devolver a chave. T10b implementada: bloqueio persistente em Chaves, lock compartilhado entre retirada e bloqueio, credencial exclusiva de serviço e testes concorrentes em PostgreSQL real. Login real e ensaio visual ainda aguardam T2.
- Não alterar migrações aplicadas ou credenciais existentes; verificar schemas/permissões antes de aplicar migrations pendentes.
- Supabase Auth permanece opção futura. Para hoje, a aplicação ainda não pode ser divulgada como produção: fallback demo, entrega de email e implantação não estão resolvidos.
- Se o tempo acabar: apresentar somente o fluxo central verificado e a disputa concorrente; identificar módulos ainda simulados na própria interface.

## Checkpoint final
Gabriel autorizou iniciar as tarefas incrementalmente após a revisão. Dúvidas novas sobre regras de negócio devem ser consultadas antes da implementação. Evidências devem conter commit, comandos, resultados e limites, nunca tokens ou dados pessoais.

## Encerramento do ensaio de 19/11

Fluxo integrado real e visual aprovado; iniciar e verificar pelos scripts codigo/iniciar-local.mjs e codigo/verificar-apresentacao.mjs. T11 encontrou limite: 50 simultâneas reprovaram; 100 totais/10 simultâneas passaram. T12 mostrou distribuição entre duas APIs e integridade, sem provar escala. T13 consolidada. Critérios de capacidade original e medição de recursos continuam explícitos em todo.md; não ampliar carga sem resolver a saturação. Relatórios exportados e roteiro atualizados.

## Reteste de 24/11

T11 aprovada nos quatro patamares, até 100 tentativas simultâneas. A espera na fila de criações mantém a integridade mas leva o p95 a 37,38 s no maior patamar. O roteiro de partida aguarda o RabbitMQ e foi validado pelo ensaio HTTP. Os resultados atualizados e o desenho da comparação de réplicas estão no guia de carga e no checklist.
