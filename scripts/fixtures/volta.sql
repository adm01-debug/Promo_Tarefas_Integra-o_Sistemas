-- Chamadas do dia a dia, para scripts/testar-volta.sh. Grava dado de verdade: o próximo passo sobe ou volta por cima dele.
\set ON_ERROR_STOP on
insert into public.evento_destinos (nome, url, tipos, segredo_env) values ('volta', 'https://volta.invalid', array['volta.antes'], 'PROMO_EVENTOS_VOLTA') on conflict (nome) do update set tipos = array['volta.antes'];
select 'publica=' || (public.eventos_publicar('volta.antes', 'teste', '{}', '{}', 'v:' || gen_random_uuid()) ~ '^[0-9a-f-]{36}$');
select 'sem_destino=' || public.eventos_publicar('volta.depois', 'teste', '{}', '{}', 'd:' || gen_random_uuid());
update public.evento_destinos set tipos = array['volta.antes', 'volta.depois'] where nome = 'volta';
-- Na 0.23.4 aviso antigo só vai para quem diz que aceita; nas de antes a função não existe, ou sobrou sem uso.
do $$ begin
  if to_regprocedure('public.eventos_destino_aceitar_historico(text,boolean)') is not null then
    perform public.eventos_destino_aceitar_historico('volta', true);
  end if;
end $$;
select 'republica=' || (public.eventos_republicar_sem_destino('volta.depois') = 1);
select 'reserva=' || (jsonb_array_length(public.eventos_reservar_lote(5)) > 0);
select 'recebe=' || public.eventos_receber(gen_random_uuid(), 'volta.antes', 'teste', now(), '{}'::jsonb, '{}'::jsonb);
select 'pessoa=' || coalesce(public.tarefas_processar_evento(gen_random_uuid(), 'colaborador.criado', 'dp', jsonb_build_object('colaborador_id', '00000000-0000-4000-8000-0000000000c1', 'nome', 'Ana',
  'email_corporativo', 'ana@volta.invalid', 'status', 'ativo', 'ativo', true, 'atualizado_em', clock_timestamp()))->>'repetido', 'nulo');
insert into public.acesso_papeis (colaborador_id, sistema, papel) values ('00000000-0000-4000-8000-0000000000c1', 'tarefa', 'admin') on conflict do nothing;
select 'ativa=' || ativo from public.acesso_usuario where dp_colaborador_id = '00000000-0000-4000-8000-0000000000c1';
-- Chamada ambígua é o que quebra uma volta: mesma função, duas assinaturas que aceitam os mesmos argumentos.
do $$ declare v text; begin
  select string_agg(distinct a.oid::regprocedure::text, ', ') into v
    from pg_proc a join pg_proc b on b.proname = a.proname and b.pronamespace = a.pronamespace and b.oid <> a.oid
   where a.pronamespace = 'public'::regnamespace and a.proname ~ '^(eventos?|tarefas?|acesso)_'
     and a.pronargs - a.pronargdefaults <= b.pronargs and b.pronargs - b.pronargdefaults <= a.pronargs;
  if v is not null then raise exception 'assinaturas ambíguas: %', v; end if;
end $$;
