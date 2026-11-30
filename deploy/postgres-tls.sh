#!/bin/sh
set -eu
umask 077

p=/tls-private
q=/run/postgres-ca

mkdir -p "$p" "$q"

if [ ! -e "$p/server.key" ] && [ ! -e "$q/ca.crt" ]; then
    openssl req -x509 -newkey rsa:2048 -nodes \
        -keyout "$p/ca.key" \
        -out "$q/ca.crt" \
        -days 365 \
        -subj "/CN=Biblioteca Deploy CA" \
        -addext "basicConstraints=critical,CA:TRUE" \
        -addext "keyUsage=critical,keyCertSign,cRLSign"

    openssl req -new -newkey rsa:2048 -nodes \
        -keyout "$p/server.key" \
        -out "$p/server.csr" \
        -subj "/CN=postgres"

    printf '%s\n' \
        'subjectAltName=DNS:postgres,IP:127.0.0.1' \
        'basicConstraints=CA:FALSE' \
        'extendedKeyUsage=serverAuth' \
        > "$p/server.ext"

    openssl x509 -req \
        -in "$p/server.csr" \
        -CA "$q/ca.crt" \
        -CAkey "$p/ca.key" \
        -CAcreateserial \
        -CAserial "$p/ca.srl" \
        -out "$p/server.crt" \
        -days 365 \
        -extfile "$p/server.ext"
fi

openssl verify -purpose sslserver \
    -verify_hostname postgres \
    -CAfile "$q/ca.crt" "$p/server.crt"

chown postgres:postgres "$p" "$p/server.key" "$p/server.crt"
chmod 700 "$p"
chmod 600 "$p/server.key"
chmod 644 "$p/server.crt" "$q/ca.crt"
chmod 755 "$q"

cat > "$p/pg_hba.conf" <<'HBA'
local all all trust
hostnossl all all all reject
hostssl all all all scram-sha-256
HBA

chown postgres:postgres "$p/pg_hba.conf"
chmod 600 "$p/pg_hba.conf"

exec docker-entrypoint.sh "$@" \
    -c ssl=on \
    -c ssl_cert_file="$p/server.crt" \
    -c ssl_key_file="$p/server.key" \
    -c hba_file="$p/pg_hba.conf"
