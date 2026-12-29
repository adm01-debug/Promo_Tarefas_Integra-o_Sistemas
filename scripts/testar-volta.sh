#!/usr/bin/env bash
# Prova a subida e a volta de versão num Postgres descartável, e que o ajuste do próprio sistema sobrevive.
#   scripts/testar-volta.sh            # usa o testar-banco.sh para criar os bancos
# Para cada versão antiga: banco vazio -> antiga -> atual -> antiga de novo -> atual de novo, com dado
# gravado no caminho. Em cada passo, publicar, receber, tratar e republicar têm de responder.
# Os modelos antigos vêm do git pelo commit que os pôs na main.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -z "${CRUZADA_CONS:-}" ]; then
  PROMO_TAREFAS_MOTOR=local PROMO_TAREFAS_COMANDO='bash scripts/testar-volta.sh' exec scripts/testar-banco.sh
fi
declare -A COMMIT=([0.23.0]=ca589910c [0.23.1]=7951b6164 [0.23.3]=9730c9fd5)
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
base="${CRUZADA_CONS%/*}"
for v in 0.23.0 0.23.1 0.23.3; do
  c=${COMMIT[$v]}
  git cat-file -e "$c^{commit}" 2>/dev/null || { echo "ERRO: falta o commit $c ($v): rode com o histórico completo (git fetch --unshallow)" >&2; exit 1; }
  mkdir -p "$TMP/$v"
  for m in promo_acessos_modelo promo_eventos_modelo promo_tarefas_modelo promo_tarefas_regras_semente; do git show "$c:sql/$m.sql" > "$TMP/$v/$m.sql"; done
done
aplica() {  # $1 banco, $2 pasta
  for m in promo_acessos_modelo promo_eventos_modelo promo_tarefas_modelo promo_tarefas_regras_semente; do
    PGOPTIONS='-c client_min_messages=error' psql "$base/$1" -v ON_ERROR_STOP=1 -Xq -o /dev/null -f "$2/$m.sql"
  done
}
usa() {     # $1 banco, $2 rótulo: as chamadas do dia a dia, e nenhuma função com duas assinaturas novas
  PGOPTIONS='-c client_min_messages=error' psql "$base/$1" -v ON_ERROR_STOP=1 -v passo="$2" -XAtq -f scripts/fixtures/volta.sql > "$TMP/saida" || { echo "FALHOU $2"; tail -5 "$TMP/saida"; exit 1; }
  if grep -E '^(publica|republica|reserva|recebe|ativa)=(false|)$' "$TMP/saida"; then echo "FALHOU $2"; exit 1; fi
  echo "ok $2: $(tr '\n' ' ' < "$TMP/saida")"
}
for v in 0.23.0 0.23.1 0.23.3; do
  b="volta_${v//./_}"
  psql "$CRUZADA_CONS" -Xqc "drop database if exists $b" -c "create database $b"
  # shellcheck disable=SC2043
  for stub in scripts/db/auth-stub.sql scripts/db/storage-stub.sql; do psql "$base/$b" -v ON_ERROR_STOP=1 -Xq -o /dev/null -f "$stub"; done
  aplica "$b" "$TMP/$v";  usa "$b" "$v"
  aplica "$b" sql;        usa "$b" "$v -> atual"
  aplica "$b" "$TMP/$v";  usa "$b" "atual -> $v"
  aplica "$b" sql;        usa "$b" "$v -> atual, de novo"
done
echo "== ajustes do próprio sistema (Supply)"
b=volta_ajustes; psql "$CRUZADA_CONS" -Xqc "drop database if exists $b" -c "create database $b"
for stub in scripts/db/auth-stub.sql scripts/db/storage-stub.sql; do psql "$base/$b" -v ON_ERROR_STOP=1 -Xq -o /dev/null -f "$stub"; done
aplica "$b" "$TMP/0.23.1"
psql "$base/$b" -v ON_ERROR_STOP=1 -Xq -f docs/ajustes/promo-supply.sql
for vez in 1 2; do
  aplica "$b" sql
  r="$(psql "$base/$b" -XAtc "select (pg_get_functiondef('public.tarefas_pode(text,uuid,uuid,text)'::regprocedure) like '%acesso_pode(%')::int::text
     || (pg_get_functiondef('public.tarefas_pode_ver_quadro(uuid)'::regprocedure) like '%acesso_delegacao%')::int::text
     || (pg_get_viewdef('public.tarefa_inbox_sem_tratador'::regclass) like '%evento_inbox%')::int::text
     || (not exists (select 1 from pg_policies where tablename = 'acesso_usuario' and policyname = 'acesso_usuario_ler_time'))::int::text
     || (not has_function_privilege('service_role', 'public.promo_kit_ajustes_do_sistema()', 'execute'))::int::text")"
  [ "$r" = 11111 ] || { echo "FALHOU: ajuste do Supply desfeito na ${vez}ª vez ($r)"; exit 1; }
  echo "ok ajustes preservados (${vez}ª vez)"
done
