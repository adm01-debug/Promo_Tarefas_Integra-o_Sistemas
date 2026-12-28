/**
 * 0.23.3: o aviso que conclui pode chegar antes do que abre (uma nova tentativa atrasa um
 * deles). O que decide é a hora do fato, não a de chegada.
 *
 * Nunca aponte PROMO_TAREFAS_TESTE_DB para um banco de verdade: os testes apagam as tabelas.
 */
import pg from 'npm:pg@8.13.1';
import { assertEquals, assertRejects } from 'jsr:@std/assert@1';

const URL_DB = Deno.env.get('PROMO_TAREFAS_TESTE_DB');
if (!URL_DB || !/127\.0\.0\.1|localhost/.test(URL_DB)) {
  throw new Error('PROMO_TAREFAS_TESTE_DB precisa apontar para o Postgres descartável local (scripts/testar-banco.sh)');
}
const db = new pg.Client({ connectionString: URL_DB });
const db2 = new pg.Client({ connectionString: URL_DB });
await db.connect();
await db2.connect();
type Linha = Record<string, any>;
const q = async (sql: string, p: unknown[] = [], c = db) => (await c.query(sql, p)).rows as Linha[];

const ANTES = '2027-01-11T09:00:00Z';      // o fato que abre
const DEPOIS = '2027-01-11T09:05:00Z';     // o fato que conclui
/** Um aviso chegando pela tarefas-inbox: id novo a cada envio, com a hora do fato. */
async function chega(tipo: string, dados: Linha, hora: string | null, c = db): Promise<Linha> {
  const corpo = hora ? { ...dados, _ocorrido_em: hora } : dados;
  return (await q(`select public.tarefas_processar_evento(gen_random_uuid(), $1, 'teste', $2::jsonb) as r`, [tipo, JSON.stringify(corpo)], c))[0].r;
}
const tarefas = () => q(`select status, resultado from public.tarefas order by created_at`);
const status = async () => (await tarefas()).map((t) => t.status);

async function regra(evento: string, fecha: string, chave: string, extra: Linha = {}) {
  await q(`insert into public.regras_tarefa (sistema, nome, evento, condicao, tipo, titulo_modelo, time_id, responsavel, chave_negocio,
                                             conclusao, evento_conclusao, condicao_conclusao)
           values ('teste', $1, $2, $3, 'x', 'X', 'compras', $4, $5, 'manual', $6, $7)`,
    [evento, evento, JSON.stringify(extra.condicao ?? []), JSON.stringify(extra.responsavel ?? { tipo: 'fila' }), chave, fecha,
      JSON.stringify(extra.condicao_conclusao ?? [])]);
}
async function zerar() {
  await q(`truncate public.tarefa_eventos, public.tarefa_checklist, public.tarefa_papeis_vagos, public.tarefas, public.regras_tarefa,
                    public.tarefa_inbox, public.evento_inbox, public.tarefa_fechamentos_adiantados, public.acesso_usuario, public.acesso_papeis,
                    public.tarefa_rodizio_posicao restart identity cascade`);
}
const pedido = { champions_pedido_id: 'p1' };

Deno.test('na ordem certa nada muda: abre, e o aviso seguinte conclui', async () => {
  await zerar();
  await regra('credito.solicitado', 'credito.decidido', 'pedido:{champions_pedido_id}');
  await chega('credito.solicitado', pedido, ANTES);
  assertEquals(await status(), ['todo']);
  assertEquals((await chega('credito.decidido', pedido, DEPOIS)).concluidas.length, 1);
  assertEquals(await status(), ['done']);
  assertEquals(await q('select 1 from public.tarefa_fechamentos_adiantados'), []);
});

Deno.test('histórico (0.23.4): o espelho fica em dia, sem tarefa, conclusão nem robô', async () => {
  await zerar();
  await regra('credito.solicitado', 'credito.decidido', 'pedido:{champions_pedido_id}');
  await regra('colaborador.admitido', 'colaborador.desligado', 'admissao:{colaborador_id}');
  const r = await chega('credito.solicitado', { ...pedido, _historico: true }, ANTES);
  assertEquals([r.criadas, r.concluidas, r.sem_tratador ?? false], [[], [], false]);
  assertEquals(await status(), []);

  // O mesmo fato, agora, cria; e um "decidido" antigo não a conclui.
  await chega('credito.solicitado', pedido, ANTES);
  await chega('credito.decidido', { ...pedido, _historico: true }, DEPOIS);
  assertEquals(await status(), ['todo']);

  const id = crypto.randomUUID();
  await chega('colaborador.admitido', { colaborador_id: id, nome: 'Ana', status: 'ativo', _historico: true }, ANTES);
  assertEquals((await q(`select nome from public.acesso_usuario where dp_colaborador_id = $1`, [id])).map((l) => l.nome), ['Ana']);
  assertEquals((await status()).length, 1, 'pessoa antiga entra no espelho sem tarefa de admissão');

  // Pedido de tarefa de outro sistema, antigo, também não cria.
  await chega('tarefa.solicitada', { sistema_dono: 'x', sistema_destino: 'teste', solicitacao_id: 's1', titulo: 'Velha', _historico: true }, ANTES);
  assertEquals((await status()).length, 1);
});

Deno.test('ordem trocada: o que conclui chega antes, e a tarefa não nasce para ficar aberta', async () => {
  await zerar();
  await regra('credito.solicitado', 'credito.decidido', 'pedido:{champions_pedido_id}');
  assertEquals((await chega('credito.decidido', pedido, DEPOIS)).concluidas, []);
  const r = await chega('credito.solicitado', pedido, ANTES);
  assertEquals([r.criadas, r.ja_fechadas.length], [[], 1]);
  assertEquals(await status(), []);
  // Fica escrito no aviso por que nenhuma tarefa nasceu.
  assertEquals((await q(`select resultado->'ja_fechadas' is not null as dito, processado_em is not null as pronto
                           from public.tarefa_inbox where tipo = 'credito.solicitado'`))[0], { dito: true, pronto: true });
  // Outro pedido não é afetado.
  await chega('credito.solicitado', { champions_pedido_id: 'p2' }, ANTES);
  assertEquals(await status(), ['todo']);
});

Deno.test('repetida: reenviar qualquer um dos dois, em qualquer ordem, dá no mesmo', async () => {
  await zerar();
  await regra('credito.solicitado', 'credito.decidido', 'pedido:{champions_pedido_id}');
  for (const [tipo, hora] of [['credito.decidido', DEPOIS], ['credito.decidido', DEPOIS], ['credito.solicitado', ANTES],
    ['credito.solicitado', ANTES], ['credito.decidido', DEPOIS], ['credito.solicitado', ANTES]] as const) await chega(tipo, pedido, hora);
  assertEquals(await status(), []);
  assertEquals((await q('select count(*)::int as n from public.tarefa_fechamentos_adiantados'))[0].n, 1);

  await zerar();
  await regra('credito.solicitado', 'credito.decidido', 'pedido:{champions_pedido_id}');
  for (const [tipo, hora] of [['credito.solicitado', ANTES], ['credito.solicitado', ANTES], ['credito.decidido', DEPOIS],
    ['credito.decidido', DEPOIS], ['credito.solicitado', ANTES]] as const) await chega(tipo, pedido, hora);
  assertEquals(await status(), ['done']);
});

Deno.test('um dia de atraso: o que abre chega no dia seguinte ao que conclui', async () => {
  await zerar();
  await regra('credito.solicitado', 'credito.decidido', 'pedido:{champions_pedido_id}');
  await chega('credito.decidido', pedido, DEPOIS);
  await q(`update public.tarefa_fechamentos_adiantados set recebido_em = now() - interval '1 day'`);
  await q(`update public.tarefa_inbox set recebido_em = now() - interval '1 day', processado_em = now() - interval '1 day'`);
  assertEquals((await chega('credito.solicitado', pedido, ANTES)).ja_fechadas.length, 1);
  assertEquals(await status(), []);
});

Deno.test('fim que é mesmo de antes não engole a tarefa: pedido formalizado que depois ficou com dado faltando', async () => {
  await zerar();
  await regra('pedido.dados_incompletos', 'pedido.formalizado', 'pedido:{champions_pedido_id}');
  await chega('pedido.formalizado', pedido, ANTES);
  const r = await chega('pedido.dados_incompletos', pedido, DEPOIS);
  assertEquals([r.criadas.length, r.ja_fechadas], [1, undefined]);
  assertEquals(await status(), ['todo']);
  // O formalizado antigo, reenviado com atraso, também não fecha a tarefa nova...
  assertEquals((await chega('pedido.formalizado', pedido, ANTES)).concluidas, []);
  assertEquals(await status(), ['todo']);
  // ...e um formalizado de depois fecha.
  await chega('pedido.formalizado', pedido, '2027-01-11T10:00:00Z');
  assertEquals(await status(), ['done']);
});

Deno.test('dois fins adiantados: vale o mais novo, chegue em que ordem chegar', async () => {
  for (const ordem of [['2027-01-11T08:00:00Z', DEPOIS], [DEPOIS, '2027-01-11T08:00:00Z']]) {
    await zerar();
    await regra('credito.solicitado', 'credito.decidido', 'pedido:{champions_pedido_id}');
    for (const hora of ordem) await chega('credito.decidido', pedido, hora);
    await chega('credito.solicitado', pedido, ANTES);
    assertEquals(await status(), [], ordem.join(' e '));
  }
});

Deno.test('o mesmo aviso abre e conclui (fila do lead): entregue antes de na_fila, e a volta seguinte abre de novo', async () => {
  await zerar();
  await regra('lead.fila.alterada', 'lead.fila.alterada', 'lead:{singu_lead_id}:fila:{volta}', {
    condicao: [{ campo: 'situacao', op: 'eq', valor: 'na_fila' }],
    condicao_conclusao: { algum: [{ campo: 'situacao', op: 'eq', valor: 'entregue' }, { campo: 'situacao', op: 'eq', valor: 'descartado' }] },
  });
  const fila = (situacao: string, volta: number, hora: string) => chega('lead.fila.alterada', { singu_lead_id: 'l1', situacao, volta }, hora);
  await fila('entregue', 0, DEPOIS);
  assertEquals((await fila('na_fila', 0, ANTES)).ja_fechadas.length, 1);
  assertEquals(await status(), []);
  await fila('na_fila', 1, '2027-01-12T09:00:00Z');
  assertEquals(await status(), ['todo']);
  await fila('descartado', 1, '2027-01-12T10:00:00Z');
  assertEquals(await status(), ['done']);
});

Deno.test('sem a hora do fato (função de versão anterior) ou com hora ilegível, tudo fica como antes', async () => {
  for (const [abre, fecha] of [[null, null], [ANTES, null], [null, DEPOIS], ['ontem', 'hoje']]) {
    await zerar();
    await regra('credito.solicitado', 'credito.decidido', 'pedido:{champions_pedido_id}');
    await chega('credito.decidido', pedido, fecha);
    await chega('credito.solicitado', pedido, abre);
    assertEquals(await status(), ['todo'], `${abre} / ${fecha}`);
    await chega('credito.decidido', pedido, fecha);
    assertEquals(await status(), ['done'], `${abre} / ${fecha}`);
  }
});

Deno.test('tarefa que não nasce não anda o rodízio nem pede ocupante para papel vago', async () => {
  await zerar();
  await regra('credito.solicitado', 'credito.decidido', 'pedido:{champions_pedido_id}', { responsavel: { tipo: 'papel', papel: 'ninguem_tem' } });
  await chega('credito.decidido', pedido, DEPOIS);
  assertEquals((await chega('credito.solicitado', pedido, ANTES)).papeis_vagos, undefined);
  assertEquals(await status(), []);
  assertEquals(await q('select 1 from public.tarefa_papeis_vagos'), []);
});

Deno.test('os dois avisos ao mesmo tempo, em duas conexões: nunca sobra tarefa aberta', async () => {
  for (const [primeiro, segundo] of [['credito.solicitado', 'credito.decidido'], ['credito.decidido', 'credito.solicitado']] as const) {
    await zerar();
    await regra('credito.solicitado', 'credito.decidido', 'pedido:{champions_pedido_id}');
    const hora = { 'credito.solicitado': ANTES, 'credito.decidido': DEPOIS };
    await q('begin');
    await chega(primeiro, pedido, hora[primeiro]);
    const outro = chega(segundo, pedido, hora[segundo], db2);      // espera a primeira terminar
    await new Promise((r) => setTimeout(r, 150));
    await q('commit');
    await outro;
    assertEquals((await status()).filter((s) => s !== 'done'), [], `${primeiro} primeiro`);
  }
});

Deno.test('pela caixa de entrada de avisos (eventos-inbox) a hora do fato chega ao motor', async () => {
  await zerar();
  await regra('credito.solicitado', 'credito.decidido', 'pedido:{champions_pedido_id}');
  const receber = (tipo: string, hora: string) => q(
    `insert into public.evento_inbox (evento_id, tipo, origem, ocorrido_em, ids, dados) values (gen_random_uuid(), $1, 'teste', $2, $3, '{}')`,
    [tipo, hora, JSON.stringify(pedido)]);
  await receber('credito.decidido', DEPOIS);
  await receber('credito.solicitado', ANTES);
  assertEquals(await status(), []);
  assertEquals((await q('select count(*)::int as n from public.tarefa_inbox where processado_em is not null'))[0].n, 2);
});

Deno.test('aviso que esperou destino e foi republicado leva a hora do fato, não a da republicação', async () => {
  await zerar();
  await regra('lead.fila.alterada', 'lead.fila.alterada', 'lead:{singu_lead_id}:fila:{volta}', {
    condicao: [{ campo: 'situacao', op: 'eq', valor: 'na_fila' }], condicao_conclusao: [{ campo: 'situacao', op: 'eq', valor: 'entregue' }],
  });
  const publicar = async (situacao: string) => (await q(
    `select public.eventos_publicar('lead.fila.alterada', 'singu', $1::jsonb, '{"singu_lead_id":"l1"}', $2) as r`,
    [JSON.stringify({ situacao, volta: 0 }), `lead:l1:fila:0:${situacao}`]))[0].r;
  try {
    // 10h: na_fila sai sem destino. 11h: ligam o destino. 12h: entregue sai normal. 13h: republicam o na_fila.
    assertEquals(await publicar('na_fila'), 'sem_destino_ativo');
    await q(`update public.evento_publicacao_falha set criado_em = '2027-01-11T10:00:00Z' where tipo = 'lead.fila.alterada'`);
    await q(`select public.eventos_destino_salvar('teste.lead', 'https://exemplo.invalid/x', array['lead.fila.alterada'], 'PROMO_EVENTOS_TESTE', true)`);
    const entregue = await publicar('entregue');
    await q(`update public.outbox set ocorrido_em = '2027-01-11T12:00:00Z' where evento_id = $1`, [entregue]);
    assertEquals((await q(`select public.eventos_republicar_sem_destino('lead.fila.alterada', 500, false) as n`))[0].n, 1);
    const saida = async () => (await q(`select dados->>'situacao' as s, to_char(ocorrido_em at time zone 'UTC', 'HH24') as h from public.outbox
                                         where tipo = 'lead.fila.alterada' order by ocorrido_em`)).map((l) => `${l.s} ${l.h}h`);
    assertEquals(await saida(), ['na_fila 10h', 'entregue 12h']);

    // Chegando na ordem em que saíram, a tarefa não fica aberta.
    for (const [situacao, hora] of [['entregue', '2027-01-11T12:00:00Z'], ['na_fila', '2027-01-11T10:00:00Z']]) {
      await chega('lead.fila.alterada', { singu_lead_id: 'l1', situacao, volta: 0 }, hora);
    }
    assertEquals(await status(), []);

    // Falha repetida de um aviso que já saiu não muda a hora dele.
    await q(`insert into public.evento_publicacao_falha (tipo, chave_negocio, origem, motivo, versao, dados, ids, criado_em)
             values ('lead.fila.alterada', 'lead:l1:fila:0:entregue', 'singu', 'sem_destino', 1, '{"situacao":"entregue","volta":0}', '{}', '2027-01-11T08:00:00Z')`);
    await q(`select public.eventos_republicar_sem_destino('lead.fila.alterada', 500, false)`);
    assertEquals(await saida(), ['na_fila 10h', 'entregue 12h']);
  } finally {
    await q(`delete from public.outbox_entregas where evento_id in (select evento_id from public.outbox where tipo = 'lead.fila.alterada')`);
    await q(`delete from public.outbox where tipo = 'lead.fila.alterada'`);
    await q(`delete from public.evento_publicacao_falha where tipo = 'lead.fila.alterada'`);
    await q(`delete from public.evento_destinos where nome = 'teste.lead'`);
  }
});

Deno.test('a anotação é só do motor: ninguém do app lê nem escreve', async () => {
  for (const papel of ['anon', 'authenticated']) {
    await q('begin');
    await q(`set local role ${papel}`);
    await assertRejects(() => q('select * from public.tarefa_fechamentos_adiantados'), Error, 'permission denied');
    await q('rollback');
  }
});

Deno.test({ name: 'fim: fecha as conexões', fn: async () => { await db.end(); await db2.end(); }, sanitizeResources: false, sanitizeOps: false });
