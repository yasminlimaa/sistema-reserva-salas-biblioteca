# Demo RabbitMQ: publicador e consumidor

Os dois scripts usam o exchange `logs` do tipo `fanout`. O publicador envia um
evento sintético `reserva.confirmada`; o consumidor cria uma fila temporária e
exibe cada mensagem recebida.

## Executar no PowerShell

Em um primeiro terminal, defina a conexão apenas para a sessão atual e inicie
o consumidor:

```powershell
cd codigo/backend/demo-middleware
$env:AMQP_URL = "amqp://USUARIO:SENHA@127.0.0.1:5672/VHOST"
node .\receive_logs.cjs
```

Em outro terminal, defina a mesma variável e publique o evento:

```powershell
cd codigo/backend/demo-middleware
$env:AMQP_URL = "amqp://USUARIO:SENHA@127.0.0.1:5672/VHOST"
node .\emit_logs.cjs
```

Substitua `USUARIO`, `SENHA` e `VHOST` pelos valores locais. Se o vhost for o
padrão `/`, ele precisa ser codificado como `%2F` na URL.

## Configuração segura

Não coloque a URL nem a senha nos arquivos `.cjs`, no `package.json` ou em
arquivos versionados. Para desenvolvimento, configure-a no perfil ou
gerenciador de segredos da máquina; use `.env.example` somente como modelo sem
credenciais se o ambiente de execução carregar arquivos `.env`. Em ambientes
compartilhados, injete `AMQP_URL` por secrets do ambiente de execução.

Os scripts falham logo no início com uma mensagem clara quando `AMQP_URL` não
está definida.

Para o teste isolado do broker, defina `AMQP_URL` e execute
`node --test .\reliability.test.cjs`. Ele cria uma fila durável com nome
aleatório e expiração de 60 segundos após ficar sem uso. O teste verifica
persistência configurada e reentrega após fechar o canal sem ACK; não reinicia
o broker, portanto não comprova sobrevivência a reinicialização.
