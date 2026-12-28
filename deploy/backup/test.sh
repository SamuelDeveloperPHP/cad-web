#!/bin/sh
# Prova o backup de ponta a ponta no Docker: cria um dado, copia, apaga, restaura e confere que voltou.
# Usa um projeto próprio do compose (não toca nos dados de quem já usa a máquina) e limpa tudo no fim.
set -eu
cd "$(dirname "$0")/../.."
# No Git Bash do Windows, impede que /scripts e /backups virem caminhos do Windows.
export MSYS_NO_PATHCONV=1

PROJECT=cadweb-backup-test
export BACKUP_DIR=./deploy/backup/.test-backups
compose() { docker compose -p "$PROJECT" -f docker-compose.yml -f deploy/backup/compose.test.yml "$@"; }
sql() { compose exec -T db psql -U cad -d cad_web -tA -c "$1"; }
cleanup() {
  compose down -v --remove-orphans >/dev/null 2>&1 || true
  rm -f ./deploy/backup/.test-backups/cad_web-*
}
trap cleanup EXIT
fail() { echo "FALHOU: $*"; compose logs --tail 40 api backup; exit 1; }

cleanup
# Criada aqui para pertencer a quem roda o teste (senão o Docker a cria como root).
mkdir -p "$BACKUP_DIR"
compose up -d --build db api

# Espera a API responder (ela aplica as migrations antes).
tries=0
until compose exec -T api node -e "fetch('http://127.0.0.1:3333/health/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" 2>/dev/null; do
  tries=$((tries + 1))
  [ "$tries" -lt 60 ] || fail "a API nao subiu"
  sleep 2
done

sql "INSERT INTO tenants (name) VALUES ('Empresa do teste de backup')" >/dev/null
compose run --rm --entrypoint sh backup /scripts/backup.sh once || fail "a copia nao foi feita"
[ "$(sql "SELECT status || ' ' || verified FROM backup_runs")" = "success true" ] || fail "o registro da copia esta errado"
file=$(ls "$BACKUP_DIR"/*.dump | head -n 1)

# Uma cópia que falha (pasta só de leitura) precisa sair com erro e ficar registrada.
if compose run --rm -e BACKUP_DIR_IN_CONTAINER=/scripts --entrypoint sh backup /scripts/backup.sh once; then
  fail "a copia impossivel nao deu erro"
fi
[ "$(sql "SELECT count(*) FROM backup_runs WHERE status = 'failed' AND message IS NOT NULL")" = 1 ] || fail "a falha nao foi registrada"

sql "DELETE FROM tenants" >/dev/null
compose stop api
if compose run --rm --entrypoint sh backup /scripts/restore.sh "/backups/$(basename "$file")"; then
  fail "restaurou sem confirmacao"
fi
compose run --rm -e CONFIRMA=sim --entrypoint sh backup /scripts/restore.sh "/backups/$(basename "$file")" || fail "nao restaurou"
[ "$(sql "SELECT name FROM tenants")" = "Empresa do teste de backup" ] || fail "o dado nao voltou"
[ "$(sql "SELECT count(*) FROM pg_database WHERE datname LIKE 'cad_web_antes_%'")" = 1 ] || fail "o banco anterior sumiu"

# O serviço contínuo também precisa subir e ficar saudável.
compose up -d backup
tries=0
until [ "$(docker inspect -f '{{.State.Health.Status}}' "$(compose ps -q backup)")" = healthy ]; do
  tries=$((tries + 1))
  [ "$tries" -lt 45 ] || fail "o servico de backup nao ficou saudavel"
  sleep 2
done

echo "OK: copia verificada, restauracao e servico de backup conferidos"
