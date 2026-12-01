#!/bin/sh
set -eu
umask 077
destino=${1:-.env}
[ ! -e "$destino" ] || { echo "Recusado: $destino já existe." >&2; exit 1; }
segredo() { openssl rand -hex 32; }
cat > "$destino" <<EOF
COMPOSE_PROJECT_NAME=biblioteca_academica
HOST_BIND=127.0.0.1
HOST_PORT=8088
SITE_ADDRESS=:8080
ACME_EMAIL=
POSTGRES_DB=postgres
POSTGRES_USER=biblioteca_admin
POSTGRES_PASSWORD=$(segredo)
RABBITMQ_DEFAULT_USER=biblioteca_broker
RABBITMQ_DEFAULT_PASS=$(segredo)
CHAVES_SERVICE_TOKEN=$(segredo)
PORTA_RESERVAS_TOKEN=$(segredo)
PORTA_SALAS_TOKEN=$(segredo)
PORTA_TERMINAL_TOKEN=$(segredo)
QR_SIGNING_SECRET=$(segredo)
USUARIOS_DB_PASSWORD=$(segredo)
SALAS_DB_PASSWORD=$(segredo)
RESERVAS_DB_PASSWORD=$(segredo)
CHAVES_DB_PASSWORD=$(segredo)
NOTIFICACOES_DB_PASSWORD=$(segredo)
ACESSO_PORTA_DB_PASSWORD=$(segredo)
EOF
chmod 600 "$destino"
echo "Arquivo de segredos criado com permissão 0600; nenhum segredo foi exibido."
