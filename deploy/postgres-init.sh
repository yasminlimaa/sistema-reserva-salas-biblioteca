#!/bin/sh
set -eu

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
SQL

# Executado somente na criação de um volume PostgreSQL vazio.
# O diretório de migrações é montado somente-leitura pelo Compose.
for service in usuarios salas reservas chaves notificacoes acesso-porta; do
  for migration in /migrations/$service/migrations/*.sql; do
    psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -f "$migration"
  done
done

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<SQL
ALTER ROLE usuarios_app LOGIN PASSWORD '${USUARIOS_DB_PASSWORD}';
ALTER ROLE salas_app LOGIN PASSWORD '${SALAS_DB_PASSWORD}';
ALTER ROLE reservas_app LOGIN PASSWORD '${RESERVAS_DB_PASSWORD}';
ALTER ROLE chaves_app LOGIN PASSWORD '${CHAVES_DB_PASSWORD}';
ALTER ROLE notificacoes_app LOGIN PASSWORD '${NOTIFICACOES_DB_PASSWORD}';
ALTER ROLE acesso_porta_login LOGIN PASSWORD '${ACESSO_PORTA_DB_PASSWORD}';
SQL
