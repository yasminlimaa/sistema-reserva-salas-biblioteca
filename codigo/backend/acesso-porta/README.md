# Acesso por QR Code

O servico da porta roda somente localmente em `http://127.0.0.1:3006`. Ele consulta Salas e Reservas com o token de funcionario ja presente no ambiente da demonstracao; esse token nunca e enviado ao painel da porta.

## Demonstracao local

Em um PowerShell com as variaveis locais da demonstracao:

```powershell
node --env-file=codigo/backend/reservas/.env.app --env-file=codigo/backend/reservas/.env.demo codigo/backend/acesso-porta/server.js
cd codigo/porta-sala; npm run dev
```

Abra `http://127.0.0.1:5174/?sala=<UUID-da-sala>`. O proxy Vite encaminha `/api/porta` para a API local da porta. O frontend principal tambem encaminha essa rota para exibir a leitura no Servico de Chaves.

## Regras verificadas

A autorizacao consulta Reservas e exige `status=confirmada`, mesma sala e instante entre 15 minutos antes do inicio (inclusive) e o fim (exclusivo). Leituras duplicadas da mesma reserva sao suprimidas por 30 segundos para evitar reabertura pela mesma leitura da camera.

Para testes sem alterar o relogio da maquina, `buildApp({ now })` recebe um relogio injetado. Execute:

```powershell
cd codigo/backend/acesso-porta; npm test
```

O registro de leituras fica na memoria do processo da porta, adequado para a demonstracao local e apagado em reinicio. Chaves o associa estritamente por `reservaId`, nunca por sala.

Configure `QR_SIGNING_SECRET` no ambiente do processo da porta com segredo aleatório de pelo menos 32 bytes, sem variável Vite e sem versioná-lo. A emissão exige sessão autorizada a consultar a reserva em Reservas; o QR assinado expira após cinco minutos. O painel da porta exige credencial de funcionário para consultar a agenda, mantida somente na memória da página. Leituras no Serviço de Chaves usam a sessão do funcionário.

A assinatura protege a integridade e autenticidade do token, não identifica fisicamente quem o apresenta: o portador pode compartilhá-lo até expirar. A abertura permanece simulada; leituras e bloqueio temporário de repetição ficam em memória e não sobrevivem a reinício.

O supervisor `node codigo/carga/demonstrar-qrcode.mjs` gera o segredo temporário em memória e usa as variáveis `INTEGRATION_*` locais descritas nos testes de integração. O relatório de uma execução anterior ao QR assinado não comprova o novo fluxo.
