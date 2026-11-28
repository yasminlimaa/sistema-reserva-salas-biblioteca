# Benchmark RabbitMQ local

Data UTC: 2026-11-26T17:15:38.669Z

Uma conexão, um publicador e um consumidor; lotes de até 25 confirmações, prefetch 25. Mensagens persistentes, ACK manual e dados sintéticos. Latência medida no mesmo processo entre publicação e recebimento, incluindo espera no broker; processamento é apenas validação e ACK. Tempo total inclui publicação, recebimento e cancelamento do consumidor, exclui conexão e criação da topologia.

| Enviadas | Recebidas únicas | Duplicadas | Erros | Tempo (ms) | msg/s | Média (ms) | p95 (ms) | Máxima (ms) |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 10 | 10 | 0 | 0 | 8.2 | 1224.6 | 4.5 | 5.1 | 5.1 |

## Reprodução no PowerShell

Configure AMQP_URL na sessão, sem registrar credenciais, e execute em codigo/backend/demo-middleware:

```powershell
node .\benchmark.cjs 10 100 500 1000
```

Cada fila tem nome aleatório e expira após 60 segundos sem uso; o exchange é removido automaticamente após o desaparecimento da fila. Resultados refletem somente AMQP local, sem banco ou serviços reais.
