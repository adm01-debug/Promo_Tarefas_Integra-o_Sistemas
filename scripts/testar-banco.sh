#!/usr/bin/env bash
# Testa a migration-modelo e as edges num Postgres DESCARTÁVEL (contêiner supabase/postgres).
# Sobe o contêiner numa porta livre, aplica sql/promo_tarefas_modelo.sql (2×: tem de ser reaplicável),
# roda os testes Deno de edge/testes e derruba o contêiner no fim, passe ou falhe.
set -euo pipefail
cd "$(dirname "$0")/.."
IMAGEM="${PROMO_TAREFAS_PG_IMAGEM:-public.ecr.aws/supabase/postgres:17.11.0.018}"
NOME="promo-tarefas-teste-$$"
PORTA="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')"
trap 'docker rm -f "$NOME" >/dev/null 2>&1 || true' EXIT
docker run -d --rm --name "$NOME" -e POSTGRES_PASSWORD=postgres -p "127.0.0.1:${PORTA}:5432" "$IMAGEM" >/dev/null
export PGPASSWORD=postgres
for _ in $(seq 1 60); do
  psql -h 127.0.0.1 -p "$PORTA" -U postgres -d postgres -Atqc "select 1 from pg_roles where rolname='service_role'" 2>/dev/null | grep -q 1 && break
  sleep 1
done
for vez in 1 2; do
  psql -h 127.0.0.1 -p "$PORTA" -U postgres -d postgres -v ON_ERROR_STOP=1 -q -o /dev/null \
    -c "set client_min_messages = warning" -f sql/promo_tarefas_modelo.sql
  echo "migration-modelo aplicada (${vez}ª vez)"
done
PROMO_TAREFAS_TESTE_DB="postgres://postgres:postgres@127.0.0.1:${PORTA}/postgres" \
  deno test --node-modules-dir=none --allow-net --allow-env --allow-read edge/testes/
