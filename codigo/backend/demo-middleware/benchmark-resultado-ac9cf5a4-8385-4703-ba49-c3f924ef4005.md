# Benchmark RabbitMQ local

Data UTC: 2026-11-26T17:15:48.757Z

Uma conexão, um publicador e um consumidor; lotes de até 25 confirmações, prefetch 25. Mensagens persistentes, ACK manual e dados sintéticos. Latência medida no mesmo processo entre publicação e recebimento, incluindo espera no broker; processamento é apenas validação e ACK. Tempo total inclui publicação, recebimento e cancelamento do consumidor, exclui conexão e criação da topologia.

| Enviadas | Recebidas únicas | Duplicadas | Erros | Tempo (ms) | msg/s | Média (ms) | p95 (ms) | Máxima (ms) |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 100 | 100 | 0 | 0 | 18.6 | 5371.1 | 3.1 | 3.9 | 4.0 |
| 500 | 500 | 0 | 0 | 143.4 | 3487.9 | 6.1 | 15.3 | 23.5 |
| 1000 | 1000 | 0 | 0 | 365.1 | 2739.0 | 8.2 | 24.3 | 28.1 |

## Reprodução no PowerShell

Configure AMQP_URL na sessão, sem registrar credenciais, e execute em codigo/backend/demo-middleware:

```powershell
node .\benchmark.cjs 10 100 500 1000
```

Cada fila tem nome aleatório e expira após 60 segundos sem uso; o exchange é removido automaticamente após o desaparecimento da fila. Resultados refletem somente AMQP local, sem banco ou serviços reais.
