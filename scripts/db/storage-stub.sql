-- Storage (o mínimo do schema `storage` da imagem): bucket e objeto, para o modelo
-- criar o bucket de anexos e as policies (A-06) como no Supabase.
create schema if not exists storage;
create table if not exists storage.buckets (
  id text primary key, name text not null, public boolean default false,
  file_size_limit bigint, allowed_mime_types text[]);
create table if not exists storage.objects (
  id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id),
  name text, owner uuid, created_at timestamptz default now());
alter table storage.objects enable row level security;
grant usage on schema storage to anon, authenticated, service_role;
grant select, insert on storage.objects to authenticated;
grant all on storage.objects, storage.buckets to service_role;
-- No motor docker o stub roda como supabase_admin (o schema `storage` da imagem
-- já existe e é dele) e o dono das tabelas volta para postgres: os testes correm
-- com esse papel, e o dono da tabela não é barrado pela RLS.
grant all on storage.objects, storage.buckets to postgres;
alter table storage.buckets owner to postgres;
alter table storage.objects owner to postgres;
