/**
 * Kit de eventos (RB-004) entre DOIS projetos: dois Postgres descartáveis
 * (origem e destino) e o recebedor do destino servido por HTTP de verdade.
 *
 *   scripts/testar-banco.sh   # sobe os contêineres, aplica sql/ e roda isto
 */
import pg from 'npm:pg@8.13.1';
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { cabecalhosAssinados } from '../_shared/promo-tarefas/assinatura.ts';
import { travaDoErro, type BancoTarefas, type ResultadoDoEvento } from '../_shared/promo-tarefas/banco.ts';
import { criarHandlerInbox } from '../_shared/promo-tarefas/inbox.ts';
import {
  criarHandlerDespachante,
  criarHandlerRecebedor,
  despacharLote,
  type CaixaDeEntrada,
  type EntregaReservada,
  type FilaDeSaida,
} from '../_shared/promo-tarefas/eventos.ts';

const URL_ORIGEM = Deno.env.get('PROMO_EVENTOS_TESTE_DB_ORIGEM');
const URL_DESTINO = Deno.env.get('PROMO_TAREFAS_TESTE_DB');
for (const u of [URL_ORIGEM, URL_DESTINO]) {
  if (!u || !/127\.0\.0\.1|localhost/.test(u)) throw new Error('bancos de teste precisam ser os Postgres descartáveis locais (scripts/testar-banco.sh)');
}
const origem = new pg.Client({ connectionString: URL_ORIGEM });
const destino = new pg.Client({ connectionString: URL_DESTINO });
await origem.connect();
await destino.connect();

const SEGREDO_FINANCE = 'segredo-finance';      // o Finance (destino) confere com este
const segredosDoSupply: Record<string, string> = { PROMO_EVENTOS_FINANCE: SEGREDO_FINANCE };
const segredoDe = (nome: string) => segredosDoSupply[nome];

// ---------------------------------------------------------------------------
// Destino (Finance): tarefas-inbox e eventos-inbox servidos por HTTP
// ---------------------------------------------------------------------------
const bancoDestino: BancoTarefas = {
  async processarEvento(e) {
    return (await destino.query('select public.tarefas_processar_evento($1,$2,$3,$4::jsonb) as r',
      [e.evento_id, e.tipo, e.origem, JSON.stringify(e.dados)])).rows[0].r as ResultadoDoEvento;
  },
  async listar() { return {}; },
  async atualizar() { return { ok: false, erro: travaDoErro(null) ?? 'nao_encontrada' }; },
};
const caixaDestino: CaixaDeEntrada = {
  async receber(e) {
    return (await destino.query(`select public.eventos_receber($1,$2,$3,$4,$5::jsonb,$6::jsonb) as r`,
      [e.evento_id, e.tipo, e.origem, e.ocorrido_em, JSON.stringify(e.ids), JSON.stringify(e.dados)])).rows[0].r;
  },
};
let tarefasForaDoAr = 0;   // quantas próximas chamadas ao tarefas-inbox respondem 503
let recebidasNoTarefasInbox = 0;
const tarefasInbox = criarHandlerInbox({ segredos: [SEGREDO_FINANCE], banco: bancoDestino, logErro: () => {} });
const eventosInbox = criarHandlerRecebedor({ segredos: [SEGREDO_FINANCE], caixa: caixaDestino, logErro: () => {} });
const servidor = Deno.serve({ port: 0, hostname: '127.0.0.1', onListen() {} }, (req) => {
  const caminho = new URL(req.url).pathname;
  if (caminho === '/tarefas-inbox') {
    recebidasNoTarefasInbox++;
    if (tarefasForaDoAr > 0) { tarefasForaDoAr--; return new Response('fora do ar', { status: 503 }); }
    return tarefasInbox(req);
  }
  if (caminho === '/eventos-inbox') return eventosInbox(req);
  return new Response('?', { status: 404 });
});
const BASE = `http://127.0.0.1:${servidor.addr.port}`;

// ---------------------------------------------------------------------------
// Origem (Supply): outbox
// ---------------------------------------------------------------------------
const filaOrigem: FilaDeSaida = {
  async reservarLote(limite) {
    return (await origem.query('select public.eventos_reservar_lote($1) as r', [limite])).rows[0].r as EntregaReservada[];
  },
  async finalizar(id, dest, ok, erro) {
    return (await origem.query('select public.eventos_finalizar($1,$2,$3,$4) as r', [id, dest, ok, erro])).rows[0].r;
  },
};
const despachar = () => despacharLote({ fila: filaOrigem, segredoDe, timeoutMs: 5_000 });

const COMPRA = '20000000-0000-4000-8000-0000000000aa';
const ANA = '00000000-0000-4000-8000-00000000000a';

async function preparar() {
  await origem.query('truncate public.outbox_entregas, public.outbox, public.evento_destinos, public.evento_inbox cascade');
  await destino.query(`truncate public.tarefa_eventos, public.tarefa_checklist, public.tarefas, public.regras_tarefa,
                       public.tarefa_inbox, public.evento_inbox restart identity cascade`);
  await origem.query(`insert into public.evento_destinos (nome, url, tipos, segredo_env) values
    ('finance.tarefas', $1, '{pagamento.solicitado,pagamento.efetuado}', 'PROMO_EVENTOS_FINANCE'),
    ('finance.geral',   $2, '{*}',                                       'PROMO_EVENTOS_FINANCE')`,
    [`${BASE}/tarefas-inbox`, `${BASE}/eventos-inbox`]);
  await destino.query(`insert into public.regras_tarefa (sistema, nome, evento, tipo, titulo_modelo, time_id, responsavel,
      chave_negocio, conclusao, evento_conclusao)
    values ('finance', 'R-01', 'pagamento.solicitado', 'pagar_fornecedor', 'Pagar OC {supply_pedido_compra_id} parcela {parcela}',
      'financeiro', $1::jsonb, '{supply_pedido_compra_id}:{parcela}', 'por_evento', 'pagamento.efetuado')`,
    [JSON.stringify({ tipo: 'fixo', colaborador_id: ANA })]);
  tarefasForaDoAr = 0;
  recebidasNoTarefasInbox = 0;
}

const publicar = async (tipo: string, chave: string) => (await origem.query(
  `select public.eventos_publicar($1, 'supply', $2::jsonb, $3::jsonb, $4) as id`,
  [tipo, JSON.stringify({ parcela: 1, valor: 4800 }), JSON.stringify({ supply_pedido_compra_id: COMPRA }), chave],
)).rows[0].id as string;

const entrega = async (destinoNome: string) => (await origem.query(
  `select status, tentativas, ultimo_erro, proxima_tentativa_em > now() as esperando
     from public.outbox_entregas where destino = $1`, [destinoNome])).rows[0];

const tarefasNoDestino = async () => Number((await destino.query('select count(*) as n from public.tarefas')).rows[0].n);

// =============================================================================
Deno.test('evento gravado na outbox chega ao recebedor do outro projeto, com retentativa e sem duplicar', async () => {
  await preparar();
  const id1 = await publicar('pagamento.solicitado', `compra:${COMPRA}:1:solicitado`);
  const id2 = await publicar('pagamento.solicitado', `compra:${COMPRA}:1:solicitado`); // mesmo fato, 2º clique
  assertEquals(id1, id2);
  assertEquals(Number((await origem.query('select count(*) as n from public.outbox')).rows[0].n), 1);
  assertEquals(Number((await origem.query('select count(*) as n from public.outbox_entregas')).rows[0].n), 2);

  // 1ª rodada: tarefas-inbox fora do ar → volta para a fila com espera; o outro destino recebe
  tarefasForaDoAr = 1;
  const r1 = await despachar();
  assertEquals(r1.entregues, 1);
  assertEquals(r1.falhas, 1);
  const pend = await entrega('finance.tarefas');
  assertEquals(pend.status, 'erro');
  assertEquals(pend.tentativas, 1);
  // o corpo da resposta do destino entra no ultimo_erro (E016)
  assertEquals(pend.ultimo_erro, 'http_503:fora do ar');
  assertEquals(pend.esperando, true);
  // A rota generica (`finance.geral`) recebeu e, desde a 0.19.30, processa o
  // evento na propria transacao de `eventos_receber`. A tarefa nasce por ela;
  // a trava 2 (`chave_idempotencia`) garante que a rota `finance.tarefas`
  // entregue depois nao cria uma segunda.
  assertEquals(await tarefasNoDestino(), 1);

  // antes do tempo de espera, nada sai de novo
  assertEquals((await despachar()).detalhes.length, 0);

  // chegou a hora: entrega e cria a tarefa no destino
  await origem.query(`update public.outbox_entregas set proxima_tentativa_em = now() where destino = 'finance.tarefas'`);
  const r2 = await despachar();
  assertEquals(r2.entregues, 1);
  assertEquals((await entrega('finance.tarefas')).status, 'entregue');
  assertEquals(await tarefasNoDestino(), 1);
  const [t] = (await destino.query('select titulo from public.tarefas')).rows;
  assertEquals(t.titulo, `Pagar OC ${COMPRA} parcela 1`); // id universal chegou à regra

  // despachante caiu depois de enviar e antes de finalizar: a reserva expira e o evento sai DE NOVO
  await origem.query(`update public.outbox_entregas set status = 'enviando', reservado_em = now() - interval '10 minutes'
                       where destino = 'finance.tarefas'`);
  const r3 = await despachar();
  assertEquals(r3.entregues, 1);
  assertEquals(await tarefasNoDestino(), 1);                       // o destino reconhece o repetido
  assertEquals(recebidasNoTarefasInbox, 3);
  assertEquals(Number((await destino.query('select count(*) as n from public.evento_inbox')).rows[0].n), 1);
});

Deno.test('pagamento.efetuado publicado depois fecha a tarefa no destino', async () => {
  await preparar();
  await publicar('pagamento.solicitado', 'a');
  await despachar();
  await publicar('pagamento.efetuado', 'b');
  await despachar();
  const [t] = (await destino.query('select status from public.tarefas')).rows;
  assertEquals(t.status, 'done');
});

Deno.test('evento sem assinatura é recusado (401) e não grava nada', async () => {
  await preparar();
  const corpo = JSON.stringify({ evento_id: crypto.randomUUID(), tipo: 'pagamento.solicitado', ids: {}, dados: {} });
  const sem = await fetch(`${BASE}/eventos-inbox`, { method: 'POST', body: corpo, headers: { 'content-type': 'application/json' } });
  assertEquals(sem.status, 401);
  await sem.body?.cancel();
  const semTarefa = await fetch(`${BASE}/tarefas-inbox`, { method: 'POST', body: corpo });
  assertEquals(semTarefa.status, 401);
  await semTarefa.body?.cancel();
  const errado = await fetch(`${BASE}/eventos-inbox`, { method: 'POST', body: corpo, headers: await cabecalhosAssinados('outro', corpo) });
  assertEquals(errado.status, 401);
  await errado.body?.cancel();
  assertEquals(Number((await destino.query('select count(*) as n from public.evento_inbox')).rows[0].n), 0);
  assertEquals(await tarefasNoDestino(), 0);
});

Deno.test('segredo trocado de um lado só: o destino recusa e a entrega volta para a fila', async () => {
  await preparar();
  segredosDoSupply.PROMO_EVENTOS_FINANCE = 'segredo-velho';
  try {
    await publicar('pagamento.solicitado', 'c');
    const r = await despachar();
    assertEquals(r.entregues, 0);
    assertEquals((await entrega('finance.tarefas')).ultimo_erro, 'http_401:{"erro":"assinatura_invalida"}');
  } finally {
    segredosDoSupply.PROMO_EVENTOS_FINANCE = SEGREDO_FINANCE;
  }
});

Deno.test('sem segredo configurado para o destino: não envia e registra o motivo', async () => {
  await preparar();
  await origem.query(`update public.evento_destinos set segredo_env = 'PROMO_EVENTOS_INEXISTENTE'`);
  await publicar('pagamento.solicitado', 'd');
  const r = await despachar();
  assertEquals(r.entregues, 0);
  assertEquals((await entrega('finance.tarefas')).ultimo_erro, 'sem_segredo:PROMO_EVENTOS_INEXISTENTE');
  assertEquals(recebidasNoTarefasInbox, 0);
});

Deno.test('destino que nunca responde vira "morto" no máximo de tentativas', async () => {
  await preparar();
  await origem.query(`update public.evento_destinos set url = 'http://127.0.0.1:9/nada', max_tentativas = 2 where nome = 'finance.tarefas'`);
  await publicar('pagamento.solicitado', 'e');
  await despachar();
  await origem.query(`update public.outbox_entregas set proxima_tentativa_em = now()`);
  const r = await despachar();
  assertEquals(r.mortos, 1);
  const e = await entrega('finance.tarefas');
  assertEquals(e.status, 'morto');
  assertEquals(e.tentativas, 2);
  assert(String(e.ultimo_erro).startsWith('rede:'));
});

Deno.test('só destino que assina o tipo recebe; destino inativo não recebe', async () => {
  await preparar();
  await origem.query(`update public.evento_destinos set ativo = false where nome = 'finance.geral'`);
  await publicar('compra.emitida', 'f');   // finance.tarefas não assina, finance.geral está inativo
  assertEquals(Number((await origem.query('select count(*) as n from public.outbox_entregas')).rows[0].n), 0);
});

Deno.test('o app não lê a fila nem publica direto; destino só com segredo do kit', async () => {
  await preparar();
  const comoApp = async (sql: string) => {
    await origem.query('begin');
    try {
      await origem.query('set local role authenticated');
      return await origem.query(sql);
    } finally {
      await origem.query('rollback');
    }
  };
  await assertRejects(() => comoApp('select * from public.outbox'), Error, 'permission denied');
  // Publicar é do próprio barramento: o app publica por função `security definer`
  // (o robô do tarefas, por exemplo), nunca direto — nem pela tabela, nem pela função,
  // com ou sem chave de negócio.
  await assertRejects(() => comoApp(`select public.eventos_publicar('x.y', 'app')`), Error, 'permission denied');
  await assertRejects(
    () => comoApp(`select public.eventos_publicar('x.y', 'app', '{}'::jsonb, '{}'::jsonb, 'app:1')`),
    Error, 'permission denied');
  // ...e a função definer do sistema, chamada por quem usa o app, publica.
  await origem.query(`
    create or replace function public.teste_publica_por_definer() returns text
    language sql security definer set search_path = '' as
    $$ select public.eventos_publicar('x.y', 'app', '{}'::jsonb, '{}'::jsonb, 'app:definer:1') $$`);
  await origem.query('grant execute on function public.teste_publica_por_definer() to authenticated');
  try {
    const r = await comoApp('select public.teste_publica_por_definer() as r');
    assertEquals(typeof r.rows[0].r, 'string');
  } finally {
    await origem.query('drop function public.teste_publica_por_definer()');
  }
  await assertRejects(() => comoApp('select public.eventos_reservar_lote(10)'), Error, 'permission denied');
  await assertRejects(
    () => origem.query(`insert into public.evento_destinos (nome, url, segredo_env) values ('x', 'http://x', 'SUPABASE_SERVICE_ROLE_KEY')`),
    Error, 'violates check constraint');
});

Deno.test('despachante: sem x-cron-secret certo → 401; sem segredo configurado → 500', async () => {
  const h = criarHandlerDespachante({ segredoCron: 'cron', fila: filaOrigem, segredoDe, logErro: () => {} });
  assertEquals((await h(new Request('http://x', { method: 'POST' }))).status, 401);
  assertEquals((await h(new Request('http://x', { method: 'POST', headers: { 'x-cron-secret': 'errado' } }))).status, 401);
  const semSegredo = criarHandlerDespachante({ segredoCron: undefined, fila: filaOrigem, segredoDe });
  assertEquals((await semSegredo(new Request('http://x', { method: 'POST', headers: { 'x-cron-secret': '' } }))).status, 500);
  await preparar();
  const ok = await h(new Request('http://x', { method: 'POST', headers: { 'x-cron-secret': 'cron' } }));
  assertEquals(ok.status, 200);
  assertEquals((await ok.json()).entregues, 0);
});

Deno.test('banco que vem de modelo antigo fica com UMA eventos_receber, e a chamada de 6 nomes cai na nova', async () => {
  // Estado de quem adotou o kit antes da 0.19.30: a função de 6 argumentos existe.
  // (Supply em produção, 24/12/2026: as duas assinaturas lado a lado.)
  await destino.query(`
    create or replace function public.eventos_receber(
      p_evento_id uuid, p_tipo text, p_origem text, p_ocorrido_em timestamptz, p_ids jsonb, p_dados jsonb
    ) returns boolean language sql as $$ select false $$`);
  const assinaturas = async () => (await destino.query(
    `select pronargs from pg_proc where pronamespace = 'public'::regnamespace and proname = 'eventos_receber' order by 1`,
  )).rows.map((r: { pronargs: number }) => r.pronargs);
  assertEquals(await assinaturas(), [6, 7]);

  await destino.query(await Deno.readTextFile(new URL('../../sql/promo_eventos_modelo.sql', import.meta.url)));
  assertEquals(await assinaturas(), [7]);

  // Os 6 nomes que `criarCaixaSupabase` manda resolvem na função nova: o teste de
  // rota entra já processado (a antiga devolveria false e não gravaria nada).
  const id = crypto.randomUUID();
  const r = await destino.query(
    `select public.eventos_receber(p_evento_id => $1, p_tipo => 'kit.rota.teste', p_origem => 'supply',
       p_ocorrido_em => now(), p_ids => '{}'::jsonb, p_dados => '{"destino":"finance"}'::jsonb) as novo`, [id]);
  assertEquals(r.rows[0].novo, true);
  const linha = (await destino.query('select processado_em from public.evento_inbox where evento_id = $1', [id])).rows[0];
  assert(linha?.processado_em, 'teste de rota recebido tem de entrar processado');
});

Deno.test('tratador do sistema vira o padrão da inbox: falha dele não é carimbada como processada', async () => {
  // Finance (medido em 25/12/2026): regra própria de entrada + kit de tarefas no mesmo
  // banco. O tratador do kit não falha em tipo que desconhece e carimbava processado_em.
  await destino.query(`
    create or replace function public.eventos_tratador_do_sistema(p_evento_id uuid)
    returns jsonb language plpgsql security definer set search_path = '' as $$
    declare i public.evento_inbox%rowtype;
    begin
      select * into i from public.evento_inbox where evento_id = p_evento_id;
      if i.tipo = 'dominio.fato' then
        if coalesce(i.dados->>'valor', '') = '' then raise exception 'dominio.fato sem valor'; end if;
        return jsonb_build_object('dominio', true);
      end if;
      return public.tarefas_processar_evento(i.evento_id, i.tipo, i.origem, coalesce(i.ids, '{}'::jsonb) || coalesce(i.dados, '{}'::jsonb));
    end $$`);
  try {
    const receber = async (tipo: string, dados: unknown) => {
      const id = crypto.randomUUID();
      await destino.query(
        `select public.eventos_receber(p_evento_id => $1, p_tipo => $2, p_origem => 'supply',
           p_ocorrido_em => now(), p_ids => '{}'::jsonb, p_dados => $3::jsonb)`, [id, tipo, JSON.stringify(dados)]);
      return id;
    };
    const estado = async (id: string) => (await destino.query(
      `select i.processado_em is not null as processado,
              (select e.erro from public.evento_inbox_erros e where e.evento_id = i.evento_id and e.resolvido_em is null) as erro
         from public.evento_inbox i where i.evento_id = $1`, [id])).rows[0];

    const ruim = await receber('dominio.fato', {});
    assertEquals(await estado(ruim), { processado: false, erro: 'dominio.fato sem valor' });

    const bom = await receber('dominio.fato', { valor: '10' });
    assertEquals(await estado(bom), { processado: true, erro: null });

    // O que não é do domínio segue para o kit de tarefas pelo próprio tratador. Tipo que
    // ninguém usa não é erro nem processado: fica guardado com motivo (0.23.0).
    const outro = await receber('tipo.sem.regra', { x: 1 });
    assertEquals(await estado(outro), { processado: false, erro: null });
    assertEquals((await destino.query('select motivo from public.evento_inbox where evento_id = $1', [outro])).rows[0].motivo, 'sem_tratador');

    // Carga por fora do eventos_receber (gatilho) usa o mesmo tratador.
    const direto = crypto.randomUUID();
    await destino.query(
      `insert into public.evento_inbox (evento_id, tipo, origem, ocorrido_em, ids, dados)
       values ($1, 'dominio.fato', 'supply', now(), '{}'::jsonb, '{}'::jsonb)`, [direto]);
    assertEquals(await estado(direto), { processado: false, erro: 'dominio.fato sem valor' });

    // Corrigido o dado, o reprocessamento do kit resolve pelo tratador do sistema.
    await destino.query(`update public.evento_inbox set dados = '{"valor":"7"}'::jsonb where evento_id = $1`, [ruim]);
    await destino.query('select public.evento_inbox_processar($1, null)', [ruim]);
    assertEquals(await estado(ruim), { processado: true, erro: null });
  } finally {
    await destino.query('drop function if exists public.eventos_tratador_do_sistema(uuid)');
  }
});

Deno.test('adoção em banco antigo: tipo de retorno trocado, visão protegida e evento que falhou volta', async () => {
  // Finance (medido em 25/12/2026): eventos_reenfileirar devolvia text e as visões
  // tinham security_invoker; o modelo abortava no meio e zerava a opção da visão.
  const modelo = await Deno.readTextFile(new URL('../../sql/promo_eventos_modelo.sql', import.meta.url));
  await destino.query(`drop function public.eventos_reenfileirar(uuid, text)`);
  await destino.query(`create function public.eventos_reenfileirar(p_evento_id uuid, p_destino text default null)
    returns text language sql as $$ select 'antigo'::text $$`);
  await destino.query(modelo);
  const tipo = (await destino.query(
    `select prorettype::regtype::text as t from pg_proc where oid = 'public.eventos_reenfileirar(uuid,text)'::regprocedure`)).rows[0].t;
  assertEquals(tipo, 'integer');
  const app = (await destino.query(
    `select has_function_privilege('authenticated', 'public.eventos_reenfileirar(uuid,text)', 'execute') as p`)).rows[0].p;
  assertEquals(app, false);

  // As quatro visões seguem lendo com o direito de quem consulta, mesmo reaplicando.
  const visoes = async () => (await destino.query(
    `select c.relname from pg_class c
      where c.relnamespace = 'public'::regnamespace and c.relkind = 'v'
        and c.relname in ('evento_fila_saude','evento_fila_motivos','evento_rota_saude','evento_rota_entrada')
        and coalesce(c.reloptions, '{}') @> array['security_invoker=true'] order by 1`)).rows.map((r: { relname: string }) => r.relname);
  const quatro = ['evento_fila_motivos', 'evento_fila_saude', 'evento_rota_entrada', 'evento_rota_saude'];
  assertEquals(await visoes(), quatro);
  await destino.query(modelo);
  assertEquals(await visoes(), quatro);

  // Evento cujo tratador falhou (sem processado_em) volta pelo RPC do operador.
  await destino.query(`
    create or replace function public.eventos_tratador_do_sistema(p_evento_id uuid)
    returns jsonb language plpgsql security definer set search_path = '' as $$
    declare i public.evento_inbox%rowtype;
    begin
      select * into i from public.evento_inbox where evento_id = p_evento_id;
      if coalesce(i.dados->>'valor', '') = '' then raise exception 'sem valor'; end if;
      return jsonb_build_object('ok', true);
    end $$`);
  try {
    const id = crypto.randomUUID();
    await destino.query(
      `select public.eventos_receber(p_evento_id => $1, p_tipo => 'dominio.fato', p_origem => 'supply',
         p_ocorrido_em => now(), p_ids => '{}'::jsonb, p_dados => '{}'::jsonb)`, [id]);
    const estado = async () => (await destino.query(
      `select i.processado_em is not null as processado,
              (select count(*)::int from public.evento_inbox_erros e where e.evento_id = i.evento_id and e.resolvido_em is null) as erros
         from public.evento_inbox i where i.evento_id = $1`, [id])).rows[0];
    assertEquals(await estado(), { processado: false, erros: 1 });
    const rpc = async (ev: string) => (await destino.query(`select public.eventos_reprocessar_entrada($1) as r`, [ev])).rows[0].r;
    // Ainda quebrado: o RPC tenta, o erro continua aberto e nada é carimbado.
    assertEquals(await rpc(id), true);
    assertEquals(await estado(), { processado: false, erros: 1 });
    await destino.query(`update public.evento_inbox set dados = '{"valor":"7"}'::jsonb where evento_id = $1`, [id]);
    assertEquals(await rpc(id), true);
    assertEquals(await estado(), { processado: true, erros: 0 });
    // Evento que não está na inbox: nada a fazer.
    assertEquals(await rpc(crypto.randomUUID()), false);
  } finally {
    await destino.query('drop function if exists public.eventos_tratador_do_sistema(uuid)');
  }
});

Deno.test('contrato produzido se desliga sem apagar, com quem e quando; banco da 0.23.2 ganha a coluna já ligada', async () => {
  const q = async (sql: string, p: unknown[] = []) => (await destino.query(sql, p)).rows;
  const tipo = 'teste.contrato_ativo';
  try {
    await q(`insert into public.contratos_produzidos (tipo, versao, dono) values ($1, 1, 'Teste')`, [tipo]);   // como as versões antigas gravam
    const linha = async () => (await q(`select ativo, ativo_mudou_em is not null as quando, ativo_mudou_por as quem from public.contratos_produzidos where tipo = $1`, [tipo]))[0];
    assertEquals(await linha(), { ativo: true, quando: false, quem: null });
    assertEquals((await q(`select public.eventos_contrato_ativar($1, false, 'ana@exemplo.invalid') as r`, [tipo]))[0].r, false);
    assertEquals(await linha(), { ativo: false, quando: true, quem: 'ana@exemplo.invalid' });
    await q(`select public.eventos_contrato_ativar($1, false, 'bia@exemplo.invalid')`, [tipo]);   // já estava desligado
    assertEquals((await linha()).quem, 'ana@exemplo.invalid');
    await q(`select public.eventos_contrato_ativar($1, true, 'bia@exemplo.invalid')`, [tipo]);
    assertEquals(await linha(), { ativo: true, quando: true, quem: 'bia@exemplo.invalid' });
    for (const [args, erro] of [[`'nao.existe', false, 'x'`, 'contrato_inexistente'], [`'${tipo}', false, ' '`, 'quem_mudou_obrigatorio'], [`'${tipo}', null, 'x'`, 'parametro_invalido']]) {
      await assertRejects(() => q(`select public.eventos_contrato_ativar(${args})`), Error, erro);
    }
    assertEquals((await q(`select has_function_privilege('authenticated', 'public.eventos_contrato_ativar(text,boolean,text)', 'execute') as app`))[0].app, false);
  } finally {
    await q(`delete from public.contratos_produzidos where tipo = $1`, [tipo]);
  }
});

Deno.test({
  name: 'fim: fecha conexões e servidor',
  fn: async () => { await servidor.shutdown(); await origem.end(); await destino.end(); },
  sanitizeResources: false,
  sanitizeOps: false,
});
