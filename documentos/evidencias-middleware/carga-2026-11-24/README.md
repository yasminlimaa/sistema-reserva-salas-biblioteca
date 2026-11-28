# Reteste de concorrência e distribuição — 24/11/2026

Base Git `ac7923b` com a correção de concorrência desta rodada. Aplicação e proxy no mesmo Mac arm64 (8 CPUs lógicas informadas pelo Node 24.16.0), PostgreSQL de desenvolvimento no Supabase via TLS, RabbitMQ local e gerador k6 em Docker `grafana/k6:1.4.2`. Comandos e parâmetros em [guia de carga](../../../codigo/carga/README.md). A sessão e os três discentes da apresentação são fictícios e compartilhados pelas tentativas. Cada rodada de escrita usa um intervalo próprio.

O reteste da configuração anterior com 50 simultâneas voltou a retornar um `201`, 14 conflitos, 24 respostas `503` e 11 respostas `500`. Os logs mostraram pressão nas chamadas HTTP e falhas na operação de Reservas sob forte concorrência. A correção limita a oito criações em processamento por instância e consulta conflitos confirmados antes de abrir a transação. A escrita ainda requer bloqueio e nova verificação na transação, mesmo entre réplicas. As permissões e os pools de banco continuam iguais.

| VUs e tentativas | 201 | 409 | Erros inesperados | req/s | p95 | p99 |
|---:|---:|---:|---:|---:|---:|---:|
| 2 | 1 | 1 | 0 | 0,41 | 4,80 s | 4,85 s |
| 10 | 1 | 9 | 0 | 1,10 | 8,90 s | 9,07 s |
| 50 | 1 | 49 | 0 | 2,44 | 20,22 s | 20,47 s |
| 100 | 1 | 99 | 0 | 2,60 | 37,38 s | 38,22 s |

Os resumos `reteste-ajustado-*-sql.json` registram uma reserva e um evento `reserva.confirmada` por intervalo. A verificação cancela a reserva criada e revoga a sessão ao fim. O [relatório de 100 tentativas](reteste-ajustado-100.html) mede um pico de concorrência na mesma sala. O p95 inclui toda a espera do cliente, inclusive a fila interna. Isso demonstra a regra de integridade nesse cenário. A latência observada limita o uso sob carga e exige novas medições para estimar capacidade em outros cenários.

## Comparação de uma e duas instâncias

Quatro rodadas na sequência 1–2–2–1. Cada rodada fez 7 segundos de aquecimento, seguidos por uma medição de 20 segundos. O k6 executou a mesma consulta autenticada de disponibilidade, com cinco VUs e pausa de 200 ms entre iterações. Usa o mesmo proxy, sala, intervalo, sessão e dependências. A segunda API ficou ociosa nas rodadas de uma instância e o pool permaneceu em duas conexões por processo. A CPU abaixo é a diferença do tempo de CPU acumulado das APIs, lido via `ps -o time=` antes e depois da medição, em segundos. Não inclui Docker, serviços de apoio ou PostgreSQL remoto.

| Rodada | Instâncias | Consultas 3001/3006 | req/s | p95 | p99 | CPU 3001/3006 | Erros |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 1 | 118/0 | 5,66 | 904 ms | 1.050 ms | 0,78/0,00 s | 0 |
| 2 | 2 | 59/59 | 5,71 | 855 ms | 1.137 ms | 0,31/0,40 s | 0 |
| 3 | 2 | 59/59 | 5,70 | 870 ms | 1.113 ms | 0,36/0,47 s | 0 |
| 4 | 1 | 119/0 | 5,72 | 844 ms | 1.004 ms | 0,60/0,01 s | 0 |

As duas instâncias dividiram as leituras igualmente. A vazão ficou próxima de 5,7 req/s em todas as rodadas. O p99 das duas rodadas com duas instâncias foi maior que o das duas rodadas com uma. Este ensaio de leitura curto, com cinco VUs e dependências compartilhadas, mostra a distribuição de tráfego. Ele não demonstra ganho de vazão ou capacidade máxima.

Na disputa adicional de escrita via proxy, cada instância recebeu uma tentativa e o k6 contou um `201`, um `409 CONFLITO_HORARIO` e nenhum erro inesperado. A consulta SQL encontrou uma reserva e um evento de confirmação. A reserva foi cancelada e a sessão revogada. Proxy e réplica de teste foram encerrados.
