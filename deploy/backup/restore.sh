#!/bin/sh
# Restaura uma cópia. Nada é apagado: a cópia entra num banco novo e, só se der certo, os nomes são trocados;
# o banco anterior continua como <banco>_antes_<data>. A API precisa estar parada:
#   docker compose stop api
#   docker compose run --rm -e CONFIRMA=sim --entrypoint sh backup /scripts/restore.sh /backups/<arquivo>.dump
#   docker compose start api
set -eu

FILE="${1:?informe o arquivo .dump}"
DB="${PGDATABASE:?PGDATABASE nao definido}"
STAMP=$(date -u +%Y%m%d%H%M%S)
NEW_DB="${DB}_restauracao_$STAMP"
OLD_DB="${DB}_antes_$STAMP"

[ -f "$FILE" ] || { echo "arquivo nao encontrado: $FILE"; exit 1; }
if [ -f "$FILE.sha256" ]; then
  (cd "$(dirname "$FILE")" && sha256sum -c "$(basename "$FILE").sha256") || { echo "o arquivo foi alterado ou esta corrompido"; exit 1; }
fi
if [ "${CONFIRMA:-}" != sim ]; then
  echo "Isto troca o banco '$DB' pelo conteudo de $FILE. Repita com CONFIRMA=sim."
  exit 1
fi

createdb "$NEW_DB"
if ! pg_restore --exit-on-error --no-owner -d "$NEW_DB" "$FILE"; then
  dropdb --if-exists --force "$NEW_DB"
  echo "a restauracao falhou; o banco atual nao foi tocado"
  exit 1
fi

# Derruba conexões que sobraram e troca os nomes numa transação só.
psql -q -d postgres -v ON_ERROR_STOP=1 -v db="$DB" -v old="$OLD_DB" -v new="$NEW_DB" <<'SQL'
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN (:'db', :'new') AND pid <> pg_backend_pid() \g /dev/null
BEGIN;
ALTER DATABASE :"db" RENAME TO :"old";
ALTER DATABASE :"new" RENAME TO :"db";
COMMIT;
SQL

echo "restaurado. O banco anterior ficou como '$OLD_DB'; apague-o quando conferir:"
echo "  docker compose exec db dropdb -U $PGUSER $OLD_DB"
