/**
 * Bancada da malha de eventos: roda o kit de ponta a ponta — outbox ->
 * despachante assinado -> recebedor -> inbox — com o CÓDIGO REAL deste
 * repositório e dois bancos Postgres de verdade. Não é teste de unidade: é a
 * prova de que a malha entrega e, principalmente, de que ela FALHA FECHADA.
 *
 * Por que existir: assinatura, janela de tempo, dedup, backoff e morte da
 * entrega só se provam com um POST saindo e um banco do outro lado. O que os
 * testes de `*.test.ts` cobrem é a peça; aqui se cobre a malha.
 *
 * Como rodar (precisa de `psql` no PATH e de um Postgres para brincar):
 *
 *   createdb bancada_prod && createdb bancada_cons
 *   for db in bancada_prod bancada_cons; do
 *     psql -d $db -c "do \$\$ begin
 *       if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
 *       if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
 *       if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
 *     end \$\$;"
 *     psql -v ON_ERROR_STOP=1 -d $db -f sql/promo_eventos_modelo.sql
 *   done
 *   BANCADA_PROD=postgres://.../bancada_prod BANCADA_CONS=postgres://.../bancada_cons \
 *     deno run --allow-net=127.0.0.1 --allow-run=psql --allow-env edge/testes/bancada-malha.ts
 *
 * Sai 1 se qualquer cenário falhar. Não toca em nada de produção: as duas URLs
 * são de bancos de brincar e o único destino é um servidor local desta sessão.
 */
import { criarHandlerRecebedor, despacharLote, type CaixaDeEntrada, type Envelope, type FilaDeSaida } from '../_shared/promo-tarefas/eventos.ts';
import { lerChaves, todasAsChaves } from '../_shared/promo-tarefas/envelope.ts';

const PROD = Deno.env.get('BANCADA_PROD') ?? 'postgres://postgres@127.0.0.1:5432/bancada_prod';
const CONS = Deno.env.get('BANCADA_CONS') ?? 'postgres://postgres@127.0.0.1:5432/bancada_cons';
const PORTA = Number(Deno.env.get('BANCADA_PORTA') ?? '8799');

// ---------------------------------------------------------------- psql (sem dependência nova)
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
const json = async (conn: string, sql: string) => JSON.parse(await psql(conn, sql) || 'null');
// Literal dollar-quoted: nada do que entra aqui precisa de escape.
const lit = (v: unknown) => `$bancada$${typeof v === 'string' ? v : JSON.stringify(v)}$bancada$`;

// ---------------------------------------------------------------- portas do kit
const fila: FilaDeSaida = {
  reservarLote: (limite) => json(PROD, `select coalesce(public.eventos_reservar_lote(${limite}), '[]'::jsonb)`),
  finalizar: (evento_id, destino, ok, erro) =>
    json(PROD, `select to_jsonb(public.eventos_finalizar(${lit(evento_id)}::uuid, ${lit(destino)}, ${ok}, ${erro === null ? 'null' : `${lit(erro)}`}))`),
};
const caixa: CaixaDeEntrada = {
  receber: async (e: Envelope) =>
    (await json(CONS, `select to_jsonb(public.eventos_receber(${lit(e.evento_id)}::uuid, ${lit(e.tipo)},
      ${e.origem === null ? 'null' : lit(e.origem)}, ${e.ocorrido_em ? `${lit(e.ocorrido_em)}::timestamptz` : 'null'},
      ${lit(e.ids)}::jsonb, ${lit(e.dados)}::jsonb))`)) === true,
};

// ---------------------------------------------------------------- destino de verdade (HTTP)
const cfg = { segredo: '{"ativa":"chave-de-bancada-A","proxima":"chave-de-bancada-B"}', envelope: 'v1' as 'v1' | 'v2' };
const server = Deno.serve({ port: PORTA, hostname: '127.0.0.1', onListen: () => {} }, (req) => {
  if (new URL(req.url).pathname === '/sempre500') return new Response('{"erro":"destino_pifou"}', { status: 500 });
  return criarHandlerRecebedor({
    segredos: todasAsChaves(lerChaves(cfg.segredo)),
    caixa, modoEnvelope: cfg.envelope, logErro: () => {},
    // `/exigir`: recebedor que recusa o que não bate com o contrato registrado.
    modoContrato: new URL(req.url).pathname === '/exigir' ? 'exigir' : 'off',
  })(req);
});

const SEGREDOS: Record<string, string | undefined> = {};
const segredoDe = (n: string) => (n.startsWith('PROMO_EVENTOS_') ? SEGREDOS[n] : undefined);
const URL_INBOX = `http://127.0.0.1:${PORTA}/inbox`;

async function limpar() {
  await psql(PROD, `delete from public.outbox_entregas; delete from public.outbox;
    delete from public.evento_destinos; delete from public.evento_publicacao_falha;`);
  await psql(CONS, 'delete from public.evento_inbox;');
}
const destino = (o: { url?: string; tipos?: string[]; chave?: string; max?: number } = {}) =>
  psql(PROD, `insert into public.evento_destinos (nome, url, tipos, segredo_env, nome_chave, max_tentativas)
    values ('d', ${lit(o.url ?? URL_INBOX)}, array[${(o.tipos ?? ['pagamento.efetuado']).map(lit).join(',')}]::text[],
            'PROMO_EVENTOS_D', ${lit(o.chave ?? 'ativa')}, ${o.max ?? 7});`);
const publicar = (tipo: string, chave: string, ids: unknown = {}, dados: unknown = {}) =>
  json(PROD, `select to_jsonb(public.eventos_publicar(${lit(tipo)}, 'bancada', ${lit(dados)}::jsonb, ${lit(ids)}::jsonb, ${lit(chave)}))`);
const estado = () => Promise.all([
  json(PROD, `select coalesce(jsonb_agg(jsonb_build_object('status', status, 'tentativas', tentativas, 'erro', ultimo_erro)), '[]'::jsonb) from public.outbox_entregas`),
  json(CONS, `select coalesce(jsonb_agg(ids), '[]'::jsonb) from public.evento_inbox`),
  json(PROD, `select jsonb_build_object('outbox', (select count(*) from public.outbox), 'falhas', (select count(*) from public.evento_publicacao_falha))`),
]).then(([entregas, ids, n]) => ({ entregas, ids, inbox: ids.length, ...n }));

let ok = 0, falhou = 0;
const conferir = (nome: string, cond: boolean, visto: unknown) => {
  if (cond) { ok++; console.log(`ok    ${nome}`); }
  else { falhou++; console.log(`FALHA ${nome}\n      visto: ${JSON.stringify(visto)}`); }
};

// ===================================================================== cenários
if (!(await psql(PROD, 'select 1').catch(() => ''))) {
  console.error('bancada-malha: sem psql ou sem o banco de bancada; veja o cabeçalho deste arquivo.');
  Deno.exit(2);
}
console.log('--- bancada da malha: outbox -> despachante assinado -> destino -> inbox ---\n');

await limpar(); SEGREDOS.PROMO_EVENTOS_D = cfg.segredo; await destino();
const id1 = await publicar('pagamento.efetuado', 'compra:1:parcela:1', { supply_pedido_compra_id: '11111111-1111-4111-8111-111111111111' }, { valor: 10 });
const r1 = await despacharLote({ fila, segredoDe });
let s = await estado();
conferir('1. caminho feliz: 1 entregue e 1 linha na inbox do destino',
  r1.entregues === 1 && s.inbox === 1 && s.entregas[0].status === 'entregue', { r1, s });
conferir('1b. o evento_id devolvido ao produtor é o que chegou na inbox',
  (await psql(CONS, 'select evento_id from public.evento_inbox')) === id1, id1);

await limpar(); await destino(); SEGREDOS.PROMO_EVENTOS_D = 'chave-errada';
await publicar('pagamento.efetuado', 'compra:2:parcela:1');
await despacharLote({ fila, segredoDe }); s = await estado();
conferir('2. assinatura inválida: destino recusa 401 e nada entra na inbox',
  s.inbox === 0 && s.entregas[0].status === 'erro' && String(s.entregas[0].erro).includes('assinatura_invalida'), s);

await limpar(); await destino(); SEGREDOS.PROMO_EVENTOS_D = cfg.segredo;
await publicar('pagamento.efetuado', 'compra:3:parcela:1');
await despacharLote({ fila, segredoDe, agoraMs: () => Date.now() - 600_000 }); s = await estado();
conferir('3. carimbo de 10 min atrás: destino recusa fora_da_janela (anti-replay)',
  s.inbox === 0 && String(s.entregas[0].erro).includes('fora_da_janela'), s);

await limpar(); await destino(); cfg.segredo = ''; SEGREDOS.PROMO_EVENTOS_D = 'chave-de-bancada-A';
await publicar('pagamento.efetuado', 'compra:4:parcela:1');
await despacharLote({ fila, segredoDe }); s = await estado();
conferir('4. destino sem segredo: responde 500 sem_segredo e não grava (falha fechada)',
  s.inbox === 0 && String(s.entregas[0].erro).includes('sem_segredo'), s);
cfg.segredo = '{"ativa":"chave-de-bancada-A","proxima":"chave-de-bancada-B"}';

await limpar(); await destino(); delete SEGREDOS.PROMO_EVENTOS_D;
await publicar('pagamento.efetuado', 'compra:5:parcela:1');
await despacharLote({ fila, segredoDe }); s = await estado();
conferir('5. despachante sem o segredo do destino: sem_segredo:<env> e nenhum POST',
  s.inbox === 0 && String(s.entregas[0].erro) === 'sem_segredo:PROMO_EVENTOS_D', s);

await limpar(); await destino(); SEGREDOS.PROMO_EVENTOS_D = cfg.segredo;
await publicar('pagamento.efetuado', 'compra:6:parcela:1');
await despacharLote({ fila, segredoDe });
await psql(PROD, `update public.outbox_entregas set status='pendente', proxima_tentativa_em=now(), reservado_em=null;`);
const r6 = await despacharLote({ fila, segredoDe }); s = await estado();
conferir('6. mesma entrega reenviada: destino responde 200 e a inbox continua com 1',
  r6.entregues === 1 && s.inbox === 1, { r6, s });

await limpar(); await destino({ chave: 'proxima' });
await publicar('pagamento.efetuado', 'compra:7:parcela:1');
const r7 = await despacharLote({ fila, segredoDe }); s = await estado();
conferir('7. rotação: despachante assina com a chave `proxima` e o destino aceita',
  r7.entregues === 1 && s.inbox === 1, { r7, s });

await limpar(); await destino({ chave: 'terceira' });
await publicar('pagamento.efetuado', 'compra:8:parcela:1');
await despacharLote({ fila, segredoDe }); s = await estado();
conferir('8. nome_chave inexistente: sem_chave e nenhum POST (rotação pela metade)',
  s.inbox === 0 && String(s.entregas[0].erro).includes('sem_chave:PROMO_EVENTOS_D#terceira'), s);

await limpar(); await destino({ url: `http://127.0.0.1:${PORTA}/sempre500`, max: 2 });
await publicar('pagamento.efetuado', 'compra:9:parcela:1');
await despacharLote({ fila, segredoDe });
const t1 = (await estado()).entregas[0];
await psql(PROD, 'update public.outbox_entregas set proxima_tentativa_em = now();');
await despacharLote({ fila, segredoDe });
const t2 = (await estado()).entregas[0];
conferir('9. destino sempre 500: 1ª falha vira erro, 2ª (max_tentativas=2) vira morto',
  t1.status === 'erro' && t2.status === 'morto' && String(t2.erro).includes('http_500'), { t1, t2 });

const voltaram = await json(PROD, `select to_jsonb(public.eventos_reenfileirar((select evento_id from public.outbox), null))`);
const t3 = (await estado()).entregas[0];
conferir('9b. eventos_reenfileirar devolve a entrega morta à fila com tentativas zeradas',
  voltaram === 1 && t3.status === 'pendente' && t3.tentativas === 0, { voltaram, t3 });

await limpar(); await destino();
await publicar('pagamento.efetuado', 'compra:10:parcela:1', { compra_id: '22222222-2222-4222-8222-222222222222' });
await despacharLote({ fila, segredoDe }); s = await estado();
conferir('10. apelido de id: o destino grava o universal supply_pedido_compra_id',
  s.inbox === 1 && 'supply_pedido_compra_id' in s.ids[0] && !('compra_id' in s.ids[0]), s.ids);

cfg.envelope = 'v2';
await limpar(); await destino();
await publicar('pagamento.efetuado', 'compra:11:parcela:1', { supply_pedido_compra_id: '33333333-3333-4333-8333-333333333333' });
await despacharLote({ fila, segredoDe }); s = await estado();
conferir('11. envelope v2 sem correlacao_id: destino recusa 422 correlacao_ausente',
  s.inbox === 0 && String(s.entregas[0].erro).includes('correlacao_ausente'), s);

await limpar(); await destino();
await publicar('pagamento.efetuado', 'compra:12:parcela:1',
  { supply_pedido_compra_id: '33333333-3333-4333-8333-333333333333', correlacao_id: '44444444-4444-4444-8444-444444444444' });
const r12 = await despacharLote({ fila, segredoDe }); s = await estado();
conferir('12. envelope v2 com correlacao_id: entregue e correlação gravada na inbox',
  r12.entregues === 1 && s.ids[0]?.correlacao_id === '44444444-4444-4444-8444-444444444444', { r12, ids: s.ids });
cfg.envelope = 'v1';

await limpar(); await destino({ tipos: ['outro.tipo'] });
const id13 = await publicar('pagamento.efetuado', 'compra:13:parcela:1'); s = await estado();
// 0.19.30: publicar devolve o texto 'sem_destino_ativo' (antes, uuid nulo) para o
// painel distinguir "ninguem assina" de "nao publicou". A outbox continua vazia.
conferir('13. tipo sem destino ativo: nada na outbox e 1 registro em evento_publicacao_falha',
  id13 === 'sem_destino_ativo' && s.outbox === 0 && s.falhas === 1, { id13, s });

let erro14 = '';
await publicar('pagamento.efetuado', '   ').catch((e) => { erro14 = String((e as Error).message); });
conferir('14. publicar sem chave de negócio é recusado (22023 chave_negocio_obrigatoria)',
  erro14.includes('chave_negocio_obrigatoria'), erro14);

await limpar(); await destino();
const a = await publicar('pagamento.efetuado', 'compra:15:parcela:1');
const b = await publicar('pagamento.efetuado', 'compra:15:parcela:1'); s = await estado();
conferir('15. mesma chave publicada 2x: mesmo evento_id, 1 na outbox, 1 entrega',
  a === b && s.outbox === 1 && s.entregas.length === 1, { a, b, s });

// ------------------------------------------------------------- teste de rota (0.20.0)
const testarRota = (alvo?: string) =>
  json(PROD, `select public.eventos_rota_testar('bancada'${alvo === undefined ? '' : `, ${lit(alvo)}`})`);
const saude = () => json(PROD, `select to_jsonb(r) from public.evento_rota_saude r where destino = 'd'`);
const entrada = () => json(CONS, `select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) from public.evento_rota_entrada r`);

await limpar(); SEGREDOS.PROMO_EVENTOS_D = cfg.segredo; await destino();
conferir('16. rota nunca testada aparece como sem_teste', (await saude())?.situacao === 'sem_teste', await saude());
const t16 = await testarRota();
const r16 = await despacharLote({ fila, segredoDe }); s = await estado();
const in16 = await json(CONS, `select jsonb_build_object('n', count(*), 'processados', count(*) filter (where processado_em is not null),
  'tipo', min(tipo), 'origem', min(origem)) from public.evento_inbox`);
conferir('16b. teste de rota: o destino não assina o tipo e mesmo assim recebe; chega já processado',
  t16[0]?.resultado === 'enfileirado' && r16.entregues === 1 && in16.n === 1 && in16.processados === 1
    && in16.tipo === 'kit.rota.teste' && in16.origem === 'bancada' && s.falhas === 0, { t16, r16, in16, s });
const s16 = await saude(); const e16 = await entrada();
conferir('16c. saúde da rota: ok de quem envia e teste contado de quem recebe',
  s16?.situacao === 'ok' && s16.ultimo_teste_status === 'entregue' && s16.ultima_entrega_real_em === null
    && e16.length === 1 && e16[0].origem === 'bancada' && e16[0].testes_recebidos === 1, { s16, e16 });
const tarefaInbox = await psql(CONS, `select case when to_regclass('public.tarefa_inbox') is null then '0'
  else (select count(*)::text from public.tarefa_inbox where tipo = 'kit.rota.teste') end`);
conferir('16d. o teste não entra no tratador de tarefas', tarefaInbox === '0', tarefaInbox);

await limpar(); await destino(); SEGREDOS.PROMO_EVENTOS_D = 'chave-errada';
await testarRota('d'); await despacharLote({ fila, segredoDe });
const s17 = await saude();
conferir('17. senha errada: a rota aparece como falhando, com o motivo do destino',
  s17?.situacao === 'falhando' && String(s17.ultimo_teste_erro).startsWith('http_401') && (await estado()).inbox === 0, s17);
const t17 = await testarRota('d'); s = await estado();
conferir('17b. teste ainda na fila: outro não empilha',
  t17[0]?.resultado === 'em_andamento' && s.outbox === 1 && s.entregas.length === 1, { t17, s });

SEGREDOS.PROMO_EVENTOS_D = cfg.segredo;        // a senha foi consertada
const t17c = await testarRota('d'); const antes17c = await saude();
const r17c = await despacharLote({ fila, segredoDe }); const s17c = await saude(); s = await estado();
conferir('17c. senha consertada: pedir de novo tenta na hora o mesmo teste e a rota fica ok',
  t17c[0]?.resultado === 'em_andamento' && antes17c?.situacao === 'aguardando' && antes17c.ultimo_teste_erro === null
    && r17c.entregues === 1 && s17c?.situacao === 'ok' && s.outbox === 1 && s.entregas[0].tentativas === 2, { t17c, antes17c, r17c, s17c, s });

await limpar(); await destino(); SEGREDOS.PROMO_EVENTOS_D = cfg.segredo;
await psql(PROD, `update public.evento_destinos set ativo = false where nome = 'd'`);
const t18 = await testarRota(); s = await estado();
conferir('18. destino desligado: nada entra na fila e a rota aparece como desligado',
  t18[0]?.resultado === 'desligado' && s.outbox === 0 && (await saude())?.situacao === 'desligado', { t18, s });

await limpar(); await destino({ url: `http://127.0.0.1:${PORTA}/exigir` }); cfg.envelope = 'v2';
await testarRota('d'); const r19 = await despacharLote({ fila, segredoDe }); s = await estado();
cfg.envelope = 'v1';
conferir('19. recebedor em envelope v2 e contrato exigido aceita o teste de rota',
  r19.entregues === 1 && s.inbox === 1 && (await saude())?.situacao === 'ok', { r19, s });

let erro20a = '', erro20b = '';
await testarRota('nao-existe').catch((e) => { erro20a = String((e as Error).message); });
await json(PROD, `select public.eventos_rota_testar('  ')`).catch((e) => { erro20b = String((e as Error).message); });
conferir('20. destino inexistente e origem vazia são recusados',
  erro20a.includes('destino_inexistente') && erro20b.includes('origem_obrigatoria'), { erro20a, erro20b });

await limpar(); await destino();
await publicar('pagamento.efetuado', 'compra:21:parcela:1'); await testarRota('d');
const r21 = await despacharLote({ fila, segredoDe }); const s21 = await saude();
conferir('21. fato real e teste na mesma rota: os dois entregues e a saúde separa um do outro',
  r21.entregues === 2 && s21?.situacao === 'ok' && s21.ultima_entrega_real_em !== null, { r21, s21 });

console.log(`\n--- ${ok} ok, ${falhou} falha(s) ---`);
await server.shutdown();
if (falhou > 0) Deno.exit(1);
