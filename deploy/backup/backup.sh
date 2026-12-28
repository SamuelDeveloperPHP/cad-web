#!/bin/sh
# Backup do PostgreSQL (cópia de quem hospeda; a plataforma não promete backup ao usuário).
# Uso: backup.sh          roda para sempre, uma cópia a cada BACKUP_INTERVAL_HOURS
#      backup.sh once     faz uma cópia agora e sai
# Conexão pelas variáveis padrão do PostgreSQL (PGHOST, PGUSER, PGPASSWORD, PGDATABASE).
set -u
umask 077

DIR="${BACKUP_DIR_IN_CONTAINER:-/backups}"
INTERVAL_HOURS="${BACKUP_INTERVAL_HOURS:-24}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
VERIFY="${BACKUP_VERIFY:-1}"
DB="${PGDATABASE:?PGDATABASE nao definido}"
VERIFY_DB="${DB}_verificacao"
ERRORS=/tmp/backup-erro.log

say() { echo "[backup] $(date -u +%Y-%m-%dT%H:%M:%SZ) $*"; }

# Anota o resultado na tabela lida pela API (/ops/backups, métricas e avisos). Falhar aqui não derruba a cópia.
record() {
  psql -q -v ON_ERROR_STOP=1 -v status="$1" -v file="$2" -v size="$3" -v seconds="$4" -v verified="$5" -v message="$6" <<'SQL' || say "nao foi possivel registrar o resultado no banco"
INSERT INTO backup_runs (status, file, size_bytes, duration_seconds, verified, message)
VALUES (:'status', NULLIF(:'file', ''), NULLIF(:'size', '')::bigint, :'seconds'::int, :'verified'::boolean, NULLIF(:'message', ''));
SQL
}

count_tables() {
  psql -tA -d "$1" -c "SELECT count(*) FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema')"
}

# Restaura a cópia num banco temporário: é a única prova de que ela serve.
verify() {
  dropdb --if-exists --force "$VERIFY_DB" 2>>"$ERRORS" || return 1
  createdb "$VERIFY_DB" 2>>"$ERRORS" || return 1
  result=0
  pg_restore --exit-on-error --no-owner -d "$VERIFY_DB" "$1" 2>>"$ERRORS" || result=1
  if [ "$result" = 0 ] && [ "$(count_tables "$VERIFY_DB")" != "$(count_tables "$DB")" ]; then
    echo "a copia restaurada tem menos tabelas que o banco" >>"$ERRORS"
    result=1
  fi
  dropdb --if-exists --force "$VERIFY_DB" 2>>"$ERRORS" || say "banco de verificacao ficou para tras: $VERIFY_DB"
  return "$result"
}

# Apaga as cópias vencidas, mas nunca a mais nova (ela pode ser a única boa).
prune() {
  ls "$DIR/$DB"-*.dump 2>/dev/null | sort | sed '$d' | while read -r old; do
    if [ -n "$(find "$old" -mmin +$((RETENTION_DAYS * 1440)))" ]; then
      rm -f "${old:?}" "${old:?}.sha256" && say "copia vencida apagada: $(basename "$old")"
    fi
  done
}

run_once() {
  started=$(date +%s)
  name="$DB-$(date -u +%Y%m%d-%H%M%S).dump"
  part="$DIR/$name.part"
  : >"$ERRORS"
  verified=false

  if pg_dump -Fc -f "$part" 2>>"$ERRORS" && pg_restore --list "$part" >/dev/null 2>>"$ERRORS"; then
    ok=1
    if [ "$VERIFY" = 1 ]; then
      if verify "$part"; then verified=true; else ok=0; fi
    fi
  else
    ok=0
  fi

  seconds=$(($(date +%s) - started))
  if [ "$ok" = 1 ]; then
    mv "$part" "$DIR/$name"
    (cd "$DIR" && sha256sum "$name" >"$name.sha256")
    size=$(wc -c <"$DIR/$name" | tr -d ' ')
    record success "$name" "$size" "$seconds" "$verified" ""
    say "copia pronta: $name ($size bytes, verificada: $verified)"
    prune
    return 0
  fi

  rm -f "${part:?}"
  message=$(tail -n 3 "$ERRORS" | tr '\n' ' ' | cut -c1-500)
  record failed "" "" "$seconds" false "$message"
  say "FALHOU: $message"
  return 1
}

# A tabela de registro nasce com as migrations da API; espera por ela na primeira subida.
wait_for_schema() {
  tries=0
  until [ "$(psql -tA -c "SELECT to_regclass('public.backup_runs') IS NOT NULL" 2>/dev/null)" = t ]; do
    tries=$((tries + 1))
    if [ "$tries" -ge 60 ]; then
      say "banco sem as migrations da API; seguindo assim mesmo"
      return 0
    fi
    sleep 5
  done
}

mkdir -p "$DIR"
wait_for_schema

if [ "${1:-}" = once ]; then
  run_once
  exit $?
fi

# Encerra na hora quando o contêiner para (sem isto o sleep seguraria o desligamento).
trap 'exit 0' TERM INT
while true; do
  # Há cópia recente? Então só espera; assim reiniciar o serviço não gera cópias em sequência.
  if [ -z "$(find "$DIR" -name "$DB-*.dump" -mmin -$((INTERVAL_HOURS * 60)) 2>/dev/null)" ]; then
    # Restos de uma cópia interrompida.
    rm -f "${DIR:?}"/*.part
    # Depois de uma falha espera uma hora, para não encher o registro.
    run_once || { sleep 3600 & wait $!; }
  fi
  sleep 600 &
  wait $!
done
