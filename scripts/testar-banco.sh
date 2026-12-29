#!/usr/bin/env bash
# Testa as migrations-modelo e as edges em Postgres DESCARTÁVEL. Aplica sql/*.sql
# 2× (tem de ser reaplicável) em DOIS bancos (origem e destino = dois projetos),
# roda os testes Deno de edge/testes e derruba tudo no fim, passe ou falhe.
#
# Dois motores, porque sem Docker a suíte de banco simplesmente nunca rodava:
#   docker — contêineres supabase/postgres (o de sempre);
#   local  — initdb + pg_ctl num diretório temporário, com scripts/db/auth-stub.sql
#            fazendo o papel do que a imagem traz pronto (schema auth, papéis).
# PROMO_TAREFAS_MOTOR=auto|docker|local (padrão auto: usa Docker se ele responder).
set -euo pipefail
cd "$(dirname "$0")/.."
# Depuracao: PROMO_TAREFAS_MANTER=1 deixa o Postgres temporario no ar e imprime a
# porta, para conferir constraint, view e funcao com psql quando um teste falha.
MANTER="${PROMO_TAREFAS_MANTER:-0}"
MOTOR="${PROMO_TAREFAS_MOTOR:-auto}"
porta_livre() { python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])'; }

aplicar_modelos() {   # $1 = psql base (array em string), $2 = nome do banco
  local base="$1" banco="$2" vez arquivo
  for vez in 1 2; do
    # promo_acessos_modelo.sql vem PRIMEIRO: é o dono de acesso_usuario/acesso_papeis
    # e o modelo de tarefas aborta sem ele (ERRO acesso_usuario_ausente).
    for arquivo in sql/promo_acessos_modelo.sql sql/promo_eventos_modelo.sql sql/promo_tarefas_modelo.sql sql/promo_tarefas_regras_semente.sql sql/modelo_chaves_mestras.sql; do
      $base -d "$banco" -v ON_ERROR_STOP=1 -q -o /dev/null \
        -c "set client_min_messages = warning" -f "$arquivo"
    done
    echo "migrations-modelo aplicadas em ${banco} (${vez}ª vez)"
  done
}

rodar_testes() {      # $1 = url do banco de origem, $2 = url do banco de destino
  # Outro comando sobre os mesmos dois bancos descartáveis (ex.: npm run test:cruzada).
  if [ -n "${PROMO_TAREFAS_COMANDO:-}" ]; then
    CRUZADA_PROD="$1" CRUZADA_CONS="$2" bash -c "$PROMO_TAREFAS_COMANDO"
    return
  fi
  PROMO_EVENTOS_TESTE_DB_ORIGEM="$1" PROMO_TAREFAS_TESTE_DB="$2" \
    deno test --node-modules-dir=none --allow-net --allow-env --allow-read edge/testes/
  # edge/testes/bancada-malha.ts não termina em .test.ts, então `deno test` não a
  # coleta e ela não rodava em lugar nenhum. É a única prova da malha inteira:
  # outbox -> despachante assinado -> POST -> recebedor -> inbox dos dois lados.
  BANCADA_PROD="$1" BANCADA_CONS="$2" BANCADA_PORTA="$(porta_livre)" \
    deno run --node-modules-dir=none --allow-net=127.0.0.1 --allow-run=psql --allow-env \
      edge/testes/bancada-malha.ts
  # A corrente: o mesmo gatilho virando tarefa COM PRAZO no sistema destino e
  # aparecendo para o responsável no tarefas-api. Escolhe a porta sozinha.
  BANCADA_PROD="$1" BANCADA_CONS="$2" \
    deno run --node-modules-dir=none --allow-net=127.0.0.1 --allow-run=psql --allow-env \
      edge/testes/bancada-corrente.ts
}

# ---------------------------------------------------------------------------
# docker: dois contêineres, um banco `postgres` em cada
# ---------------------------------------------------------------------------
motor_docker() {
  local IMAGEM="${PROMO_TAREFAS_PG_IMAGEM:-public.ecr.aws/supabase/postgres:17.11.0.018}"
  local ORIGEM="promo-tarefas-teste-origem-$$" DESTINO="promo-tarefas-teste-destino-$$"
  local P_ORIGEM P_DESTINO porta
  P_ORIGEM="$(porta_livre)"; P_DESTINO="$(porta_livre)"
  trap 'docker rm -f "'"$ORIGEM"'" "'"$DESTINO"'" >/dev/null 2>&1 || true' EXIT
  docker run -d --rm --name "$ORIGEM"  -e POSTGRES_PASSWORD=postgres -p "127.0.0.1:${P_ORIGEM}:5432"  "$IMAGEM" >/dev/null
  docker run -d --rm --name "$DESTINO" -e POSTGRES_PASSWORD=postgres -p "127.0.0.1:${P_DESTINO}:5432" "$IMAGEM" >/dev/null
  export PGPASSWORD=postgres
  for porta in "$P_ORIGEM" "$P_DESTINO"; do
    for _ in $(seq 1 90); do
      psql -h 127.0.0.1 -p "$porta" -U postgres -d postgres -Atqc "select 1 from pg_roles where rolname='service_role'" 2>/dev/null | grep -q 1 && break
      sleep 1
    done
    # A imagem supabase/postgres traz o schema `storage` VAZIO e de dono
    # supabase_admin, então `postgres` não consegue criar ali: o stub roda como
    # supabase_admin e devolve o dono das tabelas para postgres (o papel dos
    # testes). Sem isso os testes de anexo (A-06) morriam em
    # `storage.objects does not exist` no motor docker e passavam no local.
    # O stub é idempotente.
    psql -h 127.0.0.1 -p "$porta" -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -o /dev/null \
      -f scripts/db/storage-stub.sql
    # auth.users da imagem é a de antes de o serviço de login migrar: faltam colunas que todo projeto tem.
    psql -h 127.0.0.1 -p "$porta" -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -o /dev/null \
      -c "alter table auth.users add column if not exists email_confirmed_at timestamptz default now(), add column if not exists deleted_at timestamptz, add column if not exists banned_until timestamptz" \
      -c "grant select on auth.users to service_role"
    # pg_cron só no destino (E093): o destino prova o agendamento de verdade e a
    # origem, sem a extensão, prova o caminho "nada agendado" (agenda.test.ts).
    # launch_active_jobs = off: os jobs ficam agendados e ativos, mas o pg_cron
    # não os dispara no meio dos testes (o robô rodaria a fila que eles conferem).
    if [ "$porta" = "$P_DESTINO" ]; then
      psql -h 127.0.0.1 -p "$porta" -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -o /dev/null \
        -c "create extension if not exists pg_cron" \
        -c "alter system set cron.launch_active_jobs = off" -c "select pg_reload_conf()"
    fi
    aplicar_modelos "psql -h 127.0.0.1 -p $porta -U postgres" postgres
  done
  rodar_testes "postgres://postgres:postgres@127.0.0.1:${P_ORIGEM}/postgres" \
               "postgres://postgres:postgres@127.0.0.1:${P_DESTINO}/postgres"
}

# ---------------------------------------------------------------------------
# local: um cluster temporário com DOIS bancos (equivale a dois projetos)
# ---------------------------------------------------------------------------
motor_local() {
  local BIN DADOS PORTA COMO=()
  BIN="$(pg_config --bindir 2>/dev/null || true)"
  [ -x "${BIN}/initdb" ] || BIN="$(dirname "$(ls -1 /usr/lib/postgresql/*/bin/initdb 2>/dev/null | tail -1)")"
  [ -x "${BIN}/initdb" ] || { echo "sem initdb: instale o postgresql ou rode com Docker" >&2; exit 1; }
  DADOS="$(mktemp -d /var/tmp/promo-tarefas-pg-XXXXXX)"
  PORTA="$(porta_livre)"
  # initdb recusa rodar como root: nesse caso tudo corre como o usuário postgres.
  if [ "$(id -u)" = 0 ]; then
    COMO=(runuser -u postgres --)
    chown postgres:postgres "$DADOS"
  fi
  trap '"'"${BIN}"'/pg_ctl" -D "'"$DADOS"'" -m immediate stop >/dev/null 2>&1 || true; rm -rf "'"$DADOS"'"' EXIT
  "${COMO[@]}" "${BIN}/initdb" -D "$DADOS" -U postgres -A trust >/dev/null
  "${COMO[@]}" "${BIN}/pg_ctl" -D "$DADOS" -l "${DADOS}/pg.log" -w \
    -o "-c listen_addresses=127.0.0.1 -p ${PORTA} -k ${DADOS} -c fsync=off" start >/dev/null
  local base="psql -h 127.0.0.1 -p ${PORTA} -U postgres"
  for banco in teste_origem teste_destino; do
    $base -d postgres -v ON_ERROR_STOP=1 -q -c "create database ${banco}" >/dev/null
    $base -d "$banco" -v ON_ERROR_STOP=1 -q -o /dev/null -f scripts/db/auth-stub.sql
    $base -d "$banco" -v ON_ERROR_STOP=1 -q -o /dev/null -f scripts/db/storage-stub.sql
    aplicar_modelos "$base" "$banco"
  done
  if [ "$MANTER" = 1 ]; then
    echo "PROMO_TAREFAS_MANTER=1: cluster em ${DADOS}, porta ${PORTA} (ctrl+c para derrubar)"
    psql -h 127.0.0.1 -p "${PORTA}" -U postgres -d teste_origem
  fi
  rodar_testes "postgres://postgres:postgres@127.0.0.1:${PORTA}/teste_origem" \
               "postgres://postgres:postgres@127.0.0.1:${PORTA}/teste_destino"
}

docker_serve() { command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; }

case "$MOTOR" in
  docker) echo "motor: docker"; motor_docker ;;
  local)  echo "motor: local (initdb + pg_ctl)"; motor_local ;;
  auto)
    if docker_serve; then echo "motor: docker"; motor_docker
    else echo "motor: local (Docker não respondeu)"; motor_local; fi ;;
  *) echo "PROMO_TAREFAS_MOTOR inválido: $MOTOR (use auto, docker ou local)" >&2; exit 1 ;;
esac
