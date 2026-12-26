/**
 * Bancada CRUZADA de versões: o despachante DESTE kit entregando num recebedor de
 * OUTRA versão do kit — a cópia vendorizada que está publicada em algum sistema —
 * e gravando no modelo deste kit. Prova se dá para atualizar o banco de um sistema
 * sem re-vendorizar o kit nas edges dele, que é a pergunta que decide toda PR de
 * adoção do modelo.
 *
 * A bancada-malha.ts prova o kit contra si mesmo. Esta prova o kit contra o
 * passado: por isso o recebedor vem de um caminho de fora, e por isso ela não
 * entra no `npm run test:banco` — depende de outro repositório estar no disco.
 *
 * Como rodar (dois bancos de brincar com sql/promo_eventos_modelo.sql aplicado):
 *
 *   CRUZADA_RECEBEDOR=/caminho/Promo_Supply_V2/supabase/functions/_shared/promo-tarefas/eventos.ts \
 *   CRUZADA_PROD=postgres://postgres@127.0.0.1:5432/fin \
 *   CRUZADA_CONS=postgres://postgres@127.0.0.1:5432/sup \
 *     deno run --node-modules-dir=none --allow-net=127.0.0.1 --allow-run=psql \
 *       --allow-env --allow-read edge/testes/cruzada-versoes.ts
 *
 * Sem CRUZADA_RECEBEDOR usa o recebedor deste próprio kit (vira um sanity check).
 * CRUZADA_DESPACHANTE faz o caminho contrário: a cópia ANTIGA envia e este kit recebe
 * (0.23.0). Para rodar contra todas as versões e todos os sistemas de uma vez:
 * `npm run test:cruzada` (scripts/cruzar-versoes.mjs).
 * Sai 1 se qualquer cenário falhar. Não toca em produção: as duas URLs são de
 * bancos de brincar e o único destino é um servidor local desta sessão.
 */
import type { despacharLote as Despachar, FilaDeSaida } from '../_shared/promo-tarefas/eventos.ts';
import { lerChaves, todasAsChaves } from '../_shared/promo-tarefas/envelope.ts';

const PROD = Deno.env.get('CRUZADA_PROD') ?? 'postgres://postgres@127.0.0.1:5432/fin';
const CONS = Deno.env.get('CRUZADA_CONS') ?? 'postgres://postgres@127.0.0.1:5432/sup';
const CAMINHO = Deno.env.get('CRUZADA_RECEBEDOR') ?? '../_shared/promo-tarefas/eventos.ts';
const SEGREDO = 'chave-de-cruzada';
const ENV_SEGREDO = 'PROMO_EVENTOS_CRUZADA';

const CAMINHO_ENVIO = Deno.env.get('CRUZADA_DESPACHANTE') ?? '../_shared/promo-tarefas/eventos.ts';
const importar = (caminho: string) => import(caminho.startsWith('/') ? `file://${caminho}` : caminho);
const { despacharLote } = await importar(CAMINHO_ENVIO) as { despacharLote: typeof Despachar };

// O recebedor de fora: só o que a edge `eventos-inbox` daquele sistema usa dele.
const outro = await importar(CAMINHO) as {
  criarHandlerRecebedor: (o: {
    segredos: string[];
    // deno-lint-ignore no-explicit-any
    caixa: { receber: (e: any) => Promise<boolean> };
    logErro?: (...a: unknown[]) => void;
  }) => (req: Request) => Promise<Response>;
};

// ---------------------------------------------------------------- psql (molde da bancada-malha)
async function psql(conn: string, sql: string): Promise<string> {
  const p = new Deno.Command('psql', {
    args: [conn, '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-f', '-'],
    stdin: 'piped', stdout: 'piped', stderr: 'piped',
  }).spawn();
  const w = p.stdin.getWriter();
  await w.write(new TextEncoder().encode(sql));
  await w.close();
  const { code, stdout, stderr } = await p.output();
  const saida = new TextDecoder().decode(stdout).trim();
  if (code !== 0) throw new Error(new TextDecoder().decode(stderr).trim() || `psql saiu ${code}`);
  return saida;
}
const json = async (c: string, s: string) => JSON.parse(await psql(c, s) || 'null');
const lit = (v: unknown) => `$cz$${typeof v === 'string' ? v : JSON.stringify(v)}$cz$`;

const fila: FilaDeSaida = {
  reservarLote: (limite) => json(PROD, `select coalesce(public.eventos_reservar_lote(${limite}), '[]'::jsonb)`),
  finalizar: (id, destino, ok, erro) =>
    json(PROD, `select to_jsonb(public.eventos_finalizar(${lit(id)}::uuid, ${lit(destino)}, ${ok},
      ${erro === null ? 'null' : lit(erro)}))`),
};

// A caixa do sistema destino, como a edge dele monta: eventos_receber no banco dele.
const caixa = {
  // deno-lint-ignore no-explicit-any
  receber: async (e: any) =>
    (await json(CONS, `select to_jsonb(public.eventos_receber(${lit(e.evento_id)}::uuid, ${lit(e.tipo)},
      ${e.origem === null || e.origem === undefined ? 'null' : lit(e.origem)},
      ${e.ocorrido_em ? `${lit(e.ocorrido_em)}::timestamptz` : 'null'},
      ${lit(e.ids)}::jsonb, ${lit(e.dados)}::jsonb))`)) === true,
};

const server = Deno.serve({ port: 0, hostname: '127.0.0.1', onListen: () => {} },
  outro.criarHandlerRecebedor({ segredos: todasAsChaves(lerChaves(SEGREDO)), caixa, logErro: () => {} }));
const PORTA = (server.addr as Deno.NetAddr).port;
const segredoDe = (n: string) => (n === ENV_SEGREDO ? SEGREDO : undefined);

let ok = 0, falha = 0;
const cen = (n: string, c: boolean, visto?: unknown) => {
  if (c) { ok++; console.log(`ok    ${n}`); }
  else { falha++; console.log(`FALHA ${n}${visto === undefined ? '' : `\n      visto: ${JSON.stringify(visto)}`}`); }
};
const COMPRA = '20000000-0000-4000-8000-0000000000aa';

console.log(`--- cruzada de versoes: despachante de ${CAMINHO_ENVIO} -> recebedor de ${CAMINHO} ---`);
await psql(PROD, `truncate public.outbox, public.outbox_entregas, public.evento_destinos cascade;
  insert into public.evento_destinos (nome, url, tipos, segredo_env)
  values ('destino.cruzada', 'http://127.0.0.1:${PORTA}/eventos-inbox',
          array['pagamento.efetuado', 'pedido.formalizado', 'pedido.criado', 'lead.criado', 'colaborador.cargo.alterado', 'ferias.alterada'],
          ${lit(ENV_SEGREDO)});`);
await psql(CONS, `truncate public.evento_inbox cascade;`);

// 1. caminho feliz entre versões
const id = await psql(PROD, `select public.eventos_publicar('pagamento.efetuado','finance',
  ${lit({ parcela: 1, valor: 1500.0 })}::jsonb, ${lit({ supply_pedido_compra_id: COMPRA })}::jsonb, 'oc-1:1')`);
const r1 = await despacharLote({ fila, segredoDe });
cen('o despachante deste kit entrega no recebedor da outra versao', r1.entregues === 1 && r1.falhas === 0, r1);
const na = await json(CONS, `select to_jsonb(x) from (select count(*) n, min(tipo) tipo, min(origem) origem,
  min(ids->>'supply_pedido_compra_id') oc, min(dados->>'valor') valor from public.evento_inbox) x`);
cen('o evento chega inteiro no banco do destino (tipo, origem, ids e dados)',
  na.n === 1 && na.tipo === 'pagamento.efetuado' && na.origem === 'finance'
  && na.oc === COMPRA && Number(na.valor) === 1500, na);
cen('a entrega fica marcada como entregue na origem',
  (await json(PROD, `select to_jsonb(status) from public.outbox_entregas where evento_id = ${lit(id)}::uuid`)) === 'entregue');

// 2. reenvio do mesmo evento: dedup no destino, sem duplicar linha
const reenfileirar = `update public.outbox_entregas set status='pendente', proxima_tentativa_em=now(),
  tentativas=0 where evento_id = ${lit(id)}::uuid`;
await psql(PROD, reenfileirar);
const r2 = await despacharLote({ fila, segredoDe });
const dep = await json(CONS, `select count(*) from public.evento_inbox`);
cen('reenvio: entrega ok e segue 1 linha na inbox (dedup no destino)',
  r2.entregues === 1 && Number(dep) === 1, { r2, linhas: dep });

// 3. chave errada: o recebedor da outra versao recusa
await psql(PROD, reenfileirar);
const r3 = await despacharLote({ fila, segredoDe: () => 'chave-errada' });
cen('assinatura com chave errada: recusada, nada entregue', r3.entregues === 0 && r3.falhas === 1, r3);

// 4. tipo que o destino nao assina: nenhuma entrega criada
await psql(PROD, `truncate public.outbox, public.outbox_entregas cascade`);
await psql(PROD, `select public.eventos_publicar('pedido.cancelado','finance','{}'::jsonb,
  ${lit({ supply_pedido_compra_id: '20000000-0000-4000-8000-0000000000bb' })}::jsonb, 'oc-2:1')`);
const r4 = await despacharLote({ fila, segredoDe });
cen('tipo fora da lista do destino: nenhuma entrega criada', r4.entregues === 0 && r4.falhas === 0, r4);

// 5. contratos da 0.23.0 para quem ainda não subiu (e de quem ainda não subiu): o corpo
// chega inteiro, com a versão nova do pedido e com tipos que a cópia antiga não conhece.
const exemplo = async (tipo: string, versao: number) =>
  JSON.parse(await Deno.readTextFile(new URL(`../../contratos/exemplos/${tipo}/v${versao}.json`, import.meta.url))).valido as {
    ids: Record<string, string>; dados: Record<string, unknown>;
  };
for (const [tipo, versao] of [['pedido.formalizado', 2], ['lead.criado', 1], ['colaborador.cargo.alterado', 1], ['ferias.alterada', 1]] as const) {
  await psql(PROD, `truncate public.outbox, public.outbox_entregas cascade`);
  await psql(CONS, `truncate public.evento_inbox cascade`);
  const e = await exemplo(tipo, versao);
  await psql(PROD, `select public.eventos_publicar(${lit(tipo)}, 'origem', ${lit(e.dados)}::jsonb, ${lit(e.ids)}::jsonb, ${lit(`${tipo}:1`)}, ${versao})`);
  const r = await despacharLote({ fila, segredoDe });
  const chegou = await json(CONS, `select to_jsonb(x) from (select ids, dados from public.evento_inbox) x`);
  cen(`${tipo}@${versao}: entregue e inteiro no destino`,
    r.entregues === 1 && await json(CONS, `select to_jsonb(dados = ${lit(e.dados)}::jsonb and ids = ${lit(e.ids)}::jsonb) from public.evento_inbox`) === true,
    { r, chegou });
}
// O que está saindo (pedido.formalizado@1 e pedido.criado@1) continua entrando igual.
for (const tipo of ['pedido.formalizado', 'pedido.criado']) {
  await psql(PROD, `truncate public.outbox, public.outbox_entregas cascade`);
  await psql(PROD, `select public.eventos_publicar(${lit(tipo)}, 'champions', '{"numero":"C1-1"}'::jsonb,
    '{"champions_pedido_id":"p1"}'::jsonb, 'pedido:p1:x', 1)`);
  const r = await despacharLote({ fila, segredoDe });
  cen(`${tipo}@1 (versão de saída): segue entregue`, r.entregues === 1 && r.falhas === 0, r);
}

await server.shutdown();
console.log(`--- ${ok} ok, ${falha} falha(s) ---`);
if (falha) Deno.exit(1);
