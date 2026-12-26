/**
 * 0.23.0: aviso recebido que ninguém trata deixa de ficar calado, contra o Postgres
 * DESCARTÁVEL que `scripts/testar-banco.sh` sobe (sql/*.sql aplicado 2×).
 *
 * Nunca aponte PROMO_TAREFAS_TESTE_DB para um banco de verdade: os testes apagam as tabelas.
 */
import pg from 'npm:pg@8.13.1';
import { assertEquals } from 'jsr:@std/assert@1';

const URL_DB = Deno.env.get('PROMO_TAREFAS_TESTE_DB');
if (!URL_DB || !/127\.0\.0\.1|localhost/.test(URL_DB)) {
  throw new Error('PROMO_TAREFAS_TESTE_DB precisa apontar para o Postgres descartável local (scripts/testar-banco.sh)');
}
const db = new pg.Client({ connectionString: URL_DB });
await db.connect();
const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows as T[];

async function zerar() {
  await q(`truncate public.tarefa_eventos, public.tarefa_checklist, public.tarefas, public.regras_tarefa, public.tarefa_inbox,
                    public.evento_inbox, public.evento_inbox_erros, public.evento_publicacao_falha restart identity cascade`);
  await q(`update public.outbox_entregas set status = 'entregue' where status in ('erro', 'morto')`);
}
const receber = async (tipo: string, dados: unknown = {}, id = crypto.randomUUID()) => {
  await q(`select public.eventos_receber($1, $2, 'promo_champions', now(), '{}'::jsonb, $3::jsonb)`, [id, tipo, JSON.stringify(dados)]);
  return id;
};
const linha = async (id: string) =>
  (await q(`select processado_em is not null as processado, motivo from public.evento_inbox where evento_id = $1`, [id]))[0];
const motivos = async () => await q(`select motivo, quantidade::int as quantidade from public.evento_fila_motivos order by motivo`);
const semTratador = async () =>
  await q(`select tipo, origem, quantidade::int as quantidade from public.evento_inbox_sem_tratador order by tipo`);
const criarRegra = async (ativa = true) =>
  (await q<{ id: string }>(
    `insert into public.regras_tarefa (sistema, nome, evento, tipo, titulo_modelo, time_id, chave_negocio, sla_horas_uteis, ativa)
     values ('estoki', 'Receber', 'coleta.realizada', 'recebimento', 'Receber {oc}', 'estoque', 'c:{oc}', 4, $1) returning id`, [ativa]))[0].id;

Deno.test('caixa em dia: evento_fila_motivos não tem linha nenhuma (antes vinha inbox_com_erro com zero)', async () => {
  await zerar();
  assertEquals(await motivos(), []);
});

Deno.test('tipo sem regra, robô nem espelho: guardado com motivo, contado e listado por tipo e origem', async () => {
  await zerar();
  const id = await receber('coleta.realizada', { oc: '1' });
  await receber('coleta.realizada', { oc: '2' });
  await receber('gravacao.concluida');
  assertEquals(await linha(id), { processado: false, motivo: 'sem_tratador' });
  assertEquals(await motivos(), [{ motivo: 'sem_tratador', quantidade: 3 }]);
  assertEquals(await semTratador(), [
    { tipo: 'coleta.realizada', origem: 'promo_champions', quantidade: 2 },
    { tipo: 'gravacao.concluida', origem: 'promo_champions', quantidade: 1 },
  ]);
  // Regra carregada mas DESLIGADA não trata: o motivo continua.
  await criarRegra(false);
  const outro = await receber('coleta.realizada', { oc: '3' });
  assertEquals(await linha(outro), { processado: false, motivo: 'sem_tratador' });
});

Deno.test('ligou a regra: eventos_reprocessar_sem_tratador cria as tarefas uma vez só, e p_desde deixa o antigo de fora', async () => {
  await zerar();
  const velho = await receber('coleta.realizada', { oc: 'velha' });
  await q(`update public.evento_inbox set recebido_em = now() - interval '40 days' where evento_id = $1`, [velho]);
  await receber('coleta.realizada', { oc: '1' });
  await receber('coleta.realizada', { oc: '2' });
  await receber('gravacao.concluida');
  await criarRegra();
  const rodar = async (desde: string) =>
    (await q<{ n: number }>(`select public.eventos_reprocessar_sem_tratador('coleta.realizada', ${desde}) as n`))[0].n;
  assertEquals(await rodar(`now() - interval '1 day'`), 2);
  assertEquals(await rodar(`now() - interval '1 day'`), 0);
  assertEquals((await q(`select titulo from public.tarefas order by titulo`)).map((x) => x.titulo), ['Receber 1', 'Receber 2']);
  assertEquals(await semTratador(), [
    { tipo: 'coleta.realizada', origem: 'promo_champions', quantidade: 1 },
    { tipo: 'gravacao.concluida', origem: 'promo_champions', quantidade: 1 },
  ]);
  assertEquals(await linha(velho), { processado: false, motivo: 'sem_tratador' });
});

Deno.test('sistema sem o kit de tarefas nem tratador próprio: o motivo aparece do mesmo jeito', async () => {
  await zerar();
  await q(`alter function public.tarefas_processar_evento(uuid, text, text, jsonb) rename to tarefas_processar_evento_guardada`);
  try {
    const id = await receber('os.fechada');
    assertEquals(await linha(id), { processado: false, motivo: 'sem_tratador' });
  } finally {
    await q(`alter function public.tarefas_processar_evento_guardada(uuid, text, text, jsonb) rename to tarefas_processar_evento`);
  }
});

Deno.test('tratador próprio que levanta tipo_nao_tratado (Champions, Finance, Estoki) entra na mesma lista', async () => {
  await zerar();
  await q(`create or replace function public.eventos_tratador_do_sistema(p_evento_id uuid) returns jsonb
           language plpgsql security definer set search_path = '' as $$
           declare v text; begin
             select tipo into v from public.evento_inbox where evento_id = p_evento_id;
             raise exception 'tipo_nao_tratado: %', v;
           end $$`);
  try {
    await receber('pedido.entregue');
    assertEquals(await semTratador(), [{ tipo: 'pedido.entregue', origem: 'promo_champions', quantidade: 1 }]);
    assertEquals(await motivos(), [{ motivo: 'inbox_com_erro', quantidade: 1 }]);
  } finally {
    await q('drop function public.eventos_tratador_do_sistema(uuid)');
  }
});

Deno.test('ganhou tratador e ele falhou: sai de sem_tratador e entra em inbox_com_erro, sem contar duas vezes', async () => {
  await zerar();
  await receber('pedido.entregue');
  assertEquals(await motivos(), [{ motivo: 'sem_tratador', quantidade: 1 }]);
  await q(`create or replace function public.eventos_tratador_do_sistema(p_evento_id uuid) returns jsonb
           language plpgsql security definer set search_path = '' as $$ begin raise exception 'entrega sem pedido'; end $$`);
  try {
    assertEquals((await q(`select public.eventos_reprocessar_sem_tratador() as n`))[0].n, 0);
    assertEquals(await motivos(), [{ motivo: 'inbox_com_erro', quantidade: 1 }]);
    assertEquals(await semTratador(), []);
  } finally {
    await q('drop function public.eventos_tratador_do_sistema(uuid)');
  }
});

Deno.test('pela tarefas-inbox: resposta diz sem_tratador, a visão lista, e o mesmo evento volta quando há regra', async () => {
  await zerar();
  const id = crypto.randomUUID();
  const processar = async () =>
    (await q<{ r: Record<string, unknown> }>(
      `select public.tarefas_processar_evento($1, 'coleta.realizada', 'loggi', '{"oc":"9"}'::jsonb) as r`, [id]))[0].r;
  assertEquals(await processar(), { repetido: false, criadas: [], concluidas: [], sem_tratador: true });
  assertEquals(await q(`select tipo, origem, quantidade::int as quantidade from public.tarefa_inbox_sem_tratador`),
    [{ tipo: 'coleta.realizada', origem: 'loggi', quantidade: 1 }]);
  await criarRegra();
  assertEquals(((await processar()).criadas as string[]).length, 1);
  assertEquals((await processar()).repetido, true);
  assertEquals(await q(`select * from public.tarefa_inbox_sem_tratador`), []);
});

Deno.test('ninguém logado lê as visões nem reprocessa', async () => {
  const [r] = await q(`select
    has_table_privilege('authenticated', 'public.evento_inbox_sem_tratador', 'select') as a,
    has_table_privilege('anon', 'public.tarefa_inbox_sem_tratador', 'select') as b,
    has_function_privilege('authenticated', 'public.eventos_reprocessar_sem_tratador(text,timestamptz,integer)', 'execute') as c`);
  assertEquals(r, { a: false, b: false, c: false });
});

Deno.test({ name: 'fim: fecha a conexão', fn: async () => { await zerar(); await db.end(); }, sanitizeResources: false, sanitizeOps: false });
