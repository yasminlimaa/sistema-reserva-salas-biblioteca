#!/bin/sh
set -e
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v kong_password="$ISC_KONG_PASSWORD" \
  -v catalog_password="$ISC_CATALOG_PASSWORD" \
  -v adaptor_password="$ISC_ADAPTOR_PASSWORD" <<'SQL'
CREATE USER kong WITH ENCRYPTED PASSWORD :'kong_password';
CREATE DATABASE kong OWNER kong;
CREATE USER resource_cataloguer WITH CREATEDB ENCRYPTED PASSWORD :'catalog_password';
CREATE USER resource_adaptor WITH CREATEDB ENCRYPTED PASSWORD :'adaptor_password';
SQL
