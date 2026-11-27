# Validação e teste sustentado RabbitMQ

## Linha de base preservada

Os relatórios `benchmark-resultado-*.md` registram as execuções existentes.
Em 26/11/2026, os cenários de 10, 100, 500 e 1.000 mensagens registraram,
respectivamente, 1.224,6; 5.371,1; 3.487,9 e 2.739,0 msg/s, com p95 de
5,1; 3,9; 15,3 e 24,3 ms. Cada cenário registrou zero erros e duplicatas.
São medições únicas, com quantidades diferentes, sem estimativa de dispersão.

## Auditoria da medição anterior

O tempo começa depois da topologia e do registro do consumidor e termina após
o cancelamento. Throughput é quantidade enviada dividida por esse tempo; o
script exige recebimento de todas as mensagens únicas para finalizar. Ele
aguarda publisher confirms em lotes de 25, inclusive o último, dentro do tempo.
O ACK manual é enviado antes do cancelamento, mas não há barreira explícita
no canal consumidor para comprovar que o broker o processou. A latência usa
relógio monotônico, do instante anterior à serialização/publicação até o
recebimento e validação da mensagem, antes do ACK. O p95 é o percentil por
ordem (nearest rank). Conexão, declaração da topologia e fechamento ficam fora
do tempo. Não mede processamento real nem persistência em banco.

O aumento de p95 nos lotes maiores é observado; uma única execução por tamanho
não identifica causa ou comprova saturação. As medições não são diretamente
comparáveis com uma taxa sustentada controlada.

## Execução manual

Nesta sessão `AMQP_URL` estava ausente; nenhum teste sustentado foi executado.
Com a variável já configurada de forma segura no PowerShell, na raiz do projeto:

```powershell
cd codigo/backend/demo-middleware
node .\sustained-benchmark.cjs 3 50 1
if ($LASTEXITCODE -ne 0) { throw 'Teste curto falhou; interrompa a progressão.' }
foreach ($consumidores in 1, 2) {
  foreach ($repeticao in 1..3) {
    node .\sustained-benchmark.cjs 30 100 $consumidores
    if ($LASTEXITCODE -ne 0) { throw 'Teste interrompido; examine o relatório antes de continuar.' }
  }
}
```

Argumentos: duração em segundos (1–30), taxa alvo em mensagens/s (1–1.000),
quantidade de consumidores (1 ou 2). Os consumidores são canais no mesmo
processo, não processos independentes. O cenário para ao atingir 100 mensagens
pendentes de recebimento ou confirmação, buffer cheio, erro ou prazo de drenagem.
Cada execução gera relatório próprio com métricas, pico de pendências, p95 e
p99; compare as três repetições de cada configuração pela faixa mínimo–máximo
e mediana. Não há dispersão a apresentar até que sejam executadas.

Throughput do teste sustentado é recebimentos únicos divididos pelo tempo desde
o início da publicação até concluir a drenagem, sem incluir a barreira final
de ACK. A latência termina antes do ACK. Uma operação síncrona no canal após os
ACKs atua como barreira de protocolo, sem medir confirmação individual de ACK.
Filas duráveis isoladas expiram 60 segundos após deixarem de ser usadas; exchanges
auto-delete são removidos após a fila. Os testes não reiniciam o broker.

Permanecem pendentes a execução real, comparação entre consumidores, análise de
dispersão, medição de CPU/memória e verificação de comportamento com serviços e
banco isolados. Uma taxa limitada e uma execução curta sem erro não demonstram
capacidade máxima ou estabilidade prolongada.
