/**
 * Bancada da CORRENTE: o gatilho de um sistema virando tarefa com prazo no
 * outro, e aparecendo para o responsável — `eventos_publicar` -> `outbox` ->
 * `despacharLote` assinado -> POST HTTP -> `tarefas-inbox` -> `tarefas` ->
 * `tarefas-api` (ação `listar`). Código real do kit, dois bancos de verdade.
 *
 * Por que existir, já havendo `bancada-malha.ts`: aquela prova a malha até a
 * `evento_inbox` e serve só o `criarHandlerRecebedor`. Esta serve o
 * `criarHandlerInbox` (tarefas) e o `criarHandlerApi`, e é o único lugar onde
 * se prova que a tarefa NASCE COM PRAZO dentro da corrente e que o responsável
 * a VÊ pela api — os testes de peça provam prazo chamando a função SQL direto
 * (`prazo.test.ts`) e provam o `listar` sobre tarefa inserida à mão
 * (`modelo.test.ts`). Nenhum dos dois atravessa outbox, assinatura e socket.
 *
 * Como rodar: pelo `scripts/testar-banco.sh` (ele monta os dois bancos). À mão,
 * com dois bancos que já tenham `sql/promo_tarefas_modelo.sql` e
 * `sql/promo_eventos_modelo.sql`:
 *
 *   BANCADA_PROD=postgres://.../origem BANCADA_CONS=postgres://.../destino \
 *     deno run --node-modules-dir=none --allow-net=127.0.0.1 --allow-run=psql \
 *       --allow-env edge/testes/bancada-corrente.ts
 *
 * Sai 1 se qualquer cenário falhar. Não toca em nada de produção.
 */
import { despacharLote, type FilaDeSaida } from '../_shared/promo-tarefas/eventos.ts';
import { criarHandlerInbox } from '../_shared/promo-tarefas/inbox.ts';
import { criarHandlerApi } from '../_shared/promo-tarefas/api.ts';
import { cabecalhosAssinados } from '../_shared/promo-tarefas/assinatura.ts';
import type { BancoTarefas } from '../_shared/promo-tarefas/banco.ts';

const PROD = Deno.env.get('BANCADA_PROD') ?? 'postgres://postgres@127.0.0.1:5432/bancada_prod';
const CONS = Deno.env.get('BANCADA_CONS') ?? 'postgres://postgres@127.0.0.1:5432/bancada_cons';
const SEGREDO = 'chave-de-bancada-corrente';   // valor de teste, texto puro
const ANA = '00000000-0000-4000-8000-00000000000a';
const COMPRA = '20000000-0000-4000-8000-0000000000aa';
const SLA = 8;

// ---------------------------------------------------------------- psql (molde de bancada-malha.ts)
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
const json = async (conn: string, sql: string) => JSON.parse((await psql(conn, sql)) || 'null');
const lit = (v: unknown) => `$bc$${typeof v === 'string' ? v : JSON.stringify(v)}$bc$`;

// ---------------------------------------------------------------- portas do kit
const fila: FilaDeSaida = {
  reservarLote: (limite) => json(PROD, `select coalesce(public.eventos_reservar_lote(${limite}), '[]'::jsonb)`),
  finalizar: (evento_id, destino, ok, erro) =>
    json(PROD, `select to_jsonb(public.eventos_finalizar(${lit(evento_id)}::uuid, ${lit(destino)}, ${ok}, ${erro === null ? 'null' : lit(erro)}))`),
};
// `tarefas_processar_evento`, `tarefas_api_listar` e `tarefas_api_atualizar` já
// devolvem jsonb: nada de `to_jsonb` aqui.
const bancoTarefas: BancoTarefas = {
  processarEvento: (e) => json(CONS, `select public.tarefas_processar_evento(${lit(e.evento_id)}::uuid, ${lit(e.tipo)},
    ${e.origem === null ? 'null' : lit(e.origem)}, ${lit(e.dados)}::jsonb)`),
  listar: (f) => json(CONS, `select public.tarefas_api_listar(${lit(f.responsavel_id)}::uuid, ${f.desde_seq ?? 0})`),
  atualizar: (p) => json(CONS, `select public.tarefas_api_atualizar(${lit(p.tarefa_id)}::uuid, ${p.versao},
    ${lit(p.patch)}::jsonb, ${lit(p.autor_id)}::uuid)`),
};

// ---------------------------------------------------------------- o sistema destino, de verdade (HTTP)
const inbox = criarHandlerInbox({ segredos: [SEGREDO], banco: bancoTarefas, logErro: () => {} });
const api = criarHandlerApi({ segredos: [SEGREDO], banco: bancoTarefas, logErro: () => {} });
const server = Deno.serve({ port: 0, hostname: '127.0.0.1', onListen: () => {} }, (req) => {
  const rota = new URL(req.url).pathname;
  if (rota === '/tarefas-api') return api(req);
  return inbox(req);
});
const BASE = `http://127.0.0.1:${(server.addr as Deno.NetAddr).port}`;
const SEGREDOS: Record<string, string | undefined> = { PROMO_EVENTOS_T: SEGREDO };
const segredoDe = (n: string) => SEGREDOS[n];

// ---------------------------------------------------------------- utilitários dos cenários
async function limpar() {
  await psql(PROD, `truncate public.outbox_entregas, public.outbox, public.evento_destinos,
    public.evento_publicacao_falha restart identity cascade;`);
  await psql(CONS, `truncate public.tarefa_eventos, public.tarefa_checklist, public.tarefas,
    public.regras_tarefa, public.tarefa_inbox, public.evento_inbox restart identity cascade;`);
  await psql(PROD, `insert into public.evento_destinos (nome, url, tipos, segredo_env) values
    ('finance.tarefas', ${lit(`${BASE}/tarefas-inbox`)},
     array['pagamento.solicitado','pagamento.efetuado']::text[], 'PROMO_EVENTOS_T');`);
}
/** A regra que transforma o evento em tarefa. `fila: true` = tarefa sem dono. */
const regra = (o: { fila?: boolean } = {}) =>
  psql(CONS, `insert into public.regras_tarefa (sistema, nome, evento, tipo, titulo_modelo, time_id,
      responsavel, sla_horas_uteis, chave_negocio, conclusao, evento_conclusao, prioridade)
    values ('finance', 'R-01 pagar fornecedor', 'pagamento.solicitado', 'pagar_fornecedor',
      'Pagar OC {supply_pedido_compra_id} parcela {parcela}', 'financeiro',
      ${lit(o.fila ? { tipo: 'fila' } : { tipo: 'fixo', colaborador_id: ANA })}::jsonb,
      ${SLA}, '{supply_pedido_compra_id}:{parcela}', 'por_evento', 'pagamento.efetuado', 'high');`);
const publicar = (tipo: string, chave: string, ids: Record<string, unknown> = { supply_pedido_compra_id: COMPRA }) =>
  json(PROD, `select to_jsonb(public.eventos_publicar(${lit(tipo)}, 'supply', ${lit({ parcela: 1, valor: 4800 })}::jsonb,
    ${lit(ids)}::jsonb, ${lit(chave)}))`);
const entrega = () => json(PROD, `select coalesce(jsonb_agg(jsonb_build_object('status', status, 'erro', ultimo_erro)), '[]'::jsonb)
  from public.outbox_entregas`);
const tarefasNoBanco = () => json(CONS, `select coalesce(jsonb_agg(jsonb_build_object('titulo', titulo, 'status', status,
  'prazo', prazo, 'sla', sla_horas_uteis::text, 'responsavel', responsavel_id,
  'confere_prazo', prazo = public.tarefas_prazo_horas_uteis(
    (select recebido_em from public.tarefa_inbox order by recebido_em limit 1), ${SLA}))), '[]'::jsonb) from public.tarefas`);
/** POST assinado de verdade, pelo socket. */
async function chamarApi(corpo: unknown, comAssinatura = true) {
  const texto = JSON.stringify(corpo);
  const res = await fetch(`${BASE}/tarefas-api`, {
    method: 'POST',
    body: texto,
    headers: comAssinatura ? await cabecalhosAssinados(SEGREDO, texto) : { 'content-type': 'application/json' },
  });
  return { status: res.status, corpo: await res.json() };
}

let ok = 0, falhou = 0;
const conferir = (nome: string, cond: boolean, visto: unknown) => {
  if (cond) { ok++; console.log(`ok    ${nome}`); }
  else { falhou++; console.log(`FALHA ${nome}\n      visto: ${JSON.stringify(visto)}`); }
};

// ===================================================================== cenários
if (!(await psql(PROD, 'select 1').catch(() => ''))) {
  console.error('bancada-corrente: sem psql ou sem os bancos de bancada; veja o cabeçalho deste arquivo.');
  Deno.exit(2);
}
console.log('--- bancada da corrente: outbox -> despachante -> tarefas-inbox -> tarefa com prazo -> tarefas-api ---\n');

// 1. a corrente inteira, com SLA na regra
await limpar(); await regra();
await publicar('pagamento.solicitado', 'compra:1:parcela:1');
const r1 = await despacharLote({ fila, segredoDe });
let t = await tarefasNoBanco();
conferir('1. gatilho atravessa a malha e cria a tarefa no sistema destino',
  r1.entregues === 1 && t.length === 1 && t[0].titulo === `Pagar OC ${COMPRA} parcela 1`, { r1, t });
conferir('2. a tarefa nasce COM prazo: sla 8 gravado e prazo igual ao da função de horas úteis',
  t[0].prazo !== null && t[0].sla === '8' && t[0].confere_prazo === true, t[0]);

// 2. o responsável vê essa tarefa pela api, por socket e assinado
const lista = await chamarApi({ acao: 'listar', responsavel_id: ANA, desde_seq: 0 });
const daApi = lista.corpo.tarefas?.[0];
conferir('3. tarefas-api listar devolve ao responsável a tarefa nascida do evento, com o prazo',
  lista.status === 200 && lista.corpo.tarefas.length === 1 && daApi.prazo !== null && daApi.prazo === t[0].prazo && daApi.regra_id !== null,
  { status: lista.status, tarefas: lista.corpo.tarefas?.length, prazo: daApi?.prazo, regra_id: daApi?.regra_id });
conferir('4. o histórico da tarefa chega junto: evento tarefa.criada na mesma resposta',
  (lista.corpo.eventos ?? []).map((e: { tipo: string }) => e.tipo).includes('tarefa.criada'), lista.corpo.eventos);

// 3. leitura incremental: pedir do último seq em diante não repete nada
const incremental = await chamarApi({ acao: 'listar', responsavel_id: ANA, desde_seq: lista.corpo.ultimo_seq });
conferir('5. listar com desde_seq = ultimo_seq não repete evento (leitura incremental)',
  incremental.status === 200 && (incremental.corpo.eventos ?? []).length === 0,
  { ultimo_seq: lista.corpo.ultimo_seq, eventos: incremental.corpo.eventos });

// 4. o segundo gatilho fecha a tarefa, e o responsável vê fechada
await publicar('pagamento.efetuado', 'compra:1:parcela:1');
await despacharLote({ fila, segredoDe });
const depois = await chamarApi({ acao: 'listar', responsavel_id: ANA, desde_seq: 0 });
conferir('6. o evento de pagamento efetuado fecha a tarefa e a api mostra done',
  depois.corpo.tarefas?.[0]?.status === 'done' && depois.corpo.tarefas[0].concluida_em !== null,
  depois.corpo.tarefas?.[0]);

// 5. a ponta da api também falha fechada
const semAssinatura = await chamarApi({ acao: 'listar', responsavel_id: ANA }, false);
conferir('7. POST sem assinatura no tarefas-api: 401 e nenhuma tarefa devolvida',
  semAssinatura.status === 401 && semAssinatura.corpo.tarefas === undefined, semAssinatura);

// 6. tarefa de fila nasce sem dono — e por isso NÃO aparece para a pessoa
await limpar(); await regra({ fila: true });
await publicar('pagamento.solicitado', 'compra:2:parcela:1');
await despacharLote({ fila, segredoDe });
t = await tarefasNoBanco();
const daFila = await chamarApi({ acao: 'listar', responsavel_id: ANA, desde_seq: 0 });
conferir('8. regra com responsável `fila`: tarefa criada sem dono e invisível no listar da pessoa',
  t.length === 1 && t[0].responsavel === null && daFila.corpo.tarefas.length === 0,
  { tarefas: t.length, responsavel: t[0]?.responsavel, naApi: daFila.corpo.tarefas?.length });

// 7. id fora do formato não cria tarefa torta. Desde a 0.23.3 a regra que falha não devolve o aviso
// (500 para sempre em quem mandou, e nada das outras regras): a entrega vale, e o erro fica guardado aqui.
await limpar(); await regra();
await publicar('pagamento.solicitado', 'compra:3:parcela:1', { supply_pedido_compra_id: COMPRA, compra_id: 'OC-123' });
await despacharLote({ fila, segredoDe });
const e7 = await entrega();
const guardado = await json(CONS, `select coalesce(jsonb_agg(jsonb_build_object('efeito', efeito, 'erro', erro, 'aberto', resolvido_em is null)), '[]'::jsonb) from public.tarefa_inbox_erros`);
conferir('9. id fora do formato (compra_id texto): nenhuma tarefa é criada, a entrega vale e o erro fica guardado',
  (await tarefasNoBanco()).length === 0 && e7[0]?.status === 'entregue' && guardado.length === 1
    && guardado[0].aberto === true && String(guardado[0].efeito).startsWith('criar:') && String(guardado[0].erro).includes('OC-123'), { e7, guardado });

console.log(`\n--- ${ok} ok, ${falhou} falha(s) ---`);
await server.shutdown();
if (falhou > 0) Deno.exit(1);
