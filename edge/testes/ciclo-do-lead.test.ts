/**
 * 0.23.3: o ciclo do lead no Champions, com os avisos que só o Singu publica (lead.fila.alterada
 * e lead.atribuido): distribuir, primeiro contato, repasse aceito e recusado, volta para a fila
 * e descarte. Os avisos passam pelo contrato antes de chegar ao motor.
 *
 * Nunca aponte PROMO_TAREFAS_TESTE_DB para um banco de verdade: os testes apagam as tabelas.
 */
import pg from 'npm:pg@8.13.1';
import { assertEquals } from 'jsr:@std/assert@1';
import { validarContrato } from '../_shared/promo-tarefas/contrato.ts';

const URL_DB = Deno.env.get('PROMO_TAREFAS_TESTE_DB');
if (!URL_DB || !/127\.0\.0\.1|localhost/.test(URL_DB)) {
  throw new Error('PROMO_TAREFAS_TESTE_DB precisa apontar para o Postgres descartável local (scripts/testar-banco.sh)');
}
const db = new pg.Client({ connectionString: URL_DB });
await db.connect();
type Linha = Record<string, any>;
const q = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows as Linha[];

const [ANA, BIA] = ['00000000-0000-4000-8000-000000000961', '00000000-0000-4000-8000-000000000962'];
const hora = (min: number) => new Date(Date.UTC(2027, 0, 11, 13, min)).toISOString();

async function chega(tipo: string, ids: Linha, dados: Linha, min: number) {
  assertEquals(validarContrato(tipo, 1, { ids, dados }).erros, [], tipo);
  return (await q(`select public.tarefas_processar_evento(gen_random_uuid(), $1, 'singu', $2::jsonb) as r`,
    [tipo, JSON.stringify({ ...ids, ...dados, _ocorrido_em: hora(min) })]))[0].r;
}
const LEAD = { singu_lead_id: 'l1' };
const fila = (situacao: string, volta: number, min: number, extra: Linha = {}) =>
  chega('lead.fila.alterada', { ...LEAD, singu_contato_id: 'c1' }, { situacao, volta, alterado_em: hora(min), empresa_nome: 'Exemplo', ...extra }, min);
const atribuido = (id: string, quem: string, min: number, extra: Linha = {}) =>
  chega('lead.atribuido', { ...LEAD, dp_colaborador_id: quem }, { atribuicao_id: id, atribuido_em: hora(min), criterio: 'rodizio', empresa_nome: 'Exemplo', ...extra }, min);
/** Tarefas abertas, como "regra de quem". */
const abertas = async () => (await q(`select g.chave_regra || case t.responsavel_id when $1 then ' ana' when $2 then ' bia' else '' end as t
                                        from public.tarefas t join public.regras_tarefa g on g.id = t.regra_id
                                       where t.status not in ('done', 'cancelled') order by 1`, [ANA, BIA])).map((l) => l.t);

async function zerar() {
  await q(`truncate public.tarefa_robo_execucoes, public.tarefa_robos, public.tarefa_eventos, public.tarefa_checklist, public.tarefa_papeis_vagos,
                    public.tarefas, public.regras_tarefa, public.tarefa_colunas, public.tarefa_quadros, public.tarefa_inbox,
                    public.tarefa_fechamentos_adiantados, public.acesso_usuario, public.acesso_papeis restart identity cascade`);
  const [{ id: quadro }] = await q(`insert into public.tarefa_quadros (sistema, time_id, nome, slug) values ('champions', 'comercial', 'Leads', 'leads') returning id`);
  await q(`insert into public.tarefa_colunas (quadro_id, nome, status, posicao) values ($1, 'A fazer', 'todo', 0), ($1, 'Concluídas', 'done', 1)`, [quadro]);
  await q(`insert into public.acesso_usuario (colaborador_id, dp_colaborador_id, email, ativo) values ($1, $1, 'a@x', true), ($2, $2, 'b@x', true)`, [ANA, BIA]);
  await q(`select public.tarefas_regras_semear('champions')`);
  await q(`select public.tarefas_regras_ligar('champions', array['R-03', 'R-04'])`);
  // O robô que a semente manda criar: fecha a tarefa de quem passou o lead.
  await q(`insert into public.tarefa_robos (sistema, quadro_id, nome, gatilho, evento, regra_id, chave_negocio, acoes, ativo)
           select 'champions', $1, 'Repasse aceito fecha o anterior', 'evento', 'lead.atribuido', r.id,
                  'lead:{singu_lead_id}:atribuicao:{atribuicao_anterior_id}',
                  jsonb_build_array(jsonb_build_object('acao', 'mover', 'resultado', 'Lead repassado a outro vendedor', 'coluna_id', (select c.id from public.tarefa_colunas c where c.quadro_id = $1 and c.status = 'done'))), true
             from public.regras_tarefa r where r.chave_regra = 'R-04'`, [quadro]);
}

Deno.test('ciclo inteiro: fila, entrega, repasse aceito e recusado, volta para a fila e descarte', async () => {
  await zerar();
  await fila('na_fila', 0, 0, { motivo: 'sem_vendedor', prazo_em: hora(60) });
  assertEquals(await abertas(), ['R-03']);
  await atribuido('a1', ANA, 5, { prazo_em: hora(65) });
  await fila('entregue', 0, 5, { atribuicao_id: 'a1' });
  assertEquals(await abertas(), ['R-04 ana'], 'entregue fecha a distribuição');

  // Ana passa para a Bia: o Singu aceita, e a tarefa da Ana fecha.
  await atribuido('a2', BIA, 20, { criterio: 'repasse', atribuicao_anterior_id: 'a1', repasse_id: 'r1', repasse_aceito: true });
  assertEquals(await abertas(), ['R-04 bia']);
  // Bia tenta passar, e o Singu recusa: ela continua com a mesma tarefa, sem outra.
  await atribuido('a2', BIA, 30, { criterio: 'repasse', repasse_id: 'r2', repasse_aceito: false });
  assertEquals(await abertas(), ['R-04 bia']);

  // Parado: volta para a fila. Fecha o primeiro contato da Bia e abre outra distribuição.
  await fila('na_fila', 1, 40, { atribuicao_id: 'a2', motivo: 'parado_15_dias' });
  assertEquals(await abertas(), ['R-03']);
  // Entregue de novo à Bia: é outra entrega, então ela ganha tarefa nova.
  await atribuido('a3', BIA, 50);
  await fila('entregue', 1, 50, { atribuicao_id: 'a3' });
  assertEquals(await abertas(), ['R-04 bia']);
  await fila('na_fila', 2, 60, { atribuicao_id: 'a3', motivo: 'reaberto' });
  await fila('descartado', 2, 70, { motivo: 'sem_qualidade' });
  assertEquals(await abertas(), []);
  assertEquals((await q(`select count(*)::int as n from public.tarefas where tipo <> 'papel_vago'`))[0].n, 6);
});

Deno.test('os mesmos avisos com a ordem trocada dentro de cada passo terminam no mesmo lugar', async () => {
  await zerar();
  await fila('entregue', 0, 5, { atribuicao_id: 'a1' });
  await fila('na_fila', 0, 0);
  await atribuido('a1', ANA, 5);
  assertEquals(await abertas(), ['R-04 ana']);
  // A volta para a fila chega antes da entrega que ela desfaz.
  await fila('na_fila', 1, 40, { atribuicao_id: 'a2' });
  await atribuido('a2', BIA, 20);
  assertEquals(await abertas(), ['R-03', 'R-04 ana'], 'a entrega desfeita à Bia não abre tarefa');
  // Situação velha, reenviada, não reabre nem fecha a mais nova.
  await fila('entregue', 0, 5, { atribuicao_id: 'a1' });
  await fila('na_fila', 0, 0);
  assertEquals(await abertas(), ['R-03', 'R-04 ana']);
});

Deno.test({ name: 'fim: fecha a conexão', fn: async () => { await db.end(); }, sanitizeResources: false, sanitizeOps: false });
