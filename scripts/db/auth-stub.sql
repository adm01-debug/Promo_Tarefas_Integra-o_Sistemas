-- SÓ no cluster de teste LOCAL: é o mínimo que a imagem supabase/postgres já traz
-- pronto (schema auth + auth.uid()). Nada aqui vai para banco de verdade: o
-- scripts/testar-banco.sh aplica este arquivo apenas no cluster descartável que
-- ele mesmo cria quando não há Docker.
create schema if not exists auth;
create table if not exists auth.users (id uuid primary key, email text, email_confirmed_at timestamptz default now(),
  deleted_at timestamptz, banned_until timestamptz);
create or replace function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
-- Papéis do Supabase usados pelas policies e pelos GRANT dos modelos.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;
grant usage on schema public to anon, authenticated, service_role;
grant usage on schema auth to anon, authenticated, service_role;
grant select on auth.users to authenticated, service_role;
