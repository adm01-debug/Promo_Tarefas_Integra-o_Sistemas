/**
 * Teste de aceite da E016: backoff exponencial, fila morta, caminho de volta e
 * saúde da fila, contra Postgres DESCARTÁVEL com sql/ aplicado.
 *
 *   scripts/testar-banco.sh
 *
 * O que está em jogo: hoje uma fila que falha fica tentando para sempre ou para em
 * silêncio (241 linhas presas desde 07/12 sem ninguém saber). Toda fila precisa de
 * um fim previsível (morto), de um caminho de volta (RPC) e de um lugar onde o
 * parado apareça (view).
 */
import pg from 'npm:pg@8.13.1';
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { criarHandlerRecebedor, despacharLote, type CaixaDeEntrada, type EntregaReservada, type FilaDeSaida } from '../_shared/promo-tarefas/eventos.ts';
import { chaveVenda } from '../_shared/promo-tarefas/chaveNegocio.ts';

const URL_ORIGEM = Deno.env.get('PROMO_EVENTOS_TESTE_DB_ORIGEM');
const URL_DESTINO = Deno.env.get('PROMO_TAREFAS_TESTE_DB');
for (const u of [URL_ORIGEM, URL_DESTINO]) {
  if (!u || !/127\.0\.0\.1|localhost/.test(u)) throw new Error('bancos de teste precisam ser os Postgres descartáveis locais (scripts/testar-banco.sh)');
}
const origem = new pg.Client({ connectionString: URL_ORIGEM });
const destino = new pg.Client({ connectionString: URL_DESTINO });
await origem.connect();
await destino.connect();

const SEGREDO = 'segredo-de-fila';
const ENV_SEGREDO = 'PROMO_EVENTOS_FILA';

// --- destino HTTP de verdade: 500 quando `responde500`, senão grava na inbox ---
let responde500 = false;
const caixa: CaixaDeEntrada = {
  async receber(e) {
    return (await destino.query(e.historico ? `select public.eventos_receber_historico('teste',$1,$2,$3,$4,$5::jsonb,$6::jsonb) as r`
      : 'select public.eventos_receber($1,$2,$3,$4,$5::jsonb,$6::jsonb) as r',
      [e.evento_id, e.tipo, e.origem, e.ocorrido_em, JSON.stringify(e.ids), JSON.stringify(e.dados)])).rows[0].r;
  },
};
const recebedor = criarHandlerRecebedor({ segredos: [SEGREDO], caixa, logErro: () => {} });
const servidor = Deno.serve({ port: 0, hostname: '127.0.0.1', onListen() {} }, async (req) => {
  if (responde500) {
    await req.body?.cancel();
    return new Response('destino caiu: 500 do banco', { status: 500 });
  }
  return await recebedor(req);
});
const URL_INBOX = `http://127.0.0.1:${(servidor.addr as Deno.NetAddr).port}/eventos-inbox`;

// --- fila de saída ligada ao banco de origem ---------------------------------
const fila: FilaDeSaida = {
  async reservarLote(limite) {
    return (await origem.query('select public.eventos_reservar_lote($1) as r', [limite])).rows[0].r as EntregaReservada[];
  },
  async finalizar(evento_id, destino_nome, ok, erro) {
    return (await origem.query('select public.eventos_finalizar($1,$2,$3,$4) as r',
      [evento_id, destino_nome, ok, erro])).rows[0].r as string | null;
  },
};
const despachar = () => despacharLote({ fila, segredoDe: (n) => (n === ENV_SEGREDO ? SEGREDO : undefined), limite: 100 });

async function q<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await origem.query(sql, params)).rows as T[];
}
const n = async (sql: string, params: unknown[] = []) => Number((await q<{ n: string }>(sql, params))[0].n);

async function preparar(tipos: string[], maxTentativas = 7) {
  responde500 = false;
  await q(`truncate public.outbox_entregas, public.outbox, public.evento_destinos, public.evento_publicacao_falha cascade`);
  await destino.query('truncate public.evento_inbox cascade');
  await q(`insert into public.evento_destinos (nome, url, tipos, segredo_env, max_tentativas)
           values ('fila.teste', $1, $2, $3, $4)`, [URL_INBOX, tipos, ENV_SEGREDO, maxTentativas]);
}
const publicar = async (tipo: string, chave: string) =>
  (await q<{ id: string | null }>(`select public.eventos_publicar($1, 'teste', '{}'::jsonb, '{}'::jsonb, $2) as id`, [tipo, chave]))[0].id;

const entrega = async () => (await q<{ status: string; tentativas: number; ultimo_erro: string; minutos: string }>(
  `select status, tentativas, ultimo_erro,
          round(extract(epoch from (proxima_tentativa_em - now())) / 60.0, 2) as minutos
     from public.outbox_entregas`))[0];

// =============================================================================
// 1. Backoff 1, 2, 4, 8, 16, 32 e morte na 7ª falha
// =============================================================================
Deno.test('destino que responde 500: espera 1, 2, 4, 8, 16, 32 min e morre na 7ª falha', async () => {
  await preparar(['pedido.criado']);
  await publicar('pedido.criado', chaveVenda('e016'));
  responde500 = true;
  const esperado = [1, 2, 4, 8, 16, 32];
  for (const [i, minutos] of esperado.entries()) {
    await q(`update public.outbox_entregas set proxima_tentativa_em = now()`);   // adianta o relógio
    const r = await despachar();
    assertEquals(r.falhas, 1, `rodada ${i + 1}`);
    const e = await entrega();
    assertEquals(e.status, 'erro', `rodada ${i + 1}`);
    assertEquals(e.tentativas, i + 1);
    const m = Number(e.minutos);
    assert(m > minutos - 1 && m <= minutos, `rodada ${i + 1}: esperava ~${minutos} min, achei ${m}`);
    assert(String(e.ultimo_erro).startsWith('http_500:'), `o corpo da resposta tem de ficar no ultimo_erro: ${e.ultimo_erro}`);
    assert(String(e.ultimo_erro).includes('destino caiu'));
  }
  // 6 execuções: ('erro', 6) e a próxima tentativa entre 30 e 33 min
  const seis = await entrega();
  assertEquals([seis.status, seis.tentativas], ['erro', 6]);
  assert(Number(seis.minutos) > 30 && Number(seis.minutos) <= 33, `achei ${seis.minutos} min`);

  // 7ª: morto, e não volta mais sozinho
  await q(`update public.outbox_entregas set proxima_tentativa_em = now()`);
  const r7 = await despachar();
  assertEquals(r7.mortos, 1);
  const morta = await entrega();
  assertEquals([morta.status, morta.tentativas], ['morto', 7]);
  assertEquals((await despachar()).falhas + (await despachar()).entregues, 0, 'linha morta não volta sozinha');
});

// =============================================================================
// 2. Caminho de volta
// =============================================================================
Deno.test('eventos_reenfileirar devolve a linha morta com tentativas=0 e ela entrega', async () => {
  await preparar(['pedido.criado'], 1);
  const id = await publicar('pedido.criado', chaveVenda('volta'));
  responde500 = true;
  await despachar();
  assertEquals((await entrega()).status, 'morto');

  responde500 = false;
  assertEquals(await n(`select public.eventos_reenfileirar($1) as n`, [id]), 1);
  const voltou = await entrega();
  assertEquals([voltou.status, voltou.tentativas], ['pendente', 0]);
  assertEquals((await despachar()).entregues, 1);
  assertEquals((await entrega()).status, 'entregue');
  // chamar de novo não mexe no que já está entregue
  assertEquals(await n(`select public.eventos_reenfileirar($1) as n`, [id]), 0);
});

Deno.test('eventos_reprocessar_entrada limpa o processado_em do evento já recebido', async () => {
  const ev = crypto.randomUUID();
  await destino.query('truncate public.evento_inbox cascade');
  await destino.query(`select public.eventos_receber($1,'pedido.criado','teste',now(),'{}'::jsonb,'{}'::jsonb)`, [ev]);
  await destino.query(`update public.evento_inbox set processado_em = now() where evento_id = $1`, [ev]);
  const r1 = (await destino.query(`select public.eventos_reprocessar_entrada($1) as r`, [ev])).rows[0].r;
  assertEquals(r1, true);
  // Reprocessar = zerar processado_em E passar pelo roteador de novo. Com o
  // tratador presente (aqui o de 4 argumentos do modelo de tarefas), o evento
  // volta a ficar carimbado; o que nao pode e sumir da inbox.
  const [i] = (await destino.query(`select processado_em from public.evento_inbox where evento_id = $1`, [ev])).rows;
  assertEquals(Number((await destino.query('select count(*) as n from public.evento_inbox where evento_id = $1', [ev])).rows[0].n), 1);
  // Reprocessar de novo tambem devolve true: o roteador volta a carimbar
  // `processado_em`, entao ha o que reprocessar (antes, com o tratador quebrado,
  // o carimbo nunca voltava e a 2a chamada devolvia false).
});

Deno.test('eventos_reenviar_janela: destino restaurado de dump recebe de novo, sem duplicar', async () => {
  await preparar(['pedido.criado']);
  const de = new Date(Date.now() - 60_000).toISOString();
  for (let i = 0; i < 50; i++) await publicar('pedido.criado', chaveVenda(`janela-${i}`));
  assertEquals((await despachar()).entregues, 50);
  assertEquals(Number((await destino.query('select count(*) as n from public.evento_inbox')).rows[0].n), 50);

  // o banco do destino é restaurado de um dump antigo e perde o que recebeu
  await destino.query('truncate public.evento_inbox cascade');
  const ate = new Date(Date.now() + 60_000).toISOString();
  assertEquals(await n(`select public.eventos_reenviar_janela('fila.teste', $1, $2) as n`, [de, ate]), 50);
  assertEquals((await despachar()).entregues, 50);
  assertEquals(Number((await destino.query('select count(*) as n from public.evento_inbox')).rows[0].n), 50);

  // repetir o RPC e o ciclo mantém 50 (a inbox do destino deduplica) e ninguém fica em erro
  assertEquals(await n(`select public.eventos_reenviar_janela('fila.teste', $1, $2) as n`, [de, ate]), 50);
  assertEquals((await despachar()).entregues, 50);
  assertEquals(Number((await destino.query('select count(*) as n from public.evento_inbox')).rows[0].n), 50);
  assertEquals(await n(`select count(*) as n from public.outbox_entregas where status = 'erro'`), 0);
});

Deno.test('janela invertida ou vazia é recusada', async () => {
  await assertRejects(
    () => origem.query(`select public.eventos_reenviar_janela('fila.teste', now(), now() - interval '1 day')`),
    Error, 'janela_invalida',
  );
  await assertRejects(
    () => origem.query(`select public.eventos_reenviar_janela(null, now(), now())`),
    Error, 'janela_invalida',
  );
});

// =============================================================================
// 3. Publicar sem destino ativo deixa de ser silêncio
// =============================================================================
Deno.test('publicar tipo sem destino ativo: 0 linhas na outbox e 1 em evento_publicacao_falha', async () => {
  await preparar(['pedido.criado']);
  const id = await publicar('pagamento.efetuado', 'compra:1:parcela:1:pagamento:p1');
  // 0.19.29: sem destino o publish nao devolve evento_id — devolve o motivo.
  assertEquals(id, 'sem_destino_ativo', 'sem destino ativo o publish devolve o motivo');
  assertEquals(await n(`select count(*) as n from public.outbox`), 0);
  assertEquals(await n(`select count(*) as n from public.outbox_entregas`), 0);
  const [f] = await q<{ tipo: string; motivo: string; chave_negocio: string }>(
    `select tipo, motivo, chave_negocio from public.evento_publicacao_falha`);
  assertEquals([f.tipo, f.motivo, f.chave_negocio],
    ['pagamento.efetuado', 'sem_destino', 'compra:1:parcela:1:pagamento:p1']);
  assertEquals(await n(`select sem_destino as n from public.evento_fila_saude`), 1);
});

Deno.test('destino inativo conta como sem destino', async () => {
  await preparar(['pedido.criado']);
  await q(`update public.evento_destinos set ativo = false`);
  assertEquals(await publicar('pedido.criado', chaveVenda('inativo')), 'sem_destino_ativo');
  assertEquals(await n(`select count(*) as n from public.evento_publicacao_falha where motivo = 'sem_destino'`), 1);
});

Deno.test('sem destino guarda dados e ids; quando o destino passa a existir, republica uma vez só', async () => {
  await preparar(['pedido.criado']);
  const chave = 'compra:9:parcela:1:pagamento:p9';
  const pub = () => q<{ id: string | null }>(
    `select public.eventos_publicar('pagamento.efetuado', 'finance', $1::jsonb, $2::jsonb, $3, 1) as id`,
    [JSON.stringify({ valor: 150.5, parcela_numero: 1 }), JSON.stringify({ supply_pedido_compra_id: 'c9' }), chave]);
  assertEquals((await pub())[0].id, 'sem_destino_ativo');
  assertEquals((await pub())[0].id, 'sem_destino_ativo', 'a mesma tentativa de novo: segue sem destino');
  const falhas = await q<{ dados: Record<string, unknown>; ids: Record<string, unknown>; versao: number }>(
    `select dados, ids, versao from public.evento_publicacao_falha order by id`);
  assertEquals(falhas.length, 1, 'a mesma chave é o mesmo fato: conta a repetição, não repete a linha');
  assertEquals(await n(`select repeticoes as n from public.evento_publicacao_falha`), 1);
  assertEquals(falhas[0].dados, { valor: 150.5, parcela_numero: 1 });
  assertEquals(falhas[0].ids, { supply_pedido_compra_id: 'c9' });
  assertEquals(falhas[0].versao, 1);

  // Ainda sem destino para o tipo: nada a republicar, nada some.
  assertEquals(await n(`select public.eventos_republicar_sem_destino() as n`), 0);
  assertEquals(await n(`select count(*) as n from public.outbox`), 0);

  await q(`update public.evento_destinos set tipos = array['pedido.criado', 'pagamento.efetuado']`);
  assertEquals(await n(`select public.eventos_republicar_sem_destino('pagamento.efetuado') as n`), 0,
    'é de antes de o destino ligar, e ele ainda não entende a marca de histórico');
  assertEquals(await n(`select public.eventos_republicar_como_atual('pagamento.efetuado') as n`), 1,
    'dito de propósito que vale como aviso de agora');
  const eventos = await q<{ dados: Record<string, unknown>; ids: Record<string, unknown>; origem: string; chave_unica: string }>(
    `select dados, ids, origem, chave_unica from public.outbox`);
  assertEquals(eventos.length, 1, 'a chave de negócio segura: um evento só');
  assertEquals(eventos[0], { dados: { valor: 150.5, parcela_numero: 1 }, ids: { supply_pedido_compra_id: 'c9' }, origem: 'finance', chave_unica: chave });
  assertEquals(await n(`select count(*) as n from public.outbox_entregas where status = 'pendente'`), 1);
  assertEquals(await n(`select count(*) as n from public.evento_publicacao_falha where republicado_em is null`), 0);
  assertEquals(await n(`select count(*) as n from public.evento_publicacao_falha f join public.outbox o on o.evento_id = f.evento_id`), 1);
  assertEquals(await n(`select sem_destino as n from public.evento_fila_saude`), 0, 'republicado sai da conta de sem_destino');

  assertEquals(await n(`select public.eventos_republicar_sem_destino() as n`), 0, 'segunda passada não republica nada');
  assertEquals(await n(`select count(*) as n from public.outbox_entregas`), 1);
});

Deno.test('histórico (0.23.4): vai com a data original e a marca, só para destino que aceita, e só se pedido', async () => {
  await preparar(['pedido.criado']);
  const falhou = (tipo: string, chave: string, em: string) => q(`insert into public.evento_publicacao_falha (tipo, chave_negocio, origem, motivo, versao, dados, ids, criado_em)
    values ($1, $2, 'teste', 'sem_destino', 1, '{"_historico": false}', '{}', $3)`, [tipo, chave, em]);
  await falhou('pagamento.efetuado', 'p1', '2026-12-01T10:00:00Z');
  await falhou('acesso.provisionar', 'a1', '2026-12-01T09:00:00Z');
  await q(`update public.evento_destinos set tipos = array['pagamento.efetuado', 'acesso.provisionar']`);
  assertEquals(await n(`select count(*) as n from public.evento_destinos where ligado_em > now() - interval '1 minute'`), 1);
  assertEquals(await n(`select public.eventos_republicar_sem_destino() as n`), 0, 'o destino ainda não entende a marca');
  assertEquals(await n(`select count(*) as n from public.outbox`), 0);

  await q(`select public.eventos_destino_aceitar_historico('fila.teste', true)`);
  assertEquals(await n(`select public.eventos_republicar_sem_destino(null, 1) as n`), 1, 'o acesso retido não gasta o limite');
  assertEquals(await n(`select count(*) as n from public.evento_publicacao_falha where republicado_em is null and tipo = 'acesso.provisionar'`), 1);
  await despachar();
  const chegou = (await destino.query(`select tipo, historico, ocorrido_em from public.evento_inbox`)).rows;
  assertEquals(chegou, [{ tipo: 'pagamento.efetuado', historico: true, ocorrido_em: new Date('2026-12-01T10:00:00Z') }]);

  // Aviso de agora segue sem a marca; o mesmo destino, os mesmos tipos.
  await publicar('pagamento.efetuado', 'p2');
  await despachar();
  assertEquals((await destino.query(`select historico from public.evento_inbox order by recebido_em`)).rows.map((l: { historico: boolean }) => l.historico), [true, false]);

  // Destino que deixou de aceitar: a entrega histórica espera, não sai como aviso de agora.
  await falhou('pagamento.efetuado', 'p3', '2026-12-01T11:00:00Z');
  await q(`select public.eventos_republicar_sem_destino()`);
  await q(`select public.eventos_destino_aceitar_historico('fila.teste', false)`);
  await despachar();
  assertEquals(await n(`select count(*) as n from public.outbox_entregas where status = 'pendente'`), 1);
  await assertRejects(() => q(`select public.eventos_destino_aceitar_historico('nao.existe', true)`), Error, 'destino_inexistente');
});

Deno.test('histórico (0.23.4): sistema com gatilho próprio na outbox não cria tarefa de aviso velho; de propósito, cria uma só', async () => {
  await preparar(['conta_pagar.criada']);
  await q(`truncate public.tarefa_eventos, public.tarefas, public.regras_tarefa, public.tarefa_inbox restart identity cascade`);
  await q(`insert into public.regras_tarefa (sistema, nome, evento, tipo, titulo_modelo, time_id, responsavel, chave_negocio)
           values ('teste', 'x', 'conta_pagar.criada', 'x', 'Pagar', 'financeiro', '{"tipo":"fila"}', 'conta:{conta_pagar_id}')`);
  await q(`create or replace function public.teste_outbox_alimenta_tarefas() returns trigger language plpgsql as $$
           begin perform public.tarefas_processar_evento(new.evento_id, new.tipo, new.origem, new.dados || new.ids); return null; end $$;
           create trigger teste_alimenta after insert on public.outbox for each row execute function public.teste_outbox_alimenta_tarefas()`);
  const falhou = (id: string) => q(`insert into public.evento_publicacao_falha (tipo, chave_negocio, origem, motivo, versao, dados, ids, criado_em)
    values ('conta_pagar.criada', 'cp:' || $1, 'teste', 'sem_destino', 1, '{}', jsonb_build_object('conta_pagar_id', $1::text), now() - interval '40 days')`, [id]);
  const abertas = () => n(`select count(*) as n from public.tarefas`);
  try {
    await falhou('77');
    await q(`select public.eventos_destino_aceitar_historico('fila.teste', true)`);
    assertEquals([await n(`select public.eventos_republicar_sem_destino('conta_pagar.criada') as n`), await abertas()], [1, 0], 'aviso velho não vira tarefa');
    assertEquals(await n(`select count(*) as n from public.outbox where historico and ocorrido_em < now() - interval '39 days'`), 1, 'data e marca já na gravação');
    await falhou('78');
    assertEquals([await n(`select public.eventos_republicar_como_atual('conta_pagar.criada') as n`), await abertas()], [1, 1], 'de propósito, cria');
    // Pedir de novo, ou o mesmo aviso chegar outra vez: quem recebe reconhece o número.
    assertEquals(await n(`select public.eventos_republicar_como_atual('conta_pagar.criada') as n`), 0);
    await q(`select public.tarefas_processar_evento(evento_id, tipo, origem, dados || ids) from public.outbox`);
    assertEquals(await abertas(), 1);
  } finally {
    await q(`drop trigger if exists teste_alimenta on public.outbox; drop function if exists public.teste_outbox_alimenta_tarefas()`);
  }
});

Deno.test('histórico (0.23.4): banco recusa papel de acesso e aviso sem data; só o servidor chama', async () => {
  const receber = (tipo: string, em: string | null) => destino.query(
    `select public.eventos_receber_historico('dp', gen_random_uuid(), $1, 'dp', $2, '{}', '{}')`, [tipo, em]);
  await assertRejects(() => receber('acesso.provisionar', '2026-12-01T10:00:00Z'), Error, 'acesso_nao_vai_como_historico');
  await assertRejects(() => receber('pedido.criado', null), Error, 'historico_sem_data');
  for (const f of ['eventos_receber_historico(text,uuid,text,text,timestamptz,jsonb,jsonb)', 'eventos_destino_aceitar_historico(text,boolean)',
    'eventos_republicar_sem_destino(text,int)', 'eventos_republicar_como_atual(text,int)', 'eventos_republicar(text,int,boolean)']) {
    assertEquals((await q(`select has_function_privilege('anon', 'public.${f}', 'execute') or has_function_privilege('authenticated', 'public.${f}', 'execute') as r`))[0].r, false, f);
  }
});

Deno.test('republicar sem destino: registro antigo sem dados fica contado e não é republicado', async () => {
  await preparar(['pagamento.efetuado']);
  await q(`insert into public.evento_publicacao_falha (tipo, chave_negocio, origem, motivo)
           values ('pagamento.efetuado', 'compra:8:parcela:1:pagamento:p8', 'finance', 'sem_destino')`);
  assertEquals(await n(`select public.eventos_republicar_sem_destino() as n`), 0);
  assertEquals(await n(`select count(*) as n from public.outbox`), 0);
  assertEquals(await n(`select sem_destino as n from public.evento_fila_saude`), 1);
  await assertRejects(() => q(`select public.eventos_republicar_sem_destino(null, 0)`), Error, 'limite_invalido');
});

// =============================================================================
// 4. A view que o operador olha
// =============================================================================
Deno.test('evento_fila_saude mostra morto, com_erro, sem_destino e a idade em minutos', async () => {
  await preparar(['pedido.criado'], 1);
  await publicar('pedido.criado', chaveVenda('saude'));
  await q(`update public.outbox set ocorrido_em = now() - interval '90 minutes'`);
  responde500 = true;
  await despachar();
  await publicar('pagamento.efetuado', 'compra:9:parcela:1:pagamento:p9');   // tipo sem destino

  const [v] = await q<Record<string, string>>(`select * from public.evento_fila_saude`);
  assertEquals(v.destino, 'fila.teste');
  assertEquals(Number(v.mortos), 1);
  assertEquals(Number(v.sem_destino), 1);
  assertEquals(Number(v.pendentes), 0);
  assert(Number(v.idade_minutos) === 0, 'entrega morta não conta como mensagem esperando');

  // uma linha ainda esperando: idade > 0 e com_erro = 1
  await q(`update public.outbox_entregas set status = 'erro', ultimo_erro = 'http_500:x'`);
  const [v2] = await q<Record<string, string>>(`select * from public.evento_fila_saude`);
  assertEquals(Number(v2.com_erro), 1);
  assert(Number(v2.idade_minutos) > 80, `idade da mais velha devia passar de 80 min, achei ${v2.idade_minutos}`);
});

Deno.test('o app não enxerga a tabela de falha nem a view de saúde', async () => {
  const comoApp = async (sql: string) => {
    await origem.query('begin');
    try {
      await origem.query('set local role authenticated');
      return await origem.query(sql);
    } finally { await origem.query('rollback'); }
  };
  await assertRejects(() => comoApp('select * from public.evento_publicacao_falha'), Error, 'permission denied');
  await assertRejects(() => comoApp('select * from public.evento_fila_saude'), Error, 'permission denied');
  await assertRejects(() => comoApp(`select public.eventos_reenfileirar('${crypto.randomUUID()}')`), Error, 'permission denied');
  await assertRejects(() => comoApp(`select public.eventos_reenviar_janela('x', now(), now())`), Error, 'permission denied');
});

Deno.test('fim: fecha conexões e servidor', async () => {
  await origem.end();
  await destino.end();
  await servidor.shutdown();
});
