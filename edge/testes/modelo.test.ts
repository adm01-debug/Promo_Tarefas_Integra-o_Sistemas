/**
 * Testes da migration-modelo e das edges contra um Postgres DESCARTÁVEL
 * (imagem supabase/postgres, com os papéis anon/authenticated/service_role e auth.uid()).
 *
 *   scripts/testar-banco.sh   # sobe o contêiner, aplica sql/, roda isto e derruba tudo
 *
 * Nunca aponte PROMO_TAREFAS_TESTE_DB para um banco de verdade: os testes apagam as tabelas.
 */
import pg from 'npm:pg@8.13.1';
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { cabecalhosAssinados, assinar } from '../_shared/promo-tarefas/assinatura.ts';
import { travaDoErro, type BancoTarefas, type ResultadoAtualizacao, type ResultadoDoEvento } from '../_shared/promo-tarefas/banco.ts';
import { criarHandlerInbox } from '../_shared/promo-tarefas/inbox.ts';
import { criarHandlerApi } from '../_shared/promo-tarefas/api.ts';

const URL_DB = Deno.env.get('PROMO_TAREFAS_TESTE_DB');
if (!URL_DB || !/127\.0\.0\.1|localhost/.test(URL_DB)) {
  throw new Error('PROMO_TAREFAS_TESTE_DB precisa apontar para o Postgres descartável local (scripts/testar-banco.sh)');
}

const SEGREDO = 'segredo-de-teste';
const db = new pg.Client({ connectionString: URL_DB });
await db.connect();

// --- pessoas (colaborador_id do DP V3 → auth.uid deste sistema) --------------
const P = {
  ana:    { col: '00000000-0000-4000-8000-00000000000a', auth: '10000000-0000-4000-8000-00000000000a' }, // financeiro, chefe = carla
  bruno:  { col: '00000000-0000-4000-8000-00000000000b', auth: '10000000-0000-4000-8000-00000000000b' }, // compras
  carla:  { col: '00000000-0000-4000-8000-00000000000c', auth: '10000000-0000-4000-8000-00000000000c' }, // financeiro, coordenadora
  dani:   { col: '00000000-0000-4000-8000-00000000000d', auth: '10000000-0000-4000-8000-00000000000d' }, // financeiro, INATIVA
  edu:    { col: '00000000-0000-4000-8000-00000000000e', auth: '10000000-0000-4000-8000-00000000000e' }, // financeiro, acesso VENCIDO
};

async function q<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query(sql, params)).rows as T[];
}

async function zerar() {
  await q(`truncate public.tarefa_eventos, public.tarefa_checklist, public.tarefa_comentarios, public.tarefa_anexos,
                    public.tarefas, public.regras_tarefa, public.tarefa_colunas, public.tarefa_quadros,
                    public.tarefa_inbox, public.acesso_usuario restart identity cascade`);
  // A-04: o TRUNCATE ... cascade de tarefa_quadros leva junto a lista padrão de motivos.
  await q(`insert into public.tarefa_motivos_cancelamento (quadro_id, motivo, posicao)
           values (null, 'Valor', 0), (null, 'Prazo', 1), (null, 'Atendimento', 2), (null, 'Desistiu', 3)
           on conflict do nothing`);
  // `time_id` e o time do DP (taxonomia 4.0) e e o que a fila sem dono compara.
  // Ordem: a Chefe (carla) antes de quem aponta para ela (FK de `chefe_id`).
  await q(`insert into public.acesso_usuario (colaborador_id, auth_user_id, email, ativo, valido_ate, departamento_id, chefe_id, time_id) values
    ($9, $10,'carla@promo', true,  null, 'financeiro', null, 'financeiro'),
    ($1, $2, 'ana@promo',   true,  null, 'financeiro', $9,   'financeiro'),
    ($3, $4, 'bruno@promo', true,  null, 'compras',    null, 'compras'),
    ($5, $6, 'dani@promo',  false, null, 'financeiro', $9,   'financeiro'),
    ($7, $8, 'edu@promo',   true,  now() - interval '1 day', 'financeiro', $9, 'financeiro')`,
    [P.ana.col, P.ana.auth, P.bruno.col, P.bruno.auth, P.dani.col, P.dani.auth, P.edu.col, P.edu.auth, P.carla.col, P.carla.auth]);
}

/** Roda `fn` como o papel `authenticated` com o login dado (ou `anon`), e desfaz no fim. */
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

async function regraPagarFornecedor(extra: Record<string, unknown> = {}) {
  const r = await q<{ id: string }>(
    `insert into public.regras_tarefa (sistema, nome, evento, condicao, tipo, titulo_modelo, time_id, responsavel,
       checklist_modelo, chave_negocio, conclusao, evento_conclusao, campos_travados, prioridade)
     values ('finance', 'R-01 pagar fornecedor', 'pagamento.solicitado',
       $1::jsonb, 'pagar_fornecedor', 'Pagar fornecedor {fornecedor.nome} — OC {compra_numero}, parcela {parcela}',
       'financeiro', $2::jsonb, $3::jsonb, '{compra_id}:{parcela}', 'por_evento', 'pagamento.efetuado',
       '{status}', 'high') returning id`,
    [
      JSON.stringify(extra.condicao ?? [{ campo: 'valor', op: 'lte', valor: 5000 }]),
      JSON.stringify(extra.responsavel ?? { tipo: 'fixo', colaborador_id: P.ana.col }),
      JSON.stringify([{ item: 'Conferir chave PIX', obrigatorio: true }, { item: 'Anexar comprovante' }]),
    ],
  );
  return r[0].id;
}

const COMPRA = '20000000-0000-4000-8000-000000000001';
const dadosPagamento = (extra: Record<string, unknown> = {}) => ({
  compra_id: COMPRA, compra_numero: 'OC-123', parcela: 1, valor: 4800, fornecedor: { nome: 'Gráfica X' }, ...extra,
});

/** `BancoTarefas` sobre o Postgres descartável, chamando as MESMAS funções SQL que a edge real chama. */
const bancoPg: BancoTarefas = {
  async processarEvento(e) {
    const r = await q<{ r: ResultadoDoEvento }>(
      'select public.tarefas_processar_evento($1, $2, $3, $4::jsonb) as r',
      [e.evento_id, e.tipo, e.origem, JSON.stringify(e.dados)],
    );
    return r[0].r;
  },
  async listar(f) {
    return (await q<{ r: unknown }>('select public.tarefas_api_listar($1, $2) as r', [f.responsavel_id, f.desde_seq ?? 0]))[0].r;
  },
  async atualizar(p) {
    try {
      return (await q<{ r: ResultadoAtualizacao }>(
        'select public.tarefas_api_atualizar($1, $2, $3::jsonb, $4) as r',
        [p.tarefa_id, p.versao, JSON.stringify(p.patch), p.autor_id],
      ))[0].r;
    } catch (erro) {
      const trava = travaDoErro(erro);
      if (trava) return { ok: false, erro: trava };
      throw erro;
    }
  },
};

const inbox = criarHandlerInbox({ segredos: [SEGREDO], banco: bancoPg, logErro: () => {} });
const api = criarHandlerApi({ segredos: [SEGREDO], banco: bancoPg, logErro: () => {} });

async function postar(handler: (r: Request) => Promise<Response>, corpo: unknown, segredo = SEGREDO, agoraMs = Date.now()) {
  const texto = JSON.stringify(corpo);
  const res = await handler(new Request('http://local/x', {
    method: 'POST', body: texto, headers: await cabecalhosAssinados(segredo, texto, agoraMs),
  }));
  return { status: res.status, corpo: await res.json() };
}

const contarTarefas = async () => Number((await q<{ n: string }>('select count(*) as n from public.tarefas'))[0].n);
const evento = (id: string, tipo = 'pagamento.solicitado', dados = dadosPagamento()) => ({ evento_id: id, tipo, origem: 'supply', dados });

// =============================================================================
// Critério do RB-003
// =============================================================================
Deno.test('inbox: o MESMO evento enviado 2× cria 1 tarefa (trava 1)', async () => {
  await zerar();
  await regraPagarFornecedor();
  const e = evento('30000000-0000-4000-8000-000000000001');
  const r1 = await postar(inbox, e);
  const r2 = await postar(inbox, e);
  assertEquals(r1.status, 200);
  assertEquals(r1.corpo.criadas.length, 1);
  assertEquals(r2.status, 200);
  assertEquals(r2.corpo.repetido, true);
  assertEquals(await contarTarefas(), 1);
  const [t] = await q<{ titulo: string; responsavel_id: string; status: string; prioridade: string }>('select * from public.tarefas');
  assertEquals(t.titulo, 'Pagar fornecedor Gráfica X — OC OC-123, parcela 1');
  assertEquals(t.responsavel_id, P.ana.col);
  assertEquals(t.prioridade, 'high');
  const itens = await q<{ item: string; obrigatorio: boolean }>('select item, obrigatorio from public.tarefa_checklist order by posicao');
  assertEquals(itens, [{ item: 'Conferir chave PIX', obrigatorio: true }, { item: 'Anexar comprovante', obrigatorio: false }]);
});

Deno.test('inbox: assinatura errada recebe 401 e não grava nada', async () => {
  await zerar();
  await regraPagarFornecedor();
  const r = await postar(inbox, evento('30000000-0000-4000-8000-000000000002'), 'outro-segredo');
  assertEquals(r.status, 401);
  assertEquals(r.corpo.erro, 'assinatura_invalida');
  assertEquals(await contarTarefas(), 0);
  assertEquals(Number((await q<{ n: string }>('select count(*) as n from public.tarefa_inbox'))[0].n), 0);
});

Deno.test('inbox: sem assinatura, carimbo velho e corpo adulterado → 401', async () => {
  await zerar();
  const texto = JSON.stringify(evento('30000000-0000-4000-8000-000000000003'));
  const semAssinatura = await inbox(new Request('http://local/x', { method: 'POST', body: texto }));
  assertEquals(semAssinatura.status, 401);
  const velho = await postar(inbox, evento('30000000-0000-4000-8000-000000000003'), SEGREDO, Date.now() - 10 * 60_000);
  assertEquals(velho.status, 401);
  assertEquals(velho.corpo.erro, 'fora_da_janela');
  const cab = await cabecalhosAssinados(SEGREDO, texto);
  const adulterado = await inbox(new Request('http://local/x', { method: 'POST', body: texto.replace('4800', '48000'), headers: cab }));
  assertEquals(adulterado.status, 401);
  const semSegredo = await criarHandlerInbox({ segredos: [], banco: bancoPg })(new Request('http://local/x', { method: 'POST', body: texto, headers: cab }));
  assertEquals(semSegredo.status, 500);
});

Deno.test('inbox: dois eventos DIFERENTES do mesmo fato geram 1 tarefa (trava 2)', async () => {
  await zerar();
  await regraPagarFornecedor();
  await postar(inbox, evento('30000000-0000-4000-8000-000000000004'));
  const r = await postar(inbox, evento('30000000-0000-4000-8000-000000000005'));
  assertEquals(r.corpo.repetido, false);
  assertEquals(r.corpo.criadas.length, 0);
  assertEquals(await contarTarefas(), 1);
  // outra parcela é outro fato
  await postar(inbox, evento('30000000-0000-4000-8000-000000000006', 'pagamento.solicitado', dadosPagamento({ parcela: 2 })));
  assertEquals(await contarTarefas(), 2);
});

Deno.test('inbox: condição da regra (valor <= 5000) decide se cria', async () => {
  await zerar();
  await regraPagarFornecedor();
  const r = await postar(inbox, evento('30000000-0000-4000-8000-000000000007', 'pagamento.solicitado', dadosPagamento({ valor: 5001 })));
  assertEquals(r.corpo.criadas.length, 0);
  assertEquals(await contarTarefas(), 0);
});

Deno.test('inbox: pagamento.efetuado fecha a tarefa; o 2º efetuado não faz nada (trava 3)', async () => {
  await zerar();
  await regraPagarFornecedor();
  await postar(inbox, evento('30000000-0000-4000-8000-000000000008'));
  // o checklist obrigatório não segura a conclusão por evento (o fato já aconteceu lá fora)
  const ef1 = await postar(inbox, evento('30000000-0000-4000-8000-000000000009', 'pagamento.efetuado'));
  const ef2 = await postar(inbox, evento('30000000-0000-4000-8000-00000000000a', 'pagamento.efetuado'));
  assertEquals(ef1.corpo.concluidas.length, 1);
  assertEquals(ef2.corpo.concluidas.length, 0);
  const [t] = await q<{ status: string; concluida_em: string | null }>('select status, concluida_em from public.tarefas');
  assertEquals(t.status, 'done');
  assert(t.concluida_em);
});

Deno.test('inbox: envelope inválido → 422 no formato único, e nada é criado', async () => {
  await zerar();
  const semUuid = await postar(inbox, { evento_id: 'x', tipo: 'pagamento.solicitado' });
  assertEquals(semUuid.status, 422);
  assertEquals(semUuid.corpo.erro, 'evento_id_invalido');
  assertEquals(semUuid.corpo.codigo, 'evento_id_invalido');
  assertEquals(semUuid.corpo.campos, [{ campo: 'evento_id', motivo: 'formato_invalido', mensagem: 'formato inválido' }]);
  const semPonto = await postar(inbox, { evento_id: '30000000-0000-4000-8000-00000000000b', tipo: 'semponto' });
  assertEquals(semPonto.status, 422);
  assertEquals(semPonto.corpo.erro, 'tipo_invalido');
  assertEquals(await contarTarefas(), 0);
});

// =============================================================================
// Travas no banco
// =============================================================================
Deno.test('trava: tarefa "por evento" não fecha à mão, nem pelo dono, nem pela API', async () => {
  await zerar();
  await regraPagarFornecedor();
  await postar(inbox, evento('30000000-0000-4000-8000-00000000000c'));
  const [t] = await q<{ id: string; versao: string }>('select id, versao from public.tarefas');
  await assertRejects(() => como(P.ana, () => q(`update public.tarefas set status = 'done' where id = $1`, [t.id])), Error, 'só conclui pelo evento');
  const r = await postar(api, { acao: 'atualizar', tarefa_id: t.id, versao: Number(t.versao), autor_id: P.ana.col, patch: { prazo: '2026-12-10T12:00:00Z' } });
  assertEquals(r.status, 200); // prazo pode
  const travado = await postar(api, { acao: 'atualizar', tarefa_id: t.id, versao: r.corpo.versao, autor_id: P.ana.col, patch: { status: 'done' } });
  assertEquals(travado.status, 422);
  assertEquals(travado.corpo.erro, 'campo_travado'); // a regra travou `status`
  assertEquals(travado.corpo.codigo, 'campo_travado');
  assertEquals(travado.corpo.ok, false);
  assertEquals(travado.corpo.campos.map((c: { campo: string; motivo: string }) => [c.campo, c.motivo]), [['patch.status', 'regra_de_negocio']]);
});

Deno.test('trava: item obrigatório do checklist pendente impede concluir à mão', async () => {
  await zerar();
  const [t] = await q<{ id: string }>(`insert into public.tarefas (sistema, titulo, responsavel_id, criado_por_id) values ('finance', 'Manual', $1, $1) returning id`, [P.ana.col]);
  await q(`insert into public.tarefa_checklist (tarefa_id, item, obrigatorio) values ($1, 'Validar', true)`, [t.id]);
  await assertRejects(() => como(P.ana, () => q(`update public.tarefas set status = 'done' where id = $1`, [t.id])), Error, 'obrigatório pendente');
  await q(`update public.tarefa_checklist set feito = true where tarefa_id = $1`, [t.id]);
  await como(P.ana, () => q(`update public.tarefas set status = 'done' where id = $1`, [t.id]));
});

Deno.test('api: versão velha perde (409); campo fora da lista (422); listar devolve tarefas e histórico', async () => {
  await zerar();
  const [t] = await q<{ id: string }>(`insert into public.tarefas (sistema, titulo, responsavel_id, criado_por_id) values ('finance', 'Manual', $1, $1) returning id`, [P.ana.col]);
  const ok = await postar(api, { acao: 'atualizar', tarefa_id: t.id, versao: 1, autor_id: P.ana.col, patch: { status: 'doing' } });
  assertEquals(ok.status, 200);
  assertEquals(ok.corpo.versao, 2);
  const velha = await postar(api, { acao: 'atualizar', tarefa_id: t.id, versao: 1, autor_id: P.ana.col, patch: { status: 'todo' } });
  assertEquals(velha.status, 409);
  const proibido = await postar(api, { acao: 'atualizar', tarefa_id: t.id, versao: 2, autor_id: P.ana.col, patch: { responsavel_id: P.bruno.col } });
  assertEquals(proibido.status, 422);
  assertEquals(proibido.corpo.erro, 'campo_nao_permitido');
  assertEquals(proibido.corpo.campos.map((c: { campo: string; motivo: string }) => [c.campo, c.motivo]), [['patch.responsavel_id', 'nao_previsto']]);
  const lista = await postar(api, { acao: 'listar', responsavel_id: P.ana.col, desde_seq: 0 });
  assertEquals(lista.status, 200);
  assertEquals(lista.corpo.tarefas.length, 1);
  assertEquals(lista.corpo.eventos.map((e: { tipo: string }) => e.tipo), ['tarefa.criada', 'tarefa.atualizada']);
  assertEquals(lista.corpo.eventos[1].autor_id, P.ana.col);
  const naoAssinado = await api(new Request('http://local/x', { method: 'POST', body: '{"acao":"listar"}' }));
  assertEquals(naoAssinado.status, 401);
});

// =============================================================================
// Quem vê o quê (RLS com tarefas_meu_colaborador_id)
// =============================================================================
Deno.test('RLS: responsável e chefe veem; outro departamento, inativo, vencido e anon não', async () => {
  await zerar();
  await regraPagarFornecedor();
  await postar(inbox, evento('30000000-0000-4000-8000-00000000000d'));
  const ver = (quem: { auth: string } | 'anon') => como(quem, () => q('select id from public.tarefas')).then((r) => r.length);
  assertEquals(await ver(P.ana), 1, 'responsável');
  assertEquals(await ver(P.carla), 1, 'chefe imediata do responsável');
  assertEquals(await ver(P.bruno), 0, 'outro departamento');
  assertEquals(await ver(P.dani), 0, 'conta inativa (K5)');
  assertEquals(await ver(P.edu), 0, 'acesso vencido');
  await assertRejects(() => ver('anon'), Error, 'permission denied');
});

Deno.test('RLS: fila sem dono aparece para o time dela, não para os outros', async () => {
  await zerar();
  await regraPagarFornecedor({ responsavel: { tipo: 'fila' } });
  await postar(inbox, evento('30000000-0000-4000-8000-00000000000e'));
  const ver = (quem: { auth: string }) => como(quem, () => q('select id from public.tarefas')).then((r) => r.length);
  assertEquals(await ver(P.ana), 1);
  assertEquals(await ver(P.bruno), 0);
});

Deno.test('RLS: o app não lê a inbox, não roda a função do inbox, não apaga e não forja tarefa de regra', async () => {
  await zerar();
  const regra = await regraPagarFornecedor();
  await postar(inbox, evento('30000000-0000-4000-8000-00000000000f'));
  await assertRejects(() => como(P.ana, () => q('select * from public.tarefa_inbox')), Error, 'permission denied');
  await assertRejects(
    () => como(P.ana, () => q(`select public.tarefas_processar_evento(gen_random_uuid(), 'pagamento.solicitado', 'x', '{}'::jsonb)`)),
    Error, 'permission denied');
  await assertRejects(() => como(P.ana, () => q('delete from public.tarefas')), Error, 'permission denied');
  await assertRejects(
    () => como(P.ana, () => q(`insert into public.tarefas (sistema, titulo, criado_por_id, regra_id) values ('finance', 'forjada', $1, $2)`, [P.ana.col, regra])),
    Error, 'permission denied');
  // criar tarefa manual em nome de outra pessoa: barrado
  await assertRejects(
    () => como(P.ana, () => q(`insert into public.tarefas (sistema, titulo, criado_por_id) values ('finance', 'x', $1)`, [P.bruno.col])),
    Error, 'row-level security');
  // criar a própria: ok
  await como(P.ana, () => q(`insert into public.tarefas (sistema, titulo, criado_por_id, responsavel_id) values ('finance', 'minha', $1, $1)`, [P.ana.col]));
});

Deno.test('RLS: comentário só como si mesmo e em tarefa que vê', async () => {
  await zerar();
  const [t] = await q<{ id: string }>(`insert into public.tarefas (sistema, titulo, responsavel_id, criado_por_id) values ('finance', 'X', $1, $1) returning id`, [P.ana.col]);
  await como(P.ana, () => q(`insert into public.tarefa_comentarios (tarefa_id, autor_id, texto) values ($1, $2, 'ok')`, [t.id, P.ana.col]));
  await assertRejects(
    () => como(P.ana, () => q(`insert into public.tarefa_comentarios (tarefa_id, autor_id, texto) values ($1, $2, 'falso')`, [t.id, P.bruno.col])),
    Error, 'row-level security');
  await assertRejects(
    () => como(P.bruno, () => q(`insert into public.tarefa_comentarios (tarefa_id, autor_id, texto) values ($1, $2, 'intruso')`, [t.id, P.bruno.col])),
    Error, 'row-level security');
});

Deno.test('assinatura: rotação aceita o segredo antigo enquanto ele estiver na lista', async () => {
  const texto = '{"a":1}';
  const ts = String(Math.floor(Date.now() / 1000));
  const { conferirAssinatura } = await import('../_shared/promo-tarefas/assinatura.ts');
  const r = await conferirAssinatura({ segredos: ['novo', 'antigo'], assinatura: await assinar('antigo', ts, texto), timestamp: ts, corpo: texto });
  assertEquals(r.ok, true);
});

Deno.test('modelo: toda chave estrangeira de public tem índice inteiro começando por ela', async () => {
  // Índice parcial não conta: a conferência da chave estrangeira não usa o predicado.
  const sem = await q<{ fk: string }>(`
    select c.conrelid::regclass::text || '.' || c.conname as fk
      from pg_constraint c
      join pg_class r on r.oid = c.conrelid
      join pg_namespace n on n.oid = r.relnamespace
     where c.contype = 'f' and n.nspname = 'public'
       and not exists (
         select 1 from pg_index i
          where i.indrelid = c.conrelid and i.indisvalid and i.indpred is null
            and (i.indkey::int2[])[0:cardinality(c.conkey) - 1] @> c.conkey
            and c.conkey @> (i.indkey::int2[])[0:cardinality(c.conkey) - 1])
     order by 1`);
  assertEquals(sem.map((l) => l.fk), []);
});

Deno.test({ name: 'fim: fecha a conexão', fn: async () => { await db.end(); }, sanitizeResources: false, sanitizeOps: false });
