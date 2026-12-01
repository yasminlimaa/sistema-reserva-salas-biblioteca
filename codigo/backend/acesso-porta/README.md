# Acesso por QR Code

O servico da porta roda somente localmente em `http://127.0.0.1:3006`. Ele consulta Salas e Reservas com o token de funcionario ja presente no ambiente da demonstracao; esse token nunca e enviado ao painel da porta.

## Demonstracao local

Em um PowerShell com as variaveis locais da demonstracao:

```powershell
node --env-file=codigo/backend/reservas/.env.app --env-file=codigo/backend/reservas/.env.demo codigo/backend/acesso-porta/server.js
cd codigo/porta-sala; npm run dev
```

O proxy Vite encaminha `/api/porta` para a API local da porta. O pareamento seguro exige HTTPS de mesma origem, PostgreSQL com a migração de leitores e a CA configurada. A URL ou parâmetro `sala` não determina a sala do dispositivo. O frontend principal também encaminha essa rota para exibir a leitura no Serviço de Chaves.

## Regras verificadas

A autorizacao consulta Reservas e exige `status=confirmada`, mesma sala e instante entre 15 minutos antes do inicio (inclusive) e o fim (exclusivo). Leituras duplicadas da mesma reserva sao suprimidas por 30 segundos para evitar reabertura pela mesma leitura da camera.

Para testes sem alterar o relogio da maquina, `buildApp({ now })` recebe um relogio injetado. Execute:

```powershell
cd codigo/backend/acesso-porta; npm test
```

O registro de leituras fica na memoria do processo da porta, adequado para a demonstracao local e apagado em reinicio. Chaves o associa estritamente por `reservaId`, nunca por sala.

Configure `QR_SIGNING_SECRET` no ambiente do processo da porta com segredo aleatório de pelo menos 32 bytes, sem variável Vite e sem versioná-lo. A emissão exige sessão autorizada a consultar a reserva em Reservas; o QR assinado expira após cinco minutos. O painel da porta exige credencial de funcionário para consultar a agenda, mantida somente na memória da página. Leituras no Serviço de Chaves usam a sessão do funcionário.

A assinatura protege a integridade e autenticidade do token, não identifica fisicamente quem o apresenta: o portador pode compartilhá-lo até expirar. A abertura permanece simulada; leituras e bloqueio temporário de repetição ficam em memória e não sobrevivem a reinício.

## Concorrência e limites da revogação

O serviço valida o dispositivo no início da requisição e novamente em um ponto de autorização transacional (`SELECT ... FOR SHARE` em `acesso_porta.leitores`) imediatamente antes do acionamento da porta em `POST /porta/validar-qr` e antes da resposta de `GET /porta/dia`. Como revogação e substituição usam `SELECT ... FOR UPDATE` na mesma linha do leitor (e a mesma ordem de bloqueio `leitores -> pareamentos` no pareamento), há serialização estrita sem deadlocks:

- Revogação iniciada ou concluída antes do ponto de autorização bloqueia a abertura (`403`) sem acionar a porta.
- Operação que já alcançou efetivamente o ponto de autorização (`FOR SHARE` adquirido) não é cancelada retroativamente; a revogação aguarda a conclusão desse ponto crítico e só então confirma, garantindo que nenhuma abertura ocorra após o término da revogação.
- A sessão do funcionário é verificada no microsserviço `usuarios` via HTTP; não há transação distribuída (2PC) entre `usuarios` e `acesso-porta` para um logout concorrente após `/auth/me`.

O supervisor `node codigo/carga/demonstrar-qrcode.mjs` usa o contrato anterior e não comprova o novo fluxo autenticado por dispositivo. Para a matriz com PostgreSQL descartável, execute `node codigo/backend/acesso-porta/integration/postgres-descartavel.mjs` na raiz, em ambiente Docker local autorizado.
