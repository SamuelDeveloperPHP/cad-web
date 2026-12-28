#!/bin/sh
# Cria um certificado autoassinado para PUBLIC_HOST, se ainda não houver um. Para usar o certificado da empresa,
# coloque cert.pem (com a cadeia) e key.pem em deploy/homolog/certs/ antes de subir.
set -eu
HOST="${PUBLIC_HOST:?PUBLIC_HOST nao definido}"

if [ -f /certs/cert.pem ] && [ -f /certs/key.pem ]; then
  echo "certificado ja existe; mantido"
  exit 0
fi

# Um endereço IP e um nome entram em campos diferentes do certificado.
case "$HOST" in
  *[!0-9.]*) SAN="DNS:$HOST" ;;
  *) SAN="IP:$HOST" ;;
esac

# Só de servidor, nunca de autoridade: quem o marcar como confiável confia neste endereço, e em mais nada.
umask 077
openssl req -x509 -newkey rsa:2048 -nodes -days 825 -keyout /certs/key.pem -out /certs/cert.pem \
  -subj "/CN=$HOST" -addext "subjectAltName=$SAN,DNS:localhost,IP:127.0.0.1" \
  -addext "basicConstraints=critical,CA:FALSE" -addext "extendedKeyUsage=serverAuth"
chmod 644 /certs/cert.pem
echo "certificado autoassinado criado para $HOST"
