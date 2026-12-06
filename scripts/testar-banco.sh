#!/usr/bin/env bash
# Testa as migrations-modelo e as edges em Postgres DESCARTÁVEL (contêineres supabase/postgres).
# Sobe DOIS bancos (origem e destino = dois projetos), aplica sql/*.sql em cada um (2×: tem de
# ser reaplicável), roda os testes Deno de edge/testes e derruba os contêineres no fim, passe ou falhe.
set -euo pipefail
cd "$(dirname "$0")/.."
IMAGEM="${PROMO_TAREFAS_PG_IMAGEM:-public.ecr.aws/supabase/postgres:17.11.0.018}"
porta_livre() { python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])'; }
ORIGEM="promo-tarefas-teste-origem-$$"
DESTINO="promo-tarefas-teste-destino-$$"
P_ORIGEM="$(porta_livre)"
P_DESTINO="$(porta_livre)"
trap 'docker rm -f "$ORIGEM" "$DESTINO" >/dev/null 2>&1 || true' EXIT
docker run -d --rm --name "$ORIGEM" -e POSTGRES_PASSWORD=postgres -p "127.0.0.1:${P_ORIGEM}:5432" "$IMAGEM" >/dev/null
docker run -d --rm --name "$DESTINO" -e POSTGRES_PASSWORD=postgres -p "127.0.0.1:${P_DESTINO}:5432" "$IMAGEM" >/dev/null
export PGPASSWORD=postgres
for porta in "$P_ORIGEM" "$P_DESTINO"; do
  for _ in $(seq 1 90); do
    psql -h 127.0.0.1 -p "$porta" -U postgres -d postgres -Atqc "select 1 from pg_roles where rolname='service_role'" 2>/dev/null | grep -q 1 && break
    sleep 1
  done
  for vez in 1 2; do
    for arquivo in sql/promo_tarefas_modelo.sql sql/promo_eventos_modelo.sql; do
      psql -h 127.0.0.1 -p "$porta" -U postgres -d postgres -v ON_ERROR_STOP=1 -q -o /dev/null \
        -c "set client_min_messages = warning" -f "$arquivo"
    done
    echo "migrations-modelo aplicadas no banco da porta ${porta} (${vez}ª vez)"
  done
done
PROMO_TAREFAS_TESTE_DB="postgres://postgres:postgres@127.0.0.1:${P_DESTINO}/postgres" \
PROMO_EVENTOS_TESTE_DB_ORIGEM="postgres://postgres:postgres@127.0.0.1:${P_ORIGEM}/postgres" \
  deno test --node-modules-dir=none --allow-net --allow-env --allow-read edge/testes/
