-- Ajustes do Promo Supply sobre o kit promo-tarefas (0.23.4).
--
-- Vai no começo da migration de adoção, antes dos modelos: eles chamam esta função no fim, e a subida
-- de versão deixa de desfazer o que o Supply mudou na 20270110100000. Copiado de lá, sem mudança.
--
-- Dois ajustes daquela migration não entram porque o kit já os traz: `tarefas_pode_configurar` (o
-- administrador do módulo configura) e `acesso_colegas_do_time` (a do kit devolve o mesmo e o nome).
create or replace function public.promo_kit_ajustes_do_sistema()
returns void
language plpgsql
set search_path = ''
as $ajustes$
begin
  -- Roda também no fim do modelo de acessos e de eventos, quando o de tarefas pode ainda não existir.
  if to_regclass('public.tarefa_quadros') is null or to_regclass('public.tarefa_inbox') is null
     or to_regclass('public.evento_inbox') is null then
    return;
  end if;

  -- Quem recebeu delegação (férias, viagem) cuida das tarefas de quem delegou.
  execute $ddl$
create or replace function public.tarefas_pode(
  p_acao text,
  p_responsavel_id uuid,
  p_criado_por_id uuid,
  p_time_id text
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_eu uuid := public.tarefas_meu_colaborador_id();
  v_meu_time text;
begin
  if v_eu is null then
    return false;                                   -- sem login, inativo ou vencido
  end if;
  if p_acao not in ('ler', 'editar', 'comentar') then
    return false;
  end if;
  if p_responsavel_id = v_eu or p_criado_por_id = v_eu then
    return true;
  end if;
  if public.acesso_pode('tarefa', p_acao, p_responsavel_id, p_time_id, 'tarefa', 'D') then
    return true;                                    -- administrador, ou delegacao ativa do responsavel
  end if;
  if p_responsavel_id is not null and exists (
       select 1 from public.acesso_usuario r
        where r.colaborador_id = p_responsavel_id and r.chefe_id = v_eu) then
    return true;                                    -- chefe imediato do responsavel
  end if;
  if p_responsavel_id is null and p_time_id is not null then
    select u.time_id into v_meu_time from public.acesso_usuario u where u.colaborador_id = v_eu;
    return v_meu_time is not null and v_meu_time = p_time_id;  -- fila sem dono do meu time
  end if;
  return false;
end;
$$
  $ddl$;

  -- E vê o quadro delas.
  execute $ddl$
create or replace function public.tarefas_pode_ver_quadro(p_quadro_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.tarefas_meu_colaborador_id() is not null and exists (
    select 1
      from public.tarefa_quadros q
     where q.id = p_quadro_id
       and (public.acesso_tem_papel('*', 'tarefa') or public.acesso_tem_papel('admin', 'tarefa')
            or exists (
              select 1
                from public.acesso_usuario u
               where (u.colaborador_id = public.tarefas_meu_colaborador_id()
                      or exists (select 1 from public.acesso_delegacao d
                                  where d.para_colaborador = public.tarefas_meu_colaborador_id()
                                    and d.de_colaborador = u.colaborador_id
                                    and d.revogada_em is null
                                    and now() between d.inicio and d.fim))
                 and case q.tipo
                       when 'cargo'        then u.cargo_id is not null and u.cargo_id = q.cargo_id
                       when 'departamento' then u.departamento_id is not null and u.departamento_id = q.departamento_id
                       else u.departamento_id is not null and u.departamento_id = q.time_id
                     end)))
$$
  $ddl$;

  -- Do colega de time sai só o que `acesso_colegas_do_time` devolve: ninguém lê a linha dele.
  drop policy if exists acesso_usuario_ler_time on public.acesso_usuario;

  -- Aviso tratado por função própria do Supply não é "sem tratador".
  execute $ddl$
create or replace view public.tarefa_inbox_sem_tratador with (security_invoker = true) as
select i.tipo, i.origem, count(*)::bigint as quantidade,
       min(i.recebido_em) as mais_antigo, max(i.recebido_em) as mais_recente
  from public.tarefa_inbox i
 where i.processado_em is null and i.resultado->>'sem_tratador' = 'true'
   and not exists (select 1 from public.evento_inbox e
                    where e.evento_id = i.evento_id and e.processado_em is not null)
 group by i.tipo, i.origem
  $ddl$;
end;
$ajustes$;
revoke all on function public.promo_kit_ajustes_do_sistema() from public, anon, authenticated, service_role;
