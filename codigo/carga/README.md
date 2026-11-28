# Ensaios locais de concorrência e distribuição

Usar Node 24, Docker/RabbitMQ ativo e os cinco serviços iniciados pelo roteiro em `documentos/roteiro-apresentacao-reservas.md`. Executar comandos desta página na raiz do repositório. Somente fixtures de apresentação; nunca apontar para produção.

## Disputa por uma sala

`preparar.mjs` autentica o Discente Apresentação A e prepara um intervalo isolado em 2088, com três participantes fictícios. São requisições da **mesma sessão/grupo**, não pessoas distintas. `entrada.json` contém token: fica ignorado pelo Git e não deve ser compartilhado.

```bash
nvm use 24
node codigo/carga/preparar.mjs 100
docker run --rm \
  -v "$PWD/codigo/carga:/scripts:ro" \
  -v "$PWD/codigo/.carga-local:/dados" \
  -e K6_WEB_DASHBOARD=true -e K6_WEB_DASHBOARD_PERIOD=1s \
  -e K6_WEB_DASHBOARD_PORT=-1 \
  -e K6_WEB_DASHBOARD_EXPORT=/dados/disputa-100.html \
  grafana/k6:1.4.2 run --summary-export=/dados/resumo-100.json /scripts/disputa.js
node codigo/carga/verificar.mjs
```

Abrir o HTML em `codigo/.carga-local/` no navegador após o teste. O último comando comprova uma reserva e um evento `reserva.confirmada` no PostgreSQL, cancela apenas essa reserva, preserva o histórico e revoga a sessão da carga. Executá-lo também se o k6 reprovar os thresholds; não encadear com `&&`. Se a execução não criou reserva, a verificação falha explicitamente. Não apagar registros arbitrariamente.

Para ensaios menores: preparar 2 ou 10 e ajustar `CONCORRENCIA` e nomes de saída. Sem `CONCORRENCIA`, o máximo de VUs é o total de tentativas. Interromper a progressão quando houver saturação.

## Resultados reais em 24/11/2026

| Tentativas simultâneas | 201 | 409 | Erros inesperados | p95 | p99 |
|---:|---:|---:|---:|---:|---:|
| 2 | 1 | 1 | 0 | 4,80 s | 4,85 s |
| 10 | 1 | 9 | 0 | 8,90 s | 9,07 s |
| 50 | 1 | 49 | 0 | 20,22 s | 20,47 s |
| 100 | 1 | 99 | 0 | 37,38 s | 38,22 s |

O reteste sem correção reproduziu 35 erros em 50 tentativas. Com a correção, a API admite oito criações em andamento por processo, enfileira as demais e recusa conflitos confirmados antes de adquirir bloqueios. A checagem transacional continua obrigatória antes da escrita. Todas as rodadas aprovadas tiveram uma reserva e um evento no banco e acabaram com a reserva cancelada. A latência inclui a espera na fila. Relatórios em `documentos/evidencias-middleware/carga-2026-11-24/`.

## Resultados históricos de 19/11/2026

| Total | Máximo simultâneo | 201 | 409 | Erros inesperados | p95 | p99 |
|---:|---:|---:|---:|---:|---:|---:|
| 2 | 2 | 1 | 1 | 0 | 6,20 s | 6,23 s |
| 10 | 10 | 1 | 9 | 0 | 12,35 s | 12,63 s |
| 50 | 50 | 1 | 14 | 35 | 22,34 s | 23,15 s |
| 100 | 10 | 1 | 99 | 0 | 8,91 s | 11,93 s |

Todas as verificações SQL encontraram uma reserva e um evento; reservas de ensaio canceladas. A execução de 50 simultâneas **reprovou** por erros 500/503 e timeouts nas dependências/pools. O teste de 100 totais durou cerca de 83,5 s, taxa de 1,20 req/s, com até 10 simultâneas.

Ambiente: notebook local, Node 24.16.0, PostgreSQL Supabase remoto com TLS, pool de Reservas de duas conexões e dependências HTTP compartilhadas. A role Reservas admite cinco conexões; não aumentar pools sem orçamento global. Latência da rede, consulta de identidade, validação de participantes/sala e serialização da sala afetam o resultado. Relatórios e JSON sem credenciais em `documentos/evidencias-middleware/carga-2026-11-19/`.

## Uma e duas instâncias

Proxy Node nativo em 3010, round-robin, header `x-reservas-instancia`, sem retry de escrita. A API principal continua em 3001. Para a segunda, em outro terminal:

```bash
cd codigo/backend/reservas
nvm use 24
PORT=3006 PGAPPNAME=reservas-replica-2 node --env-file=.env.app --env-file=.env.demo server.js
```

Na raiz, iniciar o proxy com `BACKENDS=3001 node codigo/carga/proxy.mjs` para a primeira medição. Após encerrá-lo com Ctrl+C, iniciar `BACKENDS=3001,3006 node codigo/carga/proxy.mjs` para a segunda. Em outro terminal, preparar uma sessão e executar cada medição:

```bash
node codigo/carga/preparar.mjs 2
docker run --rm \
  -v "$PWD/codigo/carga:/scripts:ro" -v "$PWD/codigo/.carga-local:/dados" \
  -e K6_WEB_DASHBOARD=true -e K6_WEB_DASHBOARD_PERIOD=1s \
  -e K6_WEB_DASHBOARD_PORT=-1 -e K6_WEB_DASHBOARD_EXPORT=/dados/capacidade.html \
  grafana/k6:1.4.2 run --summary-export=/dados/capacidade.json /scripts/capacidade.js
```

Preservar arquivos com nomes diferentes para comparar. O cenário faz apenas GET autenticado de disponibilidade, cinco VUs, 20 segundos, pausa de 200 ms. Não mede transporte de avisos. Depois, disputar duas escritas pelo proxy, usando a mesma entrada preparada:

```bash
docker run --rm \
  -v "$PWD/codigo/carga:/scripts:ro" -v "$PWD/codigo/.carga-local:/dados" \
  -e BASE_URL=http://host.docker.internal:3010 \
  grafana/k6:1.4.2 run /scripts/disputa.js
node codigo/carga/verificar.mjs
```

Em 19/11: uma instância fez 96 consultas (4,61 req/s), p95 1,73 s, p99 3,82 s, zero erros. Duas fizeram 100 (4,83 req/s), 50 em cada, p95 0,99 s e p99 4,06 s, zero erros. A disputa via proxy enviou uma tentativa a cada API: um 201, um 409, uma reserva e um evento no banco.

No reteste de 24/11, use a mesma entrada nas quatro rodadas, na ordem 1–2–2–1. Antes de cada medição de 20 segundos, rode o mesmo comando com `--duration 7s` para aquecer e sem exportar o resumo. Leia `ps -p PID -o time=` para cada API antes e depois da medição. Registre a diferença em segundos. As quatro medições ficaram próximas de 5,7 req/s, com divisão igual nas rodadas de duas instâncias e nenhum erro. Veja os dados brutos e a interpretação nas [evidências de 24/11](../../documentos/evidencias-middleware/carga-2026-11-24/README.md).

As rodadas medem distribuição e integridade entre réplicas sob cinco VUs. Banco e demais serviços permanecem compartilhados, e a capacidade máxima exigiria outro ensaio. Encerre o proxy e a réplica com Ctrl+C ao terminar. Imagem usada `grafana/k6:1.4.2`, digest `sha256:3656673de3f30424e8ebcfa46acd9558d83b6a43612d0f668ffeac953950c6c7`.
