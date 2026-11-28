# Benchmark controlado de mensageria

O teste usa um publicador e um consumidor no mesmo processo, mensagens
sintéticas persistentes, confirmações do publicador em lotes de 25 e ACK manual.
Cada cenário usa exchange e fila próprios com nomes aleatórios. A fila expira
após 60 segundos sem uso; o exchange é removido automaticamente quando sua
última ligação desaparece. Nenhuma fila existente é removida.

## Reprodução no PowerShell

Configure `AMQP_URL` na sessão usando suas credenciais locais, sem compartilhá-la
ou registrá-la em arquivos versionados. Na raiz do projeto:

```powershell
cd codigo/backend/demo-middleware
node .\benchmark.cjs 10 100 500 1000
```

O primeiro cenário é uma verificação pequena. A execução interrompe a
progressão em caso de erro, perda detectada ou duplicação; o prazo por cenário
é de 30 segundos. Ao concluir todos os cenários, um arquivo Markdown com nome
único é criado no diretório atual. Não é necessário reiniciar o broker.

O tempo total começa após a criação da topologia e termina após o cancelamento
do consumidor. A latência mede o intervalo entre publicar e receber cada evento
no mesmo processo, incluindo a espera no broker; o processamento é somente
validação e ACK. Não mede banco, serviços reais, uso de CPU/memória ou
desempenho ponta a ponta. Uma execução isolada não prova estabilidade sob
carga prolongada nem sobrevivência a reinicialização.

## Resultado desta preparação

Pendente: `AMQP_URL` não estava disponível na sessão de execução. Nenhuma
métrica de desempenho foi coletada e não há diagnóstico de saturação ainda.
