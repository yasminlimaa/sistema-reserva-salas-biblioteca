# Implantação acadêmica isolada (Google Cloud / Docker Compose)

O cadastro de demonstração é desativado por padrão. Para habilitá-lo deliberadamente, defina `CADASTRO_PUBLICO_DISCENTE=true` no ambiente de implantação e atualize somente o serviço de usuários e o frontend após testes e aprovação. O acesso direto ao formulário é `/?cadastro=1`. Os dados são autodeclarados e não há verificação de vínculo ou e-mail; use dados fictícios e senhas exclusivas. O limite por processo é compartilhado: 120 tentativas de cadastro e 120 de login por minuto; uma única origem pode esgotá-lo. Para desativar, defina a opção como `false` e atualize somente o serviço de usuários. Não exclua dados ou volumes no rollback; as contas criadas permanecem.

Esta pasta contém a configuração completa para publicar os dois frontends (`frontend` em `/` e `porta-sala` em `/porta/`), os seis microsserviços (`usuarios`, `salas`, `reservas`, `chaves`, `notificacoes`, `acesso-porta`), os dois workers (`reservas-outbox`, `notificacoes-worker`), PostgreSQL com TLS obrigatório, RabbitMQ e Caddy como proxy reverso em uma única VM Ubuntu com Docker Compose.

## Arquitetura de segurança adotada

- **Modo de implantação estrito (`DEPLOY_MODE=true`, `NODE_ENV=production`)**:
  - Tokens fictícios (`DEMO_TOKEN_*`) e `DEMO_MODE=true` são recusados na inicialização de todos os serviços e workers.
  - O cadastro público (`POST /auth/cadastro` e `GET /matriculas/:numero`) é bloqueado com `403 CADASTRO_RESTRITO` por ausência de integração real com o SIGAA.
  - O endpoint `/demo/catalogo` não é registrado em `DEPLOY_MODE=true`.
- **Isolamento de rede e banco**:
  - PostgreSQL, RabbitMQ, as 6 APIs e os 2 workers executam exclusivamente na rede Docker `interno` (`internal: true`), sem portas publicadas no host e sem acesso direto à internet.
  - Apenas o Caddy participa também da rede `borda` para receber tráfego HTTP/HTTPS (e consultar o ACME do Let's Encrypt quando o overlay HTTPS estiver ativo).
  - O PostgreSQL gera CA e certificado próprios em volumes separados (`postgres_tls` privado e `postgres_ca` somente leitura), recusa conexões `hostnossl` e usa TLS com verificação integral do certificado (`PG_CA_CERT_PATH=/run/postgres-ca/ca.crt`, `rejectUnauthorized: true`). O mínimo observado no servidor é TLS 1.2.
  - Cada domínio usa sua própria role restrita (`usuarios_app`, `salas_app`, `reservas_app`, `chaves_app`, `notificacoes_app`, com RLS habilitado, e `acesso_porta_app`/`acesso_porta_login` com permissões restritas por coluna exclusivamente no schema `acesso_porta`).
- **Comunicação interna segregada (sem `SERVICE_BEARER_TOKEN` nem sessões temporárias de funcionário)**:
  - `reservas` → `chaves`: `CHAVES_SERVICE_TOKEN` exclusivo para bloqueio de cancelamento (`/interno/reservas/:id/bloqueio-cancelamento`).
  - `acesso-porta` → `reservas`: `PORTA_RESERVAS_TOKEN` com tokens HMAC de curta duração (60 s), `aud: reservas` e escopos distintos `porta:agenda` (`/interno/porta/salas/:id/agenda`) e `porta:validar` (`/interno/porta/reservas/:id`).
  - `acesso-porta` → `salas`: `PORTA_SALAS_TOKEN` com `aud: salas` e escopo `porta:agenda` (`/interno/porta/salas/:id`).
  - Painel `/porta/` (`porta-sala`) → `acesso-porta`: agenda e validação exigem simultaneamente sessão real de funcionário e cookie de dispositivo cadastrado; a sala é obtida no banco. O antigo token compartilhado não autoriza essas operações.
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

O script `gerar-segredos.sh` gera 13 segredos aleatórios distintos com `openssl rand -hex 32` e permissão `0600`, sem exibi-los no terminal. **Nunca versione `.env` nem `.env.apresentacao`.**

## 2. Subir e validar localmente na VM (`127.0.0.1:8088`)

```sh
docker compose --env-file .env -f docker-compose.yml up -d --build
docker compose --env-file .env -f docker-compose.yml ps -a
```

Na primeira inicialização (volume `postgres_data` vazio), `postgres-tls.sh` cria a CA/certificado e `postgres-init.sh` aplica as migrações dos cinco domínios e de Acesso-porta e configura as roles restritas. **Nunca execute `docker compose down -v` nem `docker system prune` após inicializar o ambiente.**

### Implantação da atualização de Acesso-porta em ambiente existente

A migração `codigo/backend/acesso-porta/migrations/001_leitores.sql` é transacional e idempotente (recusa qualquer divergência estrutural ou de privilégios). Em uma VM já inicializada, execute a atualização nesta ordem, **sem executar `docker compose down -v` e sem recriar `postgres` ou os demais microsserviços**:

1. **Backup completo e validação de integridade do PostgreSQL** (fora do repositório, com permissão restrita `077` — inclui roles globais + dump binário customizado, validação integral sem truncamento e teste de restauração em PostgreSQL descartável):
   ```sh
   umask 077
   mkdir -p ~/backups-biblioteca
   TS=$(date +%Y%m%d-%H%M%S)
   ARQ=~/backups-biblioteca/pg-pre-leitores-${TS}.dump
   GLOBALS=~/backups-biblioteca/pg-pre-leitores-${TS}-globals.sql

   docker compose --env-file .env -f docker-compose.yml -f docker-compose.https.yml exec -T postgres sh -c \
     'exec pg_dumpall --globals-only -U "$POSTGRES_USER"' > "$GLOBALS"
   docker compose --env-file .env -f docker-compose.yml -f docker-compose.https.yml exec -T postgres sh -c \
     'exec pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"' > "$ARQ"

   test -s "$GLOBALS" && test -s "$ARQ"
   sha256sum "$GLOBALS" "$ARQ" > "${ARQ}.sha256"
   sha256sum -c "${ARQ}.sha256"

   # Validação integral do TOC e descompressão completa de todos os blocos do arquivo (sem truncar com head):
   docker compose --env-file .env -f docker-compose.yml -f docker-compose.https.yml exec -T postgres \
     pg_restore --list < "$ARQ" > /dev/null
   docker compose --env-file .env -f docker-compose.yml -f docker-compose.https.yml exec -T postgres \
     pg_restore -f /dev/null < "$ARQ"

   # Prova de restauração em PostgreSQL descartável (tmpfs, sem tocar em produção nem nos volumes existentes):
   PROJ=$(grep '^COMPOSE_PROJECT_NAME=' .env | cut -d= -f2); PROJ=${PROJ:-biblioteca_academica}
   PG_IMG="${PROJ}-postgres:latest"
   TEST_PG="pg-valida-backup-${TS}"
   PG_USER_ADM=$(grep '^POSTGRES_USER=' .env | cut -d= -f2)
   PG_DB_ADM=$(grep '^POSTGRES_DB=' .env | cut -d= -f2)
   TEST_PASS=$(openssl rand -hex 24)
   docker run -d --rm --name "$TEST_PG" --network none \
     --tmpfs /var/lib/postgresql/data --tmpfs /tls-private --tmpfs /run/postgres-ca \
     -e POSTGRES_USER="$PG_USER_ADM" -e POSTGRES_DB="$PG_DB_ADM" -e POSTGRES_PASSWORD="$TEST_PASS" \
     "$PG_IMG" >/dev/null
   for i in $(seq 1 30); do
     docker exec "$TEST_PG" pg_isready -h 127.0.0.1 -U "$PG_USER_ADM" -d "$PG_DB_ADM" >/dev/null 2>&1 && break
     sleep 1
   done
   # Aplica roles do backup (ignorando apenas a role superusuária já criada na inicialização do container descartável)
   grep -v -E "^(CREATE|ALTER) ROLE \"?${PG_USER_ADM}\"?([ ;]|$)" "$GLOBALS" | \
     docker exec -i "$TEST_PG" psql -X -v ON_ERROR_STOP=1 -U "$PG_USER_ADM" -d "$PG_DB_ADM" >/dev/null
   docker exec -i "$TEST_PG" pg_restore --exit-on-error -U "$PG_USER_ADM" -d "$PG_DB_ADM" < "$ARQ"
   docker exec "$TEST_PG" psql -X -v ON_ERROR_STOP=1 -U "$PG_USER_ADM" -d "$PG_DB_ADM" -c \
     "SELECT nspname, count(c.oid) AS tabelas FROM pg_namespace n LEFT JOIN pg_class c ON c.relnamespace=n.oid AND c.relkind='r' WHERE nspname IN ('usuarios','salas','reservas','chaves','notificacoes') GROUP BY nspname ORDER BY nspname;"
   docker stop "$TEST_PG" >/dev/null
   unset TEST_PASS
   ```
2. **Registrar revisão e imagens atuais para rollback rápido**:
   ```sh
   git rev-parse HEAD
   PROJ=$(grep '^COMPOSE_PROJECT_NAME=' .env | cut -d= -f2); PROJ=${PROJ:-biblioteca_academica}
   docker tag "${PROJ}-acesso-porta:latest" "${PROJ}-acesso-porta:rollback-pre-leitores"
   docker tag "${PROJ}-porta-sala:latest" "${PROJ}-porta-sala:rollback-pre-leitores"
   ```
3. **Configurar `ACESSO_PORTA_DB_PASSWORD` no `deploy/.env`** (sem exibir no terminal nem no histórico):
   ```sh
   grep -q '^ACESSO_PORTA_DB_PASSWORD=' .env || printf 'ACESSO_PORTA_DB_PASSWORD=%s\n' "$(openssl rand -hex 32)" >> .env
   chmod 600 .env
   ```
4. **Aplicar a migração `001_leitores.sql`** (requer `/migrations` montado somente-leitura no container `postgres`):
   ```sh
   docker compose --env-file .env -f docker-compose.yml -f docker-compose.https.yml exec -T postgres sh -c \
     'exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f /migrations/acesso-porta/migrations/001_leitores.sql'
   ```
5. **Configurar a senha da role `acesso_porta_login`** usando exatamente o valor salvo em `ACESSO_PORTA_DB_PASSWORD` no `.env`, via comando interativo `\password acesso_porta_login` (sem colocar a senha em argumentos, histórico ou logs):
   ```sh
   docker compose --env-file .env -f docker-compose.yml -f docker-compose.https.yml exec -it postgres sh -c \
     'exec psql -X -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
   # Dentro do psql:
   # \password acesso_porta_login
   # \q
   ```
6. **Validar a configuração do Compose e reconstruir apenas `acesso-porta` e `porta-sala`**:
   ```sh
   docker compose --env-file .env -f docker-compose.yml -f docker-compose.https.yml config -q
   docker compose --env-file .env -f docker-compose.yml -f docker-compose.https.yml up -d --build --no-deps acesso-porta porta-sala
   ```
   O uso de `--no-deps` evita recriar `postgres` (cuja seção `environment` ganhou `ACESSO_PORTA_DB_PASSWORD` apenas para inicializações novas) e mantém `usuarios`, `salas`, `reservas`, `chaves`, `notificacoes`, `rabbitmq` e `caddy` em execução contínua. O container one-shot `porta-sala` atualiza o volume `frontend_porta` servido pelo Caddy e encerra com código `0`.
7. **Conferir saúde e resposta HTTPS**:
   ```sh
   docker compose --env-file .env -f docker-compose.yml -f docker-compose.https.yml ps
   docker compose --env-file .env -f docker-compose.yml -f docker-compose.https.yml exec -T acesso-porta \
     node -e "fetch('http://127.0.0.1:3006/ready').then(async r=>{console.log(r.status,await r.text());process.exit(r.ok?0:1)})"
   curl -fsSI "https://${SITE_ADDRESS}/porta/" | head -n 10
   curl -fsS "https://${SITE_ADDRESS}/api/porta/porta/dispositivo"
   ```
8. **Provisionar e parear os três leitores** via SSH (seção *Administração dos leitores* abaixo) e executar a validação presencial da câmera física.

Para os testes isolados de TLS e privilégios antes de publicar, execute `node codigo/backend/acesso-porta/integration/postgres-descartavel.mjs` ou `node deploy/validar-leitores-isolado.mjs` em ambiente Docker local descartável.

Provisione as contas sintéticas e salas de apresentação (idempotente, sem exibir senhas):

```sh
node ./provisionar-apresentacao.mjs --env-file .env --compose-file docker-compose.yml --out .env.apresentacao
```

> **Nota sobre `validar-deploy.mjs`:** o validador ponta a ponta exige HTTPS (`https://...`) e um código de pareamento de uso único do Leitor 1 (`PORTA_VALIDACAO_CODIGO`), pois o cookie `__Host-porta_dispositivo` requer `Secure` e o token legado `PORTA_TERMINAL_TOKEN` não autoriza mais a porta. Execute `validar-deploy.mjs` após ativar o overlay HTTPS na seção 3 (ou use `node ./validar-leitores-isolado.mjs` para validação completa em pilha HTTPS isolada local).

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
6. Valide o certificado e o fluxo completo via HTTPS (provisione antes um código temporário para o leitor 1 e informe-o sem eco; após a execução, re-pareie o leitor físico 1):
   ```sh
   read -r -s -p 'Código de pareamento do leitor 1: ' PORTA_VALIDACAO_CODIGO; echo
   PORTA_VALIDACAO_CODIGO="$PORTA_VALIDACAO_CODIGO" node ./validar-deploy.mjs --base-url "https://${SITE_ADDRESS}" --env-file .env --presentation-file .env.apresentacao
   unset PORTA_VALIDACAO_CODIGO
   ```

## Operação na apresentação

Para provisionar um funcionário de forma administrativa, após disponibilizar a imagem de `usuarios` que inclui `provisionar-funcionario.js`, execute em um terminal interativo na VM:

```sh
docker compose --env-file .env -f docker-compose.yml -f docker-compose.https.yml exec usuarios node provisionar-funcionario.js
```

Informe nome, e-mail `@ufma.br`, SIAPE de sete dígitos, unidade, telefone opcional e senha no prompt sem eco. A operação cria exclusivamente uma conta de funcionário e falha em caso de duplicidade; não altera usuários existentes.

- **Frontend principal:** `https://<SITE_ADDRESS>/`
- **Painel da porta (leitor QR):** `https://<SITE_ADDRESS>/porta/`. Pareie cada navegador antes do login; não coloque códigos ou credenciais na URL. Alterar `?leitor=` não altera a sala associada.
- **Contas sintéticas:** consultadas localmente no arquivo restrito `deploy/.env.apresentacao` (nunca versionado).

### Administração dos leitores (provisionamento SSH)

Após migração e atualização autorizadas, um administrador com acesso SSH interativo (`bash`) e credencial PostgreSQL superusuária (distinta de `acesso_porta_login`) pode executar o provisionador no container `acesso-porta`. O certificado da CA já está montado em `/run/postgres-ca/ca.crt` (`PG_CA_CERT_PATH`) e a validação TLS (`rejectUnauthorized: true`) é obrigatória.

- **Formato da URI administrativa:** `postgresql://<POSTGRES_USER>:<POSTGRES_PASSWORD_URLENCODED>@postgres:5432/<POSTGRES_DB>` — **não** inclua parâmetros de query (`?sslmode=...` ou outros), pois `provisionar-leitor.js` recusa qualquer parâmetro na query string.
- **Proteção contra vazamento:** informe a URI sem eco (`read -r -s`), nunca a coloque em argumentos CLI nem em histórico/logs, e execute sempre com `exec -it` (o script recusa execução sem TTY interativo). Limpe a variável com `unset` imediatamente após o uso.

**1. Cadastrar/parear os três leitores** (execute um leitor por vez e pareie imediatamente no navegador físico em até **5 minutos**, pois cada código é de uso único):

```sh
read -r -s -p 'URI PostgreSQL administrativa: ' PORTA_ADMIN_DATABASE_URL; echo
export PORTA_ADMIN_DATABASE_URL

# Leitor 1 -> Sala 01 (20000000-0000-4000-8000-000000000001)
docker compose --env-file .env -f docker-compose.yml -f docker-compose.https.yml exec -it -e PORTA_ADMIN_DATABASE_URL acesso-porta node provisionar-leitor.js parear 1

# Após parear o leitor 1 no navegador físico (https://<SITE_ADDRESS>/porta/), repita para 2 e 3:
# Leitor 2 -> Sala 02 (20000000-0000-4000-8000-000000000002)
docker compose --env-file .env -f docker-compose.yml -f docker-compose.https.yml exec -it -e PORTA_ADMIN_DATABASE_URL acesso-porta node provisionar-leitor.js parear 2

# Leitor 3 -> Sala 03 (20000000-0000-4000-8000-000000000003)
docker compose --env-file .env -f docker-compose.yml -f docker-compose.https.yml exec -it -e PORTA_ADMIN_DATABASE_URL acesso-porta node provisionar-leitor.js parear 3

unset PORTA_ADMIN_DATABASE_URL
```

**2. Revogar um leitor** (em caso de perda, manutenção ou comprometimento):

```sh
read -r -s -p 'URI PostgreSQL administrativa: ' PORTA_ADMIN_DATABASE_URL; echo
export PORTA_ADMIN_DATABASE_URL
docker compose --env-file .env -f docker-compose.yml -f docker-compose.https.yml exec -it -e PORTA_ADMIN_DATABASE_URL acesso-porta node provisionar-leitor.js revogar 1
unset PORTA_ADMIN_DATABASE_URL
```

**3. Substituir um leitor** (revoga imediatamente a credencial anterior e qualquer código pendente, emitindo um novo código de uso único válido por 5 minutos para o dispositivo substituto):

```sh
read -r -s -p 'URI PostgreSQL administrativa: ' PORTA_ADMIN_DATABASE_URL; echo
export PORTA_ADMIN_DATABASE_URL
docker compose --env-file .env -f docker-compose.yml -f docker-compose.https.yml exec -it -e PORTA_ADMIN_DATABASE_URL acesso-porta node provisionar-leitor.js parear 1
unset PORTA_ADMIN_DATABASE_URL
```

Em todos os casos, trate o código exibido no terminal como segredo (não copie para logs ou chats). Logout encerra apenas a sessão do funcionário, mantendo o cookie `__Host-porta_dispositivo` no leitor. O cookie exige HTTPS, possui validade máxima de um ano e pode ser revogado antes a qualquer momento.

**Ponto de autorização e limites da revogação concorrente:** antes do acionamento da porta (`POST /porta/validar-qr`) e antes de responder a agenda (`GET /porta/dia`), `acesso-porta` revalida a credencial do dispositivo dentro de uma transação PostgreSQL com `SELECT ... FOR SHARE`, serializando-se com o lock exclusivo `FOR UPDATE` da revogação/substituição. Se a revogação iniciar ou concluir antes desse ponto, a operação é recusada (`403`) sem acionar a porta. Se uma abertura já tiver alcançado o ponto de autorização (adquirido `FOR SHARE`) antes da revogação, ela não é cancelada retroativamente — conclui normalmente enquanto a revogação aguarda para então invalidar o leitor e bloquear qualquer operação posterior. A sessão do funcionário é validada no microsserviço `usuarios` via HTTP (sem transação distribuída 2PC entre serviços).

O roteiro `validar-deploy.mjs` já exige HTTPS, dispositivo pareado (`PORTA_VALIDACAO_CODIGO`) e sessão de funcionário, comprovando que `PORTA_TERMINAL_TOKEN` isolado não autoriza agenda nem leitura e que a sala é determinada pelo backend. Para a matriz completa dos três leitores em ambiente Docker descartável e isolado, execute `node deploy/validar-leitores-isolado.mjs`.

### Rollback seguro de Acesso-porta e Porta-sala (sem reintroduzir credencial compartilhada nem perder dados)

> **Atenção de segurança sobre a versão anterior (`89978b5`):** a revisão anterior de `acesso-porta` ainda aceitava a credencial compartilhada `PORTA_TERMINAL_TOKEN` como alternativa à sessão de funcionário e não vinculava o dispositivo/sala no backend. **Nunca reverta para a imagem anterior mantendo um `PORTA_TERMINAL_TOKEN` previamente conhecido ou distribuído.**
> Além disso, **nunca execute `docker compose down -v`, não recrie `postgres` e não remova o schema `acesso_porta`** (ele é isolado dos demais domínios e pode permanecer intacto sem afetar `usuarios`, `salas`, `reservas`, `chaves` ou `notificacoes`).

#### Opção 1 (Recomendada — Contenção segura *fail-closed*, zero regressão de segurança)

Se houver defeito em `acesso-porta` ou `porta-sala`, **isole somente o serviço de porta** e opere presencialmente pelo Serviço de Chaves até publicar a correção (*roll-forward*):

```sh
# 1. (Opcional, em caso de suspeita de comprometimento) Revogue os leitores via provisionar-leitor.js revogar 1|2|3
# 2. Interrompa exclusivamente acesso-porta, mantendo todos os demais microsserviços 100% disponíveis:
docker compose --env-file .env -f docker-compose.yml -f docker-compose.https.yml stop acesso-porta
docker compose --env-file .env -f docker-compose.yml -f docker-compose.https.yml ps
```

- **Impacto:** apenas `/api/porta/*` fica indisponível (HTTP `502` no Caddy). O frontend principal (`/`), login, salas, reservas, notificações, RabbitMQ, PostgreSQL e o Serviço de Chaves físico seguem operando normalmente, sem reintroduzir autorização por token compartilhado nem seleção de sala pelo cliente.

#### Opção 2 (Excepcional — Retorno temporário às imagens anteriores com neutralização obrigatória de `PORTA_TERMINAL_TOKEN`)

Use **somente** mediante autorização explícita do risco residual de a versão `89978b5` não impor vínculo de dispositivo/sala no backend para funcionários autenticados. **Antes de iniciar a imagem anterior, rotacione `PORTA_TERMINAL_TOKEN` para um novo valor aleatório efêmero nunca revelado nem distribuído**, impedindo qualquer uso da credencial compartilhada antiga:

```sh
# 1. Rotacionar PORTA_TERMINAL_TOKEN em deploy/.env para um segredo efêmero não divulgado (via ambiente, sem argv nem eco):
NOVO_TOKEN_BLOQUEADO=$(openssl rand -hex 32) python3 -c '
import pathlib, re, os
p = pathlib.Path(".env")
txt = p.read_text()
assert re.search(r"^PORTA_TERMINAL_TOKEN=", txt, re.M), "PORTA_TERMINAL_TOKEN ausente"
p.write_text(re.sub(r"^PORTA_TERMINAL_TOKEN=.*$", "PORTA_TERMINAL_TOKEN=" + os.environ["NOVO_TOKEN_BLOQUEADO"], txt, flags=re.M))
'
chmod 600 .env

# 2. Restaurar somente acesso-porta e porta-sala (sem recriar postgres nem os demais serviços):
PROJ=$(grep '^COMPOSE_PROJECT_NAME=' .env | cut -d= -f2); PROJ=${PROJ:-biblioteca_academica}
docker tag "${PROJ}-acesso-porta:rollback-pre-leitores" "${PROJ}-acesso-porta:latest"
docker tag "${PROJ}-porta-sala:rollback-pre-leitores" "${PROJ}-porta-sala:latest"
git checkout <commit_anterior> -- deploy/docker-compose.yml
docker compose --env-file .env -f docker-compose.yml -f docker-compose.https.yml up -d --no-build --no-deps acesso-porta porta-sala
```
*(Alternativa sem imagens pré-tagueadas: `git checkout <commit_anterior>` após o passo 1 e `up -d --build --no-deps acesso-porta porta-sala`.)*

- **Verificação pós-rollback (Opção 2):**
  ```sh
  docker compose --env-file .env -f docker-compose.yml -f docker-compose.https.yml ps
  curl -fsSI "https://${SITE_ADDRESS}/porta/" | head -n 10
  # Confirmar que o antigo PORTA_TERMINAL_TOKEN (se conhecido antes) retorna 401 e não autoriza acesso.
  ```
- **Preservação de dados e serviços:** bancos, volumes (`postgres_data`, `rabbitmq_data`, `caddy_data`), o schema `acesso_porta` e os demais microsserviços (`usuarios`, `salas`, `reservas`, `chaves`, `notificacoes`, `rabbitmq`, `caddy`) permanecem íntegros e em operação contínua. `ACESSO_PORTA_DB_PASSWORD` permanece inofensiva no `.env`. Como o frontend `porta-sala` em `89978b5` já utiliza exclusivamente login de funcionário (e não envia `PORTA_TERMINAL_TOKEN`), o segredo rotacionado e não divulgado bloqueia integralmente o caminho legado de token compartilhado.

## InterSCity

Não instale a pilha InterSCity incluída em `codigo/backend/interscity/deploy`: ela cria infraestrutura adicional desnecessária para reservas, QR Code, chaves ou notificações.
