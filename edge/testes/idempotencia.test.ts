/**
 * Teste de aceite da E015: idempotência por chave de NEGÓCIO no publish e
 * unicidade por destino, contra Postgres DESCARTÁVEL com sql/ aplicado.
 *
 *   scripts/testar-banco.sh
 *
 * O que está em jogo: o mesmo fato publicado 2× não pode virar duas contas a pagar
 * ou duas compras, e fato NOVO (arte reprovada que volta, pedido em três remessas,
 * pagamento estornado e refeito) não pode ser engolido pela idempotência.
 */
import pg from 'npm:pg@8.13.1';
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';
import {
  chaveOs,
  chavePagamento,
  chavePedidoRemessa,
  chaveVenda,
} from '../_shared/promo-tarefas/chaveNegocio.ts';

const URL_DB = Deno.env.get('PROMO_EVENTOS_TESTE_DB_ORIGEM');
if (!URL_DB || !/127\.0\.0\.1|localhost/.test(URL_DB)) {
  throw new Error('PROMO_EVENTOS_TESTE_DB_ORIGEM precisa apontar para o Postgres descartável local (scripts/testar-banco.sh)');
}
const db = new pg.Client({ connectionString: URL_DB });
await db.connect();

const PEDIDO = '7c9e1a44-0000-4000-8000-00000000d001';
const OC = '4471';

async function q<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query(sql, params)).rows as T[];
}
const n = async (sql: string, params: unknown[] = []) =>
  Number((await q<{ n: string }>(sql, params))[0].n);

/**
 * Zera a fila e cadastra UM destino ativo para cada tipo usado aqui. Sem destino
 * ativo o publish gera 0 entregas (e, depois da E016, erro 'sem_destino_ativo'):
 * a fixture tem de cadastrar o destino, senão o teste mede a coisa errada.
 */
async function preparar() {
  await q(`truncate public.outbox_entregas, public.outbox, public.evento_destinos, public.evento_inbox cascade`);
  await q(`insert into public.evento_destinos (nome, url, tipos, segredo_env) values
    ('destino.teste', 'http://127.0.0.1:9/inbox',
     array['pedido.criado','os.fechada','pedido.entregue','pagamento.efetuado'],
     'PROMO_EVENTOS_DESTINO_TESTE')`);
}
const publicar = async (tipo: string, chave: string, dados: Record<string, unknown> = {}) =>
  (await q<{ id: string }>(
    `select public.eventos_publicar($1, 'teste', $2::jsonb, '{}'::jsonb, $3) as id`,
    [tipo, JSON.stringify(dados), chave],
  ))[0].id;

// =============================================================================
// 1. O mesmo fato 2× é um evento só
// =============================================================================
Deno.test('publicar 2× com a mesma chave deixa 1 linha e devolve o mesmo evento_id', async () => {
  await preparar();
  const id1 = await publicar('pedido.criado', chaveVenda(OC));
  const id2 = await publicar('pedido.criado', chaveVenda(OC));
  assertEquals(id1, id2);
  assertEquals(await n('select count(*) as n from public.outbox'), 1);
  // e não gera entrega em dobro para o destino
  assertEquals(await n('select count(*) as n from public.outbox_entregas'), 1);
});

Deno.test('a chave é única por TIPO: dois tipos podem repetir a mesma chave', async () => {
  await preparar();
  const a = await publicar('pedido.criado', 'venda:4471');
  const b = await publicar('os.fechada', 'venda:4471');
  assert(a !== b, 'tipos diferentes com a mesma chave deviam ser eventos diferentes');
  assertEquals(await n('select count(*) as n from public.outbox'), 2);
  assertEquals(
    await n(`select count(*) as n from pg_indexes where schemaname = 'public' and indexname = 'outbox_tipo_chave_idx'`),
    1,
  );
});

Deno.test('publicar sem chave de negócio é recusado', async () => {
  await preparar();
  for (const chave of [null, '', '   ']) {
    await assertRejects(
      () => db.query(`select public.eventos_publicar('pedido.criado', 'teste', '{}'::jsonb, '{}'::jsonb, $1)`, [chave]),
      Error,
      'chave_negocio_obrigatoria',
    );
  }
  assertEquals(await n('select count(*) as n from public.outbox'), 0);
});

// =============================================================================
// 2. Unicidade por destino e dedup do recebedor
// =============================================================================
Deno.test('duas entregas do mesmo evento para o mesmo destino violam o unique (23505)', async () => {
  await preparar();
  const id = await publicar('pedido.criado', chaveVenda('9001'));
  const erro = await assertRejects(
    () => db.query(`insert into public.outbox_entregas (evento_id, destino) values ($1, 'destino.teste')`, [id]),
    Error,
  );
  assertEquals((erro as unknown as { code: string }).code, '23505');
  assertEquals(await n('select count(*) as n from public.outbox_entregas'), 1);
});

Deno.test('eventos_receber 2× com o mesmo evento_id deixa 1 linha no inbox', async () => {
  await preparar();
  const ev = crypto.randomUUID();
  const r1 = await q<{ r: unknown }>(
    `select public.eventos_receber($1,'pedido.criado','champions',now(),'{}'::jsonb,'{}'::jsonb) as r`, [ev]);
  const r2 = await q<{ r: unknown }>(
    `select public.eventos_receber($1,'pedido.criado','champions',now(),'{}'::jsonb,'{}'::jsonb) as r`, [ev]);
  assert(r1[0].r !== null && r2[0].r !== null);
  assertEquals(await n('select count(*) as n from public.evento_inbox'), 1);
});

// =============================================================================
// 3. Fato novo não pode ser engolido
// =============================================================================
Deno.test('reciclo da O.S.: os:4471:v1 e os:4471:v2 são 2 eventos; repetir v1 fica em 1', async () => {
  await preparar();
  const v1 = await publicar('os.fechada', chaveOs(OC, 1));
  const v1b = await publicar('os.fechada', chaveOs(OC, 1));
  assertEquals(v1, v1b);
  assertEquals(await n(`select count(*) as n from public.outbox where tipo = 'os.fechada'`), 1);
  const v2 = await publicar('os.fechada', chaveOs(OC, 2));
  assert(v1 !== v2, 'a O.S. reaberta tem de ser evento novo');
  assertEquals(await n(`select count(*) as n from public.outbox where tipo = 'os.fechada'`), 2);
  assertEquals(await n(`select count(distinct evento_id) as n from public.outbox where tipo = 'os.fechada'`), 2);
});

Deno.test('entrega parcial: 3 remessas do mesmo pedido são 3 chaves, só a 3ª com entrega_total', async () => {
  await preparar();
  const remessas = ['r1', 'r2', 'r3'];
  for (const [i, r] of remessas.entries()) {
    await publicar('pedido.entregue', chavePedidoRemessa(PEDIDO, r), {
      pedido_id: PEDIDO, remessa_id: r, entrega_total: i === remessas.length - 1,
    });
  }
  assertEquals(
    await n(`select count(distinct chave_unica) as n from public.outbox
              where tipo = 'pedido.entregue' and dados ->> 'pedido_id' = $1`, [PEDIDO]),
    3,
  );
  assertEquals(
    await n(`select count(*) as n from public.outbox
              where tipo = 'pedido.entregue' and dados ->> 'entrega_total' = 'true'`),
    1,
  );
  const [ultima] = await q<{ remessa_id: string }>(
    `select dados ->> 'remessa_id' as remessa_id from public.outbox
      where tipo = 'pedido.entregue' and dados ->> 'entrega_total' = 'true'`);
  assertEquals(ultima.remessa_id, 'r3');
  // e a remessa repetida continua sendo o mesmo fato
  const repetida = await publicar('pedido.entregue', chavePedidoRemessa(PEDIDO, 'r2'));
  assertEquals(
    await n(`select count(*) as n from public.outbox where tipo = 'pedido.entregue'`), 3);
  assert(repetida);
});

Deno.test('repagamento: pagamento:p1 e pagamento:p2 da mesma parcela são 2 eventos', async () => {
  await preparar();
  const p1 = await publicar('pagamento.efetuado', chavePagamento(OC, 1, 'p1'));
  const p2 = await publicar('pagamento.efetuado', chavePagamento(OC, 1, 'p2'));
  assert(p1 !== p2, 'o pagamento refeito depois do estorno tem de ser evento novo');
  assertEquals(await n(`select count(*) as n from public.outbox where tipo = 'pagamento.efetuado'`), 2);
  // a chave só por parcela é o que engolia o repagamento: com ela, 1 evento
  await preparar();
  await publicar('pagamento.efetuado', `compra:${OC}:parcela:1`);
  await publicar('pagamento.efetuado', `compra:${OC}:parcela:1`);
  assertEquals(await n(`select count(*) as n from public.outbox where tipo = 'pagamento.efetuado'`), 1);
});

// =============================================================================
// 4. O que o modelo promete
// =============================================================================
Deno.test('chave_unica é not null no banco e o unique global não existe mais', async () => {
  assertEquals(
    await n(`select count(*) as n from information_schema.columns
              where table_schema = 'public' and table_name = 'outbox'
                and column_name = 'chave_unica' and is_nullable = 'NO'`),
    1,
  );
  assertEquals(
    await n(`select count(*) as n from pg_constraint
              where conrelid = 'public.outbox'::regclass and conname = 'outbox_chave_unica_key'`),
    0,
  );
});

addEventListener('beforeunload', () => { db.end(); });
