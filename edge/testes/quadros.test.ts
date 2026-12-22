/**
 * Plano 200, etapas A-03 (vários quadros por time; quadros por cargo,
 * departamento e rotina) e A-05 (limite por coluna no banco e limite por pessoa
 * separado do limite pessoal), contra o Postgres DESCARTÁVEL que
 * `scripts/testar-banco.sh` sobe (sql/*.sql aplicado 2×).
 *
 * Nunca aponte PROMO_TAREFAS_TESTE_DB para um banco de verdade: os testes apagam as tabelas.
 */
import pg from 'npm:pg@8.13.1';
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { cabecalhosAssinados } from '../_shared/promo-tarefas/assinatura.ts';
import { travaDoErro, type BancoTarefas, type ResultadoAtualizacao, type ResultadoDoEvento } from '../_shared/promo-tarefas/banco.ts';
import { criarHandlerApi } from '../_shared/promo-tarefas/api.ts';
import { criarHandlerInbox } from '../_shared/promo-tarefas/inbox.ts';

const URL_DB = Deno.env.get('PROMO_TAREFAS_TESTE_DB');
if (!URL_DB || !/127\.0\.0\.1|localhost/.test(URL_DB)) {
  throw new Error('PROMO_TAREFAS_TESTE_DB precisa apontar para o Postgres descartável local (scripts/testar-banco.sh)');
}
const SEGREDO = 'segredo-de-teste';
const db = new pg.Client({ connectionString: URL_DB });
await db.connect();

async function q<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query(sql, params)).rows as T[];
}

// ana: financeiro, cargo tesoureiro · carla: financeiro, chefe da ana · bruno: compras · dani: financeiro, INATIVA
const P = {
  ana:   { col: '00000000-0000-4000-8000-0000000003a1', auth: '10000000-0000-4000-8000-0000000003a1' },
  bruno: { col: '00000000-0000-4000-8000-0000000003b1', auth: '10000000-0000-4000-8000-0000000003b1' },
  carla: { col: '00000000-0000-4000-8000-0000000003c1', auth: '10000000-0000-4000-8000-0000000003c1' },
  dani:  { col: '00000000-0000-4000-8000-0000000003d1', auth: '10000000-0000-4000-8000-0000000003d1' },
};

async function zerar() {
  await q(`truncate public.tarefa_eventos, public.tarefa_checklist, public.tarefa_comentarios, public.tarefa_anexos,
                    public.tarefas, public.regras_tarefa, public.tarefa_colunas, public.tarefa_quadros,
                    public.tarefa_inbox, public.acesso_usuario restart identity cascade`);
  // A-04: o TRUNCATE ... cascade de tarefa_quadros leva junto a lista padrão de motivos.
  await q(`insert into public.tarefa_motivos_cancelamento (quadro_id, motivo, posicao)
           values (null, 'Valor', 0), (null, 'Prazo', 1), (null, 'Atendimento', 2), (null, 'Desistiu', 3)
           on conflict do nothing`);
  // Ordem: carla (chefe) antes de quem aponta para ela (FK de `chefe_id`).
  // `time_id` e o time do DP: e o que a fila sem dono compara (o `departamento_id`
  // segue como rotulo legado).
  await q(`insert into public.acesso_usuario (colaborador_id, auth_user_id, email, ativo, departamento_id, chefe_id, cargo_id, time_id) values
    ($5, $6, 'carla@promo', true,  'financeiro', null, 'coordenadora', 'financeiro'),
    ($1, $2, 'ana@promo',   true,  'financeiro', $5,   'tesoureiro',   'financeiro'),
    ($3, $4, 'bruno@promo', true,  'compras',    null, 'comprador',    'compras'),
    ($7, $8, 'dani@promo',  false, 'financeiro', $5,   'tesoureiro',   'financeiro')`,
    [P.ana.col, P.ana.auth, P.bruno.col, P.bruno.auth, P.carla.col, P.carla.auth, P.dani.col, P.dani.auth]);
}

/** Roda `fn` como `authenticated` com o login dado (ou `anon`) e desfaz no fim. */
async function como<T>(quem: { auth: string } | 'anon', fn: () => Promise<T>): Promise<T> {
  await db.query('begin');
  try {
    if (quem === 'anon') {
      await db.query('set local role anon');
    } else {
      await db.query('set local role authenticated');
      await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [quem.auth]);
    }
    return await fn();
  } finally {
    await db.query('rollback');
  }
}

/** SQL como servidor numa transação própria; devolve o hint do gatilho quando recusa. */
async function tentar(sql: string, params: unknown[] = []): Promise<{ linhas: number; hint?: string }> {
  await db.query('begin');
  try {
    const r = await db.query(sql, params);
    await db.query('commit');
    return { linhas: r.rowCount ?? 0 };
  } catch (e) {
    await db.query('rollback');
    return { linhas: 0, hint: (e as { hint?: string }).hint };
  }
}

async function quadro(campos: Record<string, unknown>): Promise<string> {
  const c = { sistema: 'finance', time_id: 'financeiro', tipo: 'time', ...campos };
  const chaves = Object.keys(c);
  const r = await q<{ id: string }>(
    `insert into public.tarefa_quadros (${chaves.join(', ')}) values (${chaves.map((_, i) => `$${i + 1}`).join(', ')}) returning id`,
    Object.values(c));
  return r[0].id;
}

async function coluna(quadroId: string, nome: string, status: string, posicao: number, limite: number | null = null): Promise<string> {
  const r = await q<{ id: string }>(
    `insert into public.tarefa_colunas (quadro_id, nome, status, posicao, limite_cartoes) values ($1, $2, $3, $4, $5) returning id`,
    [quadroId, nome, status, posicao, limite]);
  return r[0].id;
}

async function tarefa(c: { quadro: string; coluna: string | null; status: string; responsavel?: string | null; titulo?: string }): Promise<string> {
  const r = await q<{ id: string }>(
    `insert into public.tarefas (sistema, tipo, titulo, responsavel_id, criado_por_id, time_id, quadro_id, coluna_id, status)
     values ('finance', 'avulsa', $1, $2, $2, 'financeiro', $3, $4, $5) returning id`,
    [c.titulo ?? 'cartão', c.responsavel === undefined ? P.ana.col : c.responsavel, c.quadro, c.coluna, c.status]);
  return r[0].id;
}

const bancoPg: BancoTarefas = {
  async processarEvento(e) {
    return (await q<{ r: ResultadoDoEvento }>(
      'select public.tarefas_processar_evento($1, $2, $3, $4::jsonb) as r',
      [e.evento_id, e.tipo, e.origem, JSON.stringify(e.dados)]))[0].r;
  },
  async listar(f) {
    return (await q<{ r: unknown }>('select public.tarefas_api_listar($1, $2) as r', [f.responsavel_id, f.desde_seq ?? 0]))[0].r;
  },
  async atualizar(p) {
    try {
      return (await q<{ r: ResultadoAtualizacao }>(
        'select public.tarefas_api_atualizar($1, $2, $3::jsonb, $4) as r',
        [p.tarefa_id, p.versao, JSON.stringify(p.patch), p.autor_id]))[0].r;
    } catch (erro) {
      const trava = travaDoErro(erro);
      if (trava) return { ok: false, erro: trava };
      throw erro;
    }
  },
};
const api = criarHandlerApi({ segredos: [SEGREDO], banco: bancoPg, logErro: () => {} });
const inbox = criarHandlerInbox({ segredos: [SEGREDO], banco: bancoPg, logErro: () => {} });

async function postar(handler: (r: Request) => Promise<Response>, corpo: unknown) {
  const texto = JSON.stringify(corpo);
  const res = await handler(new Request('http://local/x', {
    method: 'POST', body: texto, headers: await cabecalhosAssinados(SEGREDO, texto, Date.now()),
  }));
  return { status: res.status, corpo: await res.json() };
}

const versaoDe = async (id: string) => Number((await q<{ v: string }>('select versao as v from public.tarefas where id = $1', [id]))[0].v);
const colunaDe = async (id: string) => (await q<{ coluna_id: string | null; coluna_retida_id: string | null; status: string }>(
  'select coluna_id, coluna_retida_id, status from public.tarefas where id = $1', [id]))[0];

// =============================================================================
// A-03 — vários quadros por time; quadros por cargo, departamento e rotina
// =============================================================================
Deno.test('A-03: time com 3 quadros ativos lista os 3; cargo só para quem tem o cargo; RLS por time', async () => {
  await zerar();
  const pagar = await quadro({ nome: 'Contas a Pagar', slug: 'contas-a-pagar', posicao: 0 });
  await quadro({ nome: 'Contas a Receber', slug: 'contas-a-receber', posicao: 1 });
  await quadro({ nome: 'Faturamento', slug: 'faturamento', posicao: 2 });
  await quadro({ nome: 'Arquivado', slug: 'arquivado', posicao: 3, ativo: false });
  await quadro({ nome: 'Tesouraria', slug: 'tesouraria', tipo: 'cargo', cargo_id: 'tesoureiro', posicao: 4 });
  await quadro({ nome: 'Diretoria', slug: 'diretoria', tipo: 'departamento', departamento_id: 'diretoria', posicao: 5 });
  await quadro({ nome: 'Fechamento do dia', slug: 'fechamento-do-dia', tipo: 'rotina', posicao: 6 });
  const compras = await quadro({ nome: 'Compras', slug: 'compras', time_id: 'compras' });
  await coluna(pagar, 'A pagar', 'todo', 0);
  await coluna(compras, 'Cotar', 'todo', 0);

  const visiveis = async (quem: { auth: string } | 'anon') => await como(quem, async () =>
    (await q<{ slug: string }>(`select slug from public.tarefa_quadros where ativo order by posicao, nome`)).map((r) => r.slug));

  // Carla é do financeiro sem o cargo: os 3 do time + a rotina do time.
  assertEquals(await visiveis(P.carla), ['contas-a-pagar', 'contas-a-receber', 'faturamento', 'fechamento-do-dia']);
  // Ana tem o cargo tesoureiro: ganha o quadro do cargo.
  assertEquals(await visiveis(P.ana), ['contas-a-pagar', 'contas-a-receber', 'faturamento', 'tesouraria', 'fechamento-do-dia']);
  // Bruno é de compras: não vê nenhum quadro do financeiro (RLS por time).
  assertEquals(await visiveis(P.bruno), ['compras']);
  // Conta inativa não vê nada.
  assertEquals(await visiveis(P.dani), []);
  // As colunas seguem o quadro.
  assertEquals(await como(P.bruno, async () => (await q<{ nome: string }>('select nome from public.tarefa_colunas order by nome')).map((r) => r.nome)), ['Cotar']);
  assertEquals(await como(P.carla, async () => (await q<{ nome: string }>('select nome from public.tarefa_colunas order by nome')).map((r) => r.nome)), ['A pagar']);
  // anon não tem nem o GRANT.
  let anonRecusado = false;
  try { await visiveis('anon'); } catch (e) { anonRecusado = (e as { code?: string }).code === '42501'; }
  assert(anonRecusado, 'anon não pode ler tarefa_quadros');
});

Deno.test('A-03: tarefa do quadro de um time não aparece para outro time; fila sem dono aparece para o próprio time', async () => {
  await zerar();
  const pagar = await quadro({ nome: 'Contas a Pagar', slug: 'contas-a-pagar' });
  const aPagar = await coluna(pagar, 'A pagar', 'todo', 0);
  await tarefa({ quadro: pagar, coluna: aPagar, status: 'todo', responsavel: null, titulo: 'fila do financeiro' });
  const ve = async (quem: { auth: string }) => await como(quem, async () =>
    (await q<{ titulo: string }>('select titulo from public.tarefas')).map((r) => r.titulo));
  assertEquals(await ve(P.carla), ['fila do financeiro']);
  assertEquals(await ve(P.bruno), []);
});

Deno.test('A-03: slug é único por sistema, quadro de cargo precisa do cargo_id e tipo é lista fechada', async () => {
  await zerar();
  await quadro({ nome: 'Contas a Pagar', slug: 'contas-a-pagar' });
  let duplicado = '';
  try { await quadro({ nome: 'Outro', slug: 'contas-a-pagar' }); } catch (e) { duplicado = (e as { code?: string }).code ?? ''; }
  assertEquals(duplicado, '23505');
  // Mesmo slug em OUTRO sistema é outro quadro.
  await quadro({ sistema: 'supply', nome: 'Contas a Pagar', slug: 'contas-a-pagar' });
  for (const ruim of [
    { nome: 'Sem cargo', tipo: 'cargo' },
    { nome: 'Sem departamento', tipo: 'departamento' },
    { nome: 'Tipo solto', tipo: 'projeto' },
    { nome: 'Slug feio', slug: 'Contas A Pagar' },
    { nome: 'Limite zero', limite_por_pessoa: 0 },
  ]) {
    let code = '';
    try { await quadro(ruim); } catch (e) { code = (e as { code?: string }).code ?? ''; }
    assertEquals(code, '23514', `${ruim.nome} deveria violar o check`);
  }
});

Deno.test('A-03: regra com quadro_id e coluna_id leva a tarefa nova ao quadro e à coluna indicados', async () => {
  await zerar();
  await quadro({ nome: 'Contas a Pagar', slug: 'contas-a-pagar' });
  const receber = await quadro({ nome: 'Contas a Receber', slug: 'contas-a-receber' });
  const cobrar = await coluna(receber, 'Cobrar', 'todo', 0);
  await q(`insert into public.regras_tarefa (sistema, nome, evento, tipo, titulo_modelo, time_id, quadro_id, coluna_id)
           values ('finance', 'cobrar', 'titulo.vencido', 'cobrar', 'Cobrar {cliente}', 'financeiro', $1, $2)`, [receber, cobrar]);
  const r = await postar(inbox, { evento_id: '30000000-0000-4000-8000-0000000003e1', tipo: 'titulo.vencido', origem: 'finance', dados: { cliente: 'ACME' } });
  assertEquals(r.status, 200);
  assertEquals(r.corpo.criadas.length, 1);
  const [t] = await q<{ quadro_id: string; coluna_id: string; status: string }>('select quadro_id, coluna_id, status from public.tarefas');
  assertEquals(t, { quadro_id: receber, coluna_id: cobrar, status: 'todo' });
});

Deno.test('A-03: concluir pela lista (só o status muda) leva o cartão à coluna do status no MESMO quadro; sem ela, sai da coluna', async () => {
  await zerar();
  const pagar = await quadro({ nome: 'Contas a Pagar', slug: 'contas-a-pagar' });
  const fazendo = await coluna(pagar, 'Pagando', 'doing', 0);
  const pago = await coluna(pagar, 'Pago', 'done', 1);
  const outro = await quadro({ nome: 'Faturamento', slug: 'faturamento' });
  await coluna(outro, 'Faturado', 'done', 0);       // mesma situação em outro quadro: não serve
  const t = await tarefa({ quadro: pagar, coluna: fazendo, status: 'doing' });
  assertEquals((await tentar(`update public.tarefas set status = 'done' where id = $1`, [t])).linhas, 1);
  assertEquals((await colunaDe(t)).coluna_id, pago);
  // Quadro sem coluna 'waiting': o cartão fica sem coluna, nunca numa coluna incoerente.
  const t2 = await tarefa({ quadro: pagar, coluna: fazendo, status: 'doing' });
  assertEquals((await tentar(`update public.tarefas set status = 'waiting', motivo_espera = 'fornecedor' where id = $1`, [t2])).linhas, 1);
  assertEquals((await colunaDe(t2)).coluna_id, null);
  // Trocar a coluna explicitamente para uma de status diferente continua recusado (A-02).
  const t3 = await tarefa({ quadro: pagar, coluna: fazendo, status: 'doing' });
  assertEquals((await tentar(`update public.tarefas set coluna_id = $1 where id = $2`, [pago, t3])).hint, 'coluna_incoerente');
});

// =============================================================================
// A-05 — limite por coluna no banco; limite por pessoa separado
// =============================================================================
Deno.test('A-05: coluna com limite 5 recusa o 6º cartão vindo da tela (authenticated), no INSERT e no UPDATE', async () => {
  await zerar();
  const pagar = await quadro({ nome: 'Contas a Pagar', slug: 'contas-a-pagar' });
  const aFazer = await coluna(pagar, 'A fazer', 'todo', 0);
  const conferir = await coluna(pagar, 'Conferir', 'todo', 1, 5);
  for (let i = 0; i < 5; i++) await tarefa({ quadro: pagar, coluna: conferir, status: 'todo', titulo: `c${i}` });
  const sexto = await tarefa({ quadro: pagar, coluna: aFazer, status: 'todo', titulo: 'sexto' });

  const hint = async (sql: string, params: unknown[]) => await como(P.ana, async () => {
    try { await q(sql, params); return 'passou'; } catch (e) { return (e as { hint?: string }).hint ?? String(e); }
  });
  assertEquals(await hint(`update public.tarefas set coluna_id = $1 where id = $2`, [conferir, sexto]), 'coluna_cheia');
  assertEquals(await hint(
    `insert into public.tarefas (sistema, titulo, responsavel_id, criado_por_id, time_id, quadro_id, coluna_id, status)
     values ('finance', 'novo', $1, $1, 'financeiro', $2, $3, 'todo')`, [P.ana.col, pagar, conferir]), 'coluna_cheia');
  // Reordenar DENTRO da coluna cheia não conta como entrar.
  const [primeiro] = await q<{ id: string }>(`select id from public.tarefas where titulo = 'c0'`);
  assertEquals(await hint(`update public.tarefas set posicao = 9 where id = $1`, [primeiro.id]), 'passou');
  // Saiu um, entra outro.
  await q(`update public.tarefas set coluna_id = $1 where id = $2`, [aFazer, primeiro.id]);
  assertEquals(await hint(`update public.tarefas set coluna_id = $1 where id = $2`, [conferir, sexto]), 'passou');
});

Deno.test('A-05: a API (tarefas-api) responde 422 coluna_cheia, não 500, e move quando há vaga', async () => {
  await zerar();
  const pagar = await quadro({ nome: 'Contas a Pagar', slug: 'contas-a-pagar' });
  const aFazer = await coluna(pagar, 'A fazer', 'todo', 0);
  const conferir = await coluna(pagar, 'Conferir', 'todo', 1, 1);
  const pagando = await coluna(pagar, 'Pagando', 'doing', 2);
  await tarefa({ quadro: pagar, coluna: conferir, status: 'todo' });
  const t = await tarefa({ quadro: pagar, coluna: aFazer, status: 'todo' });
  const cheia = await postar(api, { acao: 'atualizar', tarefa_id: t, versao: await versaoDe(t), autor_id: P.ana.col, patch: { coluna_id: conferir } });
  assertEquals(cheia.status, 422);
  assertEquals(cheia.corpo.erro, 'coluna_cheia');
  assertEquals((await colunaDe(t)).coluna_id, aFazer);
  // Com vaga: só coluna_id no patch, o status vem da coluna.
  const ok = await postar(api, { acao: 'atualizar', tarefa_id: t, versao: await versaoDe(t), autor_id: P.ana.col, patch: { coluna_id: pagando } });
  assertEquals(ok.status, 200);
  assertEquals(await colunaDe(t), { coluna_id: pagando, coluna_retida_id: null, status: 'doing' });
  // coluna e status que não batem: 422 coluna_incoerente.
  const incoerente = await postar(api, { acao: 'atualizar', tarefa_id: t, versao: await versaoDe(t), autor_id: P.ana.col, patch: { coluna_id: aFazer, status: 'doing' } });
  assertEquals(incoerente.status, 422);
  assertEquals(incoerente.corpo.erro, 'coluna_incoerente');
});

Deno.test('A-05: regra que aponta para coluna cheia cria a tarefa RETIDA (fora da coluna), sem perder o fato', async () => {
  await zerar();
  const pagar = await quadro({ nome: 'Contas a Pagar', slug: 'contas-a-pagar' });
  const conferir = await coluna(pagar, 'Conferir', 'todo', 0, 1);
  await tarefa({ quadro: pagar, coluna: conferir, status: 'todo', titulo: 'ocupa a vaga' });
  await q(`insert into public.regras_tarefa (sistema, nome, evento, tipo, titulo_modelo, time_id, quadro_id, coluna_id, chave_negocio)
           values ('finance', 'conferir', 'pagamento.solicitado', 'conferir', 'Conferir {compra_id}', 'financeiro', $1, $2, '{compra_id}')`,
    [pagar, conferir]);
  const e = { evento_id: '30000000-0000-4000-8000-0000000003f1', tipo: 'pagamento.solicitado', origem: 'supply', dados: { compra_id: '20000000-0000-4000-8000-0000000003f9' } };
  const r = await postar(inbox, e);
  assertEquals(r.status, 200);
  assertEquals(r.corpo.criadas.length, 1);
  assertEquals(r.corpo.retidas, [{ tarefa_id: r.corpo.criadas[0], coluna_id: conferir, motivo: 'coluna_cheia' }]);
  assertEquals(await colunaDe(r.corpo.criadas[0]), { coluna_id: null, coluna_retida_id: conferir, status: 'todo' });
  // O mesmo evento de novo continua idempotente (trava 1).
  assertEquals((await postar(inbox, e)).corpo.repetido, true);
  // Quando abre vaga e o cartão entra na coluna, a marca de retido sai.
  await q(`update public.tarefas set coluna_id = null where titulo = 'ocupa a vaga'`);
  await q(`update public.tarefas set coluna_id = $1 where id = $2`, [conferir, r.corpo.criadas[0]]);
  assertEquals(await colunaDe(r.corpo.criadas[0]), { coluna_id: conferir, coluna_retida_id: null, status: 'todo' });
});

Deno.test('A-05: coluna de concluídas com limite não enche (é histórico)', async () => {
  await zerar();
  const pagar = await quadro({ nome: 'Contas a Pagar', slug: 'contas-a-pagar' });
  const pagando = await coluna(pagar, 'Pagando', 'doing', 0);
  await coluna(pagar, 'Pago', 'done', 1, 1);
  const a = await tarefa({ quadro: pagar, coluna: pagando, status: 'doing' });
  const b = await tarefa({ quadro: pagar, coluna: pagando, status: 'doing' });
  assertEquals((await tentar(`update public.tarefas set status = 'done' where id = $1`, [a])).linhas, 1);
  assertEquals((await tentar(`update public.tarefas set status = 'done' where id = $1`, [b])).linhas, 1);
});

Deno.test('A-05: 3 colunas doing sem limite por pessoa — o gravador com 3 cartões recebe o 4º; com limite 3, o 4º é recusado', async () => {
  await zerar();
  const gravacao = await quadro({ nome: 'Gravação', slug: 'gravacao' });
  const fila = await coluna(gravacao, 'Fila', 'todo', 0);
  const laser = await coluna(gravacao, 'Laser', 'doing', 1);
  const silk = await coluna(gravacao, 'Silk', 'doing', 2);
  const uv = await coluna(gravacao, 'UV', 'doing', 3);
  await tarefa({ quadro: gravacao, coluna: laser, status: 'doing' });
  await tarefa({ quadro: gravacao, coluna: silk, status: 'doing' });
  await tarefa({ quadro: gravacao, coluna: uv, status: 'doing' });
  const quarto = await tarefa({ quadro: gravacao, coluna: fila, status: 'todo' });
  const puxar = async () => await como(P.ana, async () => {
    try { await q(`update public.tarefas set coluna_id = $1, status = 'doing' where id = $2`, [laser, quarto]); return 'passou'; }
    catch (e) { return (e as { hint?: string }).hint ?? String(e); }
  });
  // Sem limite por pessoa no quadro: o limite pessoal de 3 é da tela pessoal, não do banco.
  assertEquals(await puxar(), 'passou');
  await q(`update public.tarefa_quadros set limite_por_pessoa = 3 where id = $1`, [gravacao]);
  assertEquals(await puxar(), 'limite_por_pessoa');
  // Outra pessoa no mesmo quadro não é afetada pelas 3 da Ana.
  await q(`update public.tarefas set responsavel_id = $1, criado_por_id = $1 where id = $2`, [P.carla.col, quarto]);
  assertEquals(await como(P.carla, async () => {
    try { await q(`update public.tarefas set coluna_id = $1, status = 'doing' where id = $2`, [laser, quarto]); return 'passou'; }
    catch (e) { return (e as { hint?: string }).hint ?? String(e); }
  }), 'passou');
});

Deno.test('A-05: dois cartões disputando a última vaga ao mesmo tempo — só um entra', async () => {
  await zerar();
  const pagar = await quadro({ nome: 'Contas a Pagar', slug: 'contas-a-pagar' });
  const conferir = await coluna(pagar, 'Conferir', 'todo', 0, 1);
  const outro = new pg.Client({ connectionString: URL_DB });
  await outro.connect();
  try {
    const sql = `insert into public.tarefas (sistema, titulo, time_id, quadro_id, coluna_id, status)
                 values ('finance', $1, 'financeiro', $2, $3, 'todo')`;
    await db.query('begin');
    await db.query(sql, ['primeiro', pagar, conferir]);           // segura a trava da coluna
    await outro.query('begin');
    const segundo = outro.query(sql, ['segundo', pagar, conferir]) // espera a trava
      .then(() => 'passou', (e: unknown) => (e as { hint?: string }).hint ?? String(e));
    await new Promise((r) => setTimeout(r, 200));
    await db.query('commit');
    assertEquals(await segundo, 'coluna_cheia');
    await outro.query('rollback');
  } finally {
    await outro.end();
  }
  assertEquals(Number((await q<{ n: string }>(`select count(*) as n from public.tarefas where coluna_id = $1`, [conferir]))[0].n), 1);
});

Deno.test({
  name: 'fim (quadros)',
  fn: async () => {
    await zerar();
    await q('truncate public.acesso_usuario');
    await db.end();
  },
  sanitizeResources: false,
  sanitizeOps: false,
});
