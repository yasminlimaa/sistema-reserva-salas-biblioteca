# Implantação acadêmica isolada (Google Cloud / Docker Compose)

O cadastro de demonstração é desativado por padrão. Para habilitá-lo deliberadamente, defina `CADASTRO_PUBLICO_DISCENTE=true` no ambiente de implantação e atualize somente o serviço de usuários e o frontend após testes e aprovação. O acesso direto ao formulário é `/?cadastro=1`. Os dados são autodeclarados e não há verificação de vínculo ou e-mail; use dados fictícios e senhas exclusivas. O limite por processo é compartilhado: 120 tentativas de cadastro e 120 de login por minuto; uma única origem pode esgotá-lo. Para desativar, defina a opção como `false` e atualize somente o serviço de usuários. Não exclua dados ou volumes no rollback; as contas criadas permanecem.

Esta pasta contém a configuração completa para publicar os dois frontends (`frontend` em `/` e `porta-sala` em `/porta/`), os seis microsserviços (`usuarios`, `salas`, `reservas`, `chaves`, `notificacoes`, `acesso-porta`), os dois workers (`reservas-outbox`, `notificacoes-worker`), PostgreSQL com TLS 1.3 obrigatório, RabbitMQ e Caddy como proxy reverso em uma única VM Ubuntu com Docker Compose.

## Arquitetura de segurança adotada

- **Modo de implantação estrito (`DEPLOY_MODE=true`, `NODE_ENV=production`)**:
  - Tokens fictícios (`DEMO_TOKEN_*`) e `DEMO_MODE=true` são recusados na inicialização de todos os serviços e workers.
  - O cadastro público (`POST /auth/cadastro` e `GET /matriculas/:numero`) é bloqueado com `403 CADASTRO_RESTRITO` por ausência de integração real com o SIGAA.
  - O endpoint `/demo/catalogo` não é registrado em `DEPLOY_MODE=true`.
- **Isolamento de rede e banco**:
  - PostgreSQL, RabbitMQ, as 6 APIs e os 2 workers executam exclusivamente na rede Docker `interno` (`internal: true`), sem portas publicadas no host e sem acesso direto à internet.
  - Apenas o Caddy participa também da rede `borda` para receber tráfego HTTP/HTTPS (e consultar o ACME do Let's Encrypt quando o overlay HTTPS estiver ativo).
  - O PostgreSQL gera CA e certificado próprios em volumes separados (`postgres_tls` privado e `postgres_ca` somente leitura), recusa conexões `hostnossl` e exige TLS 1.3 com verificação integral do certificado (`PG_CA_CERT_PATH=/run/postgres-ca/ca.crt`, `rejectUnauthorized: true`).
  - Cada domínio usa sua própria role restrita (`usuarios_app`, `salas_app`, `reservas_app`, `chaves_app`, `notificacoes_app`) com RLS habilitado.
- **Comunicação interna segregada (sem `SERVICE_BEARER_TOKEN` nem sessões temporárias de funcionário)**:
  - `reservas` → `chaves`: `CHAVES_SERVICE_TOKEN` exclusivo para bloqueio de cancelamento (`/interno/reservas/:id/bloqueio-cancelamento`).
  - `acesso-porta` → `reservas`: `PORTA_RESERVAS_TOKEN` com tokens HMAC de curta duração (60 s), `aud: reservas` e escopos distintos `porta:agenda` (`/interno/porta/salas/:id/agenda`) e `porta:validar` (`/interno/porta/reservas/:id`).
  - `acesso-porta` → `salas`: `PORTA_SALAS_TOKEN` com `aud: salas` e escopo `porta:agenda` (`/interno/porta/salas/:id`).
  - Painel `/porta/` (`porta-sala`) → `acesso-porta`: `GET /porta/:salaId/dia` e `POST /porta/validar-qr` exigem `PORTA_TERMINAL_TOKEN` (credencial dedicada de terminal, inválida em qualquer outro serviço e sem acesso a `/porta/leituras-qr`) ou sessão real de `funcionario`.
  - `GET /porta/leituras-qr` aceita exclusivamente sessão real de `funcionario` validada em `usuarios`.
  - `chaves` encaminha a sessão real do `funcionario` autenticado para `salas`, `reservas` e `usuarios`.
- **Proxy reverso (Caddy)**:
  - Bloqueia com `404` todas as rotas internas (`/api/*/interno/*`, `/api/*/demo/*`, `/api/*/ready`, `/api/usuarios/discentes/validacao`, `/api/usuarios/usuarios/*`).
  - Redireciona `/porta` → `/porta/` (`308`) e serve o build de `porta-sala` compilado com `VITE_BASE_PATH=/porta/` via `handle_path /porta/*`.
  - Define cabeçalhos `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin` (e `Strict-Transport-Security` no perfil HTTPS) e remove o cabeçalho `Server`.
- **Minimização de dados pessoais (PII)**:
  - `GET /discentes` e `GET /usuarios/:id` (por funcionário) não expõem `email` nem `telefone`.
  - `GET /usuarios/:id` recusa com `403` consultas de discentes a outros usuários.
  - Os endpoints internos da porta retornam apenas `reserva_id`, `sala_id`, `inicio`, `fim` e `status`.
  - As contas de apresentação são 100% sintéticas, sem dados pessoais reais.

## 1. Preparação segura na VM (sem abrir portas públicas ainda)

No servidor Ubuntu (`biblioteca-ufma`), dentro da pasta `deploy/`:

```sh
cd ~/sistema-reserva-salas-biblioteca/deploy
./gerar-segredos.sh .env
docker compose --env-file .env -f docker-compose.yml config -q
```

O script `gerar-segredos.sh` gera 12 segredos aleatórios distintos com `openssl rand -hex 32` e permissão `0600`, sem exibi-los no terminal. **Nunca versione `.env` nem `.env.apresentacao`.**

## 2. Subir e validar localmente na VM (`127.0.0.1:8088`)

```sh
docker compose --env-file .env -f docker-compose.yml up -d --build
docker compose --env-file .env -f docker-compose.yml ps -a
```

Na primeira inicialização (volume `postgres_data` vazio), `postgres-tls.sh` cria a CA/certificado e `postgres-init.sh` aplica todas as migrações dos 5 domínios e configura as 5 roles restritas. **Nunca execute `docker compose down -v` nem `docker system prune` após inicializar o ambiente.**

Provisione as contas sintéticas e salas de apresentação (idempotente, sem exibir senhas):

```sh
node ./provisionar-apresentacao.mjs --env-file .env --compose-file docker-compose.yml --out .env.apresentacao
```

Execute a validação ponta a ponta completa pelo proxy local (`127.0.0.1:8088`):

```sh
node ./validar-deploy.mjs --base-url http://127.0.0.1:8088 --env-file .env --presentation-file .env.apresentacao
```

A validação verifica frontends (`/` e `/porta/` + assets), bloqueio de rotas internas, login real, disponibilidade, participantes sem PII, criação de reserva, outbox → RabbitMQ → notificações, emissão/validação de QR Code e abertura simulada, retirada/devolução de chaves, bloqueio de cancelamento com chave retida, cancelamento, alteração de perfil/senha e logout.

## 3. Publicação com HTTPS confiável (sem contratar domínio)

O leitor de câmera do painel `/porta/` exige contexto seguro HTTPS em navegadores externos. Para emitir certificado TLS confiável gratuitamente via Let's Encrypt com o Caddy:

1. Obtenha o IP externo estático (ou atual) da VM `biblioteca-ufma` no Google Cloud (ex.: `34.95.123.45`).
2. Escolha um nome DNS gratuito apontando para esse IP:
   - **Opção mais rápida (zero cadastro):** `sslip.io` — substitua os pontos por hífens: `34-95-123-45.sslip.io` (ou `34.95.123.45.sslip.io`).
   - **Opção amigável:** crie um subdomínio gratuito no DuckDNS (ex.: `biblioteca-ufma.duckdns.org`) apontando para o IP da VM.
3. Edite `deploy/.env` na VM e preencha apenas `SITE_ADDRESS` e `ACME_EMAIL`:
   ```env
   SITE_ADDRESS=34-95-123-45.sslip.io
   ACME_EMAIL=seu-email-academico@ufma.br
   ```
4. Somente após concluir a validação local da seção 2, libere HTTP (`tcp:80`) e HTTPS (`tcp:443`) no firewall do Google Cloud para a VM `biblioteca-ufma` (e no UFW se estiver ativo). Mantenha fechadas as portas `5432`, `5672`, `15672`, `3001-3006` e `8088`.
5. Suba o Caddy com o overlay HTTPS:
   ```sh
   docker compose --env-file .env -f docker-compose.yml -f docker-compose.https.yml up -d
   docker compose --env-file .env -f docker-compose.yml -f docker-compose.https.yml logs -f caddy
   ```
6. Valide o certificado e o fluxo completo via HTTPS:
   ```sh
   node ./validar-deploy.mjs --base-url "https://${SITE_ADDRESS}" --env-file .env --presentation-file .env.apresentacao
   ```

## Operação na apresentação

Para provisionar um funcionário de forma administrativa, após disponibilizar a imagem de `usuarios` que inclui `provisionar-funcionario.js`, execute em um terminal interativo na VM:

```sh
docker compose --env-file .env -f docker-compose.yml -f docker-compose.https.yml exec usuarios node provisionar-funcionario.js
```

Informe nome, e-mail `@ufma.br`, SIAPE de sete dígitos, unidade, telefone opcional e senha no prompt sem eco. A operação cria exclusivamente uma conta de funcionário e falha em caso de duplicidade; não altera usuários existentes. A pessoa pode entrar no painel `/porta/` com e-mail e senha; a credencial de terminal continua disponível.

- **Frontend principal:** `https://<SITE_ADDRESS>/`
- **Painel da porta (leitor QR):** `https://<SITE_ADDRESS>/porta/?sala=20000000-0000-4000-8000-000000000001` (ou `...0002`, `...0003`)
  - No campo *Credencial de funcionário* do painel `/porta/`, informe `PORTA_TERMINAL_TOKEN` (de `deploy/.env`) ou um token de sessão de `funcionario`.
- **Contas sintéticas:** consultadas localmente no arquivo restrito `deploy/.env.apresentacao` (nunca versionado).

## InterSCity

Não instale a pilha InterSCity incluída em `codigo/backend/interscity/deploy`: ela cria infraestrutura adicional desnecessária para reservas, QR Code, chaves ou notificações.
