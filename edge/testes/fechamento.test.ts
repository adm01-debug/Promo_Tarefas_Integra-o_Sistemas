/**
 * Plano 200, etapas A-04 (perda com motivo obrigatório da lista fechada do
 * quadro) e A-06 (resultado ao concluir, cronômetro, anexos conferidos e
 * histórico do painel), contra o Postgres DESCARTÁVEL que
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

// ana: financeiro · carla: financeiro, chefe da ana · bruno: compras
const P = {
  ana:   { col: '00000000-0000-4000-8000-0000000004a1', auth: '10000000-0000-4000-8000-0000000004a1' },
  bruno: { col: '00000000-0000-4000-8000-0000000004b1', auth: '10000000-0000-4000-8000-0000000004b1' },
  carla: { col: '00000000-0000-4000-8000-0000000004c1', auth: '10000000-0000-4000-8000-0000000004c1' },
};
const HASH = 'a'.repeat(64);

async function zerar() {
  await q(`truncate public.tarefa_eventos, public.tarefa_checklist, public.tarefa_comentarios, public.tarefa_anexos,
                    public.tarefas, public.regras_tarefa, public.tarefa_colunas, public.tarefa_quadros,
                    public.tarefa_inbox, public.acesso_usuario, storage.objects restart identity cascade`);
  await q(`insert into public.tarefa_motivos_cancelamento (quadro_id, motivo, posicao)
           values (null, 'Valor', 0), (null, 'Prazo', 1), (null, 'Atendimento', 2), (null, 'Desistiu', 3)
           on conflict do nothing`);
  // Ordem: carla (chefe) antes de ana, que aponta para ela (FK de `chefe_id`).
  await q(`insert into public.acesso_usuario (colaborador_id, auth_user_id, email, ativo, departamento_id, chefe_id) values
    ($5, $6, 'carla@promo', true, 'financeiro', null),
    ($1, $2, 'ana@promo',   true, 'financeiro', $5),
    ($3, $4, 'bruno@promo', true, 'compras',    null)`,
    [P.ana.col, P.ana.auth, P.bruno.col, P.bruno.auth, P.carla.col, P.carla.auth]);
}

/** Roda `fn` como `authenticated` com o login dado e desfaz no fim. */
async function como<T>(quem: { auth: string }, fn: () => Promise<T>): Promise<T> {
  await db.query('begin');
  try {
    await db.query('set local role authenticated');
    await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [quem.auth]);
    return await fn();
  } finally {
    await db.query('rollback');
  }
}

/** Erro (hint ou code) de um SQL dentro de um savepoint, sem quebrar a transação de `como`. */
async function recusa(sql: string, params: unknown[] = []): Promise<string | null> {
  await db.query('savepoint s');
  try {
    await db.query(sql, params);
    await db.query('release savepoint s');
    return null;
  } catch (e) {
    await db.query('rollback to savepoint s');
    const err = e as { hint?: string; code?: string };
    // A imagem supabase/postgres troca o hint de privilégio negado por uma
    // sugestão de GRANT; esses casos são verificados pelo SQLSTATE (42501), e o
    // hint sugerido mascararia o código. Os gatilhos mandam o seu próprio hint.
    if (err.hint?.startsWith('Grant the required privileges')) return err.code ?? 'erro';
    return err.hint ?? err.code ?? 'erro';
  }
}

async function quadro(campos: Record<string, unknown> = {}): Promise<string> {
  const c = { sistema: 'finance', time_id: 'financeiro', nome: 'Contas a Pagar', ...campos };
  const chaves = Object.keys(c);
  return (await q<{ id: string }>(
    `insert into public.tarefa_quadros (${chaves.join(', ')}) values (${chaves.map((_, i) => `$${i + 1}`).join(', ')}) returning id`,
    Object.values(c)))[0].id;
}

async function regra(): Promise<string> {
  return (await q<{ id: string }>(
    `insert into public.regras_tarefa (sistema, nome, evento, tipo, titulo_modelo, time_id, chave_negocio, conclusao, evento_conclusao)
     values ('finance', 'pagar', 'compra.emitida', 'pagar', 'Pagar {compra_id}', 'financeiro', '{compra_id}', 'manual', 'pagamento.efetuado')
     returning id`))[0].id;
}

async function tarefa(c: { quadro?: string | null; regra?: string | null; status?: string; responsavel?: string } = {}): Promise<string> {
  return (await q<{ id: string }>(
    `insert into public.tarefas (sistema, titulo, responsavel_id, criado_por_id, time_id, quadro_id, regra_id, status)
     values ('finance', 'cartão', $1, $2, 'financeiro', $3, $4, $5) returning id`,
    [c.responsavel ?? P.ana.col, c.regra ? null : (c.responsavel ?? P.ana.col), c.quadro ?? null, c.regra ?? null, c.status ?? 'todo']))[0].id;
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

const linha = async (id: string) => (await q<Record<string, unknown>>('select * from public.tarefas where id = $1', [id]))[0];

// =============================================================================
// A-04 — perda com motivo obrigatório (lista fechada do quadro)
// =============================================================================
Deno.test('A-04: cancelar sem motivo é recusado na tela, na API e no servidor; motivo fora da lista também', async () => {
  await zerar();
  const id = await tarefa();
  await como(P.ana, async () => {
    assertEquals(await recusa(`update public.tarefas set status = 'cancelled' where id = $1`, [id]), 'motivo_cancelamento_obrigatorio');
    assertEquals(await recusa(`update public.tarefas set status = 'cancelled', motivo_cancelamento = '  ' where id = $1`, [id]), 'motivo_cancelamento_obrigatorio');
    assertEquals(await recusa(`update public.tarefas set status = 'cancelled', motivo_cancelamento = 'caro' where id = $1`, [id]), 'motivo_cancelamento_invalido');
    // Nascer cancelada também exige motivo (robô, importação).
    assertEquals(await recusa(
      `insert into public.tarefas (sistema, titulo, criado_por_id, responsavel_id, status) values ('finance', 'x', $1, $1, 'cancelled')`,
      [P.ana.col]), 'motivo_cancelamento_obrigatorio');
  });
  // Servidor (service_role / dono) passa pela MESMA trava.
  let erro: { hint?: string } | null = null;
  try { await q(`update public.tarefas set status = 'cancelled' where id = $1`, [id]); } catch (e) { erro = e as { hint?: string }; }
  assertEquals(erro?.hint, 'motivo_cancelamento_obrigatorio');

  const v = Number((await linha(id)).versao);
  const semMotivo = await postar(api, { acao: 'atualizar', tarefa_id: id, versao: v, autor_id: P.ana.col, patch: { status: 'cancelled' } });
  assertEquals(semMotivo.status, 422);
  assertEquals(semMotivo.corpo.erro, 'motivo_cancelamento_obrigatorio');
  const fora = await postar(api, { acao: 'atualizar', tarefa_id: id, versao: v, autor_id: P.ana.col,
    patch: { status: 'cancelled', motivo_cancelamento: 'caro' } });
  assertEquals(fora.status, 422);
  assertEquals(fora.corpo.erro, 'motivo_cancelamento_invalido');
  const ok = await postar(api, { acao: 'atualizar', tarefa_id: id, versao: v, autor_id: P.ana.col,
    patch: { status: 'cancelled', motivo_cancelamento: 'prazo' } });
  assertEquals(ok.status, 200);
  const t = await linha(id);
  assertEquals(t.status, 'cancelled');
  assertEquals(t.motivo_cancelamento, 'Prazo', 'grava com a grafia da lista');
  const ev = await q<{ dados: Record<string, unknown> }>(
    `select dados from public.tarefa_eventos where tarefa_id = $1 and tipo = 'tarefa.cancelada'`, [id]);
  assertEquals(ev[0].dados.motivo_cancelamento, 'Prazo', 'o histórico do painel mostra o motivo');
});

Deno.test('A-04: quadro com lista própria usa só ela; motivo inativo não vale; reabrir limpa o motivo', async () => {
  await zerar();
  const qd = await quadro();
  await q(`insert into public.tarefa_motivos_cancelamento (quadro_id, motivo, posicao, ativo) values
           ($1, 'Fornecedor sem estoque', 0, true), ($1, 'Pedido duplicado', 1, true), ($1, 'Antigo', 2, false)`, [qd]);
  const id = await tarefa({ quadro: qd });
  const semQuadro = await tarefa();
  await como(P.ana, async () => {
    assertEquals(await recusa(`update public.tarefas set status = 'cancelled', motivo_cancelamento = 'Valor' where id = $1`, [id]),
      'motivo_cancelamento_invalido', 'a lista padrão não vale no quadro que tem a própria');
    assertEquals(await recusa(`update public.tarefas set status = 'cancelled', motivo_cancelamento = 'Antigo' where id = $1`, [id]),
      'motivo_cancelamento_invalido');
    assertEquals(await recusa(`update public.tarefas set status = 'cancelled', motivo_cancelamento = 'Fornecedor sem estoque' where id = $1`, [id]), null);
    assertEquals(await recusa(`update public.tarefas set status = 'cancelled', motivo_cancelamento = 'Pedido duplicado' where id = $1`, [semQuadro]),
      'motivo_cancelamento_invalido', 'tarefa sem quadro usa a lista padrão');
  });
  await q(`update public.tarefas set status = 'cancelled', motivo_cancelamento = 'Pedido duplicado' where id = $1`, [id]);
  await q(`update public.tarefas set status = 'todo' where id = $1`, [id]);
  assertEquals((await linha(id)).motivo_cancelamento, null, 'reabrir limpa: cancelar de novo pede motivo novo');
  let erro: { hint?: string } | null = null;
  try { await q(`update public.tarefas set status = 'cancelled' where id = $1`, [id]); } catch (e) { erro = e as { hint?: string }; }
  assertEquals(erro?.hint, 'motivo_cancelamento_obrigatorio');
});

Deno.test('A-04: a lista do quadro só aparece para quem vê o quadro; a padrão para todo colaborador ativo', async () => {
  await zerar();
  const qd = await quadro();
  await q(`insert into public.tarefa_motivos_cancelamento (quadro_id, motivo) values ($1, 'Fornecedor sem estoque')`, [qd]);
  const lista = () => q<{ motivo: string }>(`select motivo from public.tarefa_motivos_cancelamento where ativo order by quadro_id nulls first, posicao`);
  const daAna = await como(P.ana, lista);
  assertEquals(daAna.map((m) => m.motivo), ['Valor', 'Prazo', 'Atendimento', 'Desistiu', 'Fornecedor sem estoque']);
  const doBruno = await como(P.bruno, lista);
  assertEquals(doBruno.map((m) => m.motivo), ['Valor', 'Prazo', 'Atendimento', 'Desistiu'], 'compras não vê a lista do quadro do financeiro');
  const escrever = await como(P.ana, () => recusa(`insert into public.tarefa_motivos_cancelamento (motivo) values ('qualquer')`));
  assertEquals(escrever, '42501', 'a lista é configuração: o app não grava');
  const apagar = await como(P.ana, () => recusa(`delete from public.tarefa_motivos_cancelamento`));
  assertEquals(apagar, '42501', 'nada é apagado');
});

// =============================================================================
// A-06 — resultado, cronômetro, anexos e histórico
// =============================================================================
Deno.test('A-06: tarefa de regra só conclui com resultado; a própria não precisa; o quadro pode exigir de todas ou de nenhuma', async () => {
  await zerar();
  const r = await regra();
  const deRegra = await tarefa({ regra: r });
  const propria = await tarefa();
  await como(P.ana, async () => {
    assertEquals(await recusa(`update public.tarefas set status = 'done' where id = $1`, [deRegra]), 'resultado_obrigatorio');
    assertEquals(await recusa(`update public.tarefas set status = 'done', resultado = ' ' where id = $1`, [deRegra]), 'resultado_obrigatorio');
    assertEquals(await recusa(`update public.tarefas set status = 'done', resultado = 'Pago no Itaú' where id = $1`, [deRegra]), null);
    assertEquals(await recusa(`update public.tarefas set status = 'done' where id = $1`, [propria]), null);
  });
  const v = Number((await linha(deRegra)).versao);
  const api1 = await postar(api, { acao: 'atualizar', tarefa_id: deRegra, versao: v, autor_id: P.ana.col, patch: { status: 'done' } });
  assertEquals(api1.status, 422);
  assertEquals(api1.corpo.erro, 'resultado_obrigatorio');
  const api2 = await postar(api, { acao: 'atualizar', tarefa_id: deRegra, versao: v, autor_id: P.ana.col,
    patch: { status: 'done', resultado: 'Pago, comprovante anexo' } });
  assertEquals(api2.status, 200);
  const ev = await q<{ dados: Record<string, unknown> }>(
    `select dados from public.tarefa_eventos where tarefa_id = $1 and tipo = 'tarefa.concluida'`, [deRegra]);
  assertEquals(ev[0].dados.resultado, 'Pago, comprovante anexo');

  const sempre = await quadro({ nome: 'Faturamento', exigir_resultado: 'sempre' });
  const nunca = await quadro({ nome: 'Rotina', exigir_resultado: 'nunca' });
  const propriaSempre = await tarefa({ quadro: sempre });
  const regraNunca = await tarefa({ quadro: nunca, regra: r });
  await como(P.ana, async () => {
    assertEquals(await recusa(`update public.tarefas set status = 'done' where id = $1`, [propriaSempre]), 'resultado_obrigatorio');
    assertEquals(await recusa(`update public.tarefas set status = 'done' where id = $1`, [regraNunca]), null);
  });
  let invalido: { code?: string } | null = null;
  try { await q(`update public.tarefa_quadros set exigir_resultado = 'talvez' where id = $1`, [sempre]); } catch (e) { invalido = e as { code?: string }; }
  assertEquals(invalido?.code, '23514');
});

Deno.test('A-06: concluir pelo evento grava o resultado sozinho (o evento não é barrado)', async () => {
  await zerar();
  await regra();
  const compra = '00000000-0000-4000-8000-00000000c0a1';
  const criou = await postar(inbox, { evento_id: crypto.randomUUID(), tipo: 'compra.emitida', origem: 'promo-supply', dados: { compra_id: compra } });
  assertEquals(criou.status, 200);
  const id = criou.corpo.criadas[0] as string;
  const fechou = await postar(inbox, { evento_id: crypto.randomUUID(), tipo: 'pagamento.efetuado', origem: 'promo-finance', dados: { compra_id: compra } });
  assertEquals(fechou.status, 200);
  const t = await linha(id);
  assertEquals(t.status, 'done');
  assertEquals(t.resultado, 'Concluída pelo evento pagamento.efetuado');
});

Deno.test('A-06: cronômetro inicia, pausa e soma; lançar à mão; outro time não mexe; o app não grava o tempo direto', async () => {
  await zerar();
  const id = await tarefa();
  const cron = (acao: string, min: number | null = null) =>
    q<{ r: Record<string, unknown> }>('select public.tarefas_cronometro($1, $2, $3) as r', [id, acao, min]);
  await como(P.ana, async () => {
    await cron('iniciar');
    // Simula 25 min rodando (como dono, dentro da mesma transação).
    await q(`reset role`);
    await q(`update public.tarefas set cronometro_iniciado_em = now() - interval '25 minutes' where id = $1`, [id]);
    await q(`set local role authenticated`);
    const pausa = (await cron('pausar'))[0].r;
    assertEquals(pausa.tempo_gasto_minutos, 25);
    assertEquals(pausa.cronometro_iniciado_em, null);
    const lancou = (await cron('lancar', 10))[0].r;
    assertEquals(lancou.tempo_gasto_minutos, 35);
    assertEquals(await recusa(`select public.tarefas_cronometro($1, 'lancar', 5000)`, [id]), 'minutos_invalidos');
    assertEquals(await recusa(`update public.tarefas set tempo_gasto_minutos = 999 where id = $1`, [id]), '42501');
    assertEquals(await recusa(`update public.tarefas set estimativa_minutos = 60 where id = $1`, [id]), null);
    const hist = await q<{ dados: Record<string, unknown> }>(
      `select dados from public.tarefa_eventos where tarefa_id = $1 order by seq`, [id]);
    const passos = hist.map((h) => h.dados.cronometro ?? (h.dados.tempo_gasto_minutos !== undefined ? `+${h.dados.tempo_gasto_minutos}` : null)).filter(Boolean);
    assertEquals(passos, ['iniciado', 'pausado', '+35'], 'cada passo do cronômetro fica no histórico');
  });
  assertEquals(await como(P.bruno, () => recusa(`select public.tarefas_cronometro($1, 'iniciar')`, [id])), 'sem_permissao');
  // Concluir com o cronômetro rodando pausa e soma.
  await q(`update public.tarefas set cronometro_iniciado_em = now() - interval '5 minutes', tempo_gasto_minutos = 0 where id = $1`, [id]);
  await q(`update public.tarefas set status = 'done' where id = $1`, [id]);
  const t = await linha(id);
  assertEquals(t.cronometro_iniciado_em, null);
  assertEquals(t.tempo_gasto_minutos, 5);
  assertEquals(await como(P.ana, () => recusa(`select public.tarefas_cronometro($1, 'iniciar')`, [id])), 'tarefa_fechada');
});

Deno.test('A-06: anexo com nome, até 25 MB, SHA-256 e caminho da tarefa; Storage só para quem vê/edita a tarefa', async () => {
  await zerar();
  const id = await tarefa();
  const anexar = (tam: number, hash: string, caminho: string, nome = 'nota.pdf') => recusa(
    `insert into public.tarefa_anexos (tarefa_id, caminho, nome, tipo, tamanho_bytes, hash_sha256, enviado_por_id)
     values ($1, $2, $3, 'application/pdf', $4, $5, $6)`, [id, caminho, nome, tam, hash, P.ana.col]);
  await como(P.ana, async () => {
    assertEquals(await anexar(1024, HASH, `${id}/${HASH}-nota.pdf`), null);
    assertEquals(await anexar(26214401, HASH, `${id}/${HASH}-grande.pdf`), '23514', 'acima de 25 MB');
    assertEquals(await anexar(1024, 'xyz', `${id}/xyz-nota.pdf`), '23514', 'hash que não é SHA-256');
    assertEquals(await anexar(1024, HASH, `outra/${HASH}-nota.pdf`), '23514', 'caminho fora da pasta da tarefa');
    assertEquals(await anexar(1024, HASH, `${id}/${HASH}-x`, ' '), '23514', 'sem nome');
    assertEquals(await recusa(`delete from public.tarefa_anexos`), '42501', 'anexo não se apaga');
    assertEquals(await recusa(`insert into storage.objects (bucket_id, name) values ('tarefas-anexos', $1)`, [`${id}/${HASH}-nota.pdf`]), null);
    assertEquals((await q(`select 1 from storage.objects where bucket_id = 'tarefas-anexos'`)).length, 1);
  });
  await q(`insert into storage.objects (bucket_id, name) values ('tarefas-anexos', $1)`, [`${id}/${HASH}-nota.pdf`]);
  await como(P.bruno, async () => {
    assertEquals(await recusa(`insert into storage.objects (bucket_id, name) values ('tarefas-anexos', $1)`, [`${id}/${HASH}-b.pdf`]), '42501');
    assertEquals((await q(`select 1 from storage.objects where bucket_id = 'tarefas-anexos'`)).length, 0, 'compras não lê o arquivo do financeiro');
    assertEquals(await recusa(`insert into storage.objects (bucket_id, name) values ('tarefas-anexos', 'sem-uuid/arquivo')`), '42501');
  });
  const bucket = await q<{ public: boolean; file_size_limit: string }>(`select public, file_size_limit from storage.buckets where id = 'tarefas-anexos'`);
  assertEquals(bucket[0].public, false);
  assertEquals(Number(bucket[0].file_size_limit), 26214400);
});

Deno.test('A-06: comentário com menção e histórico do painel seguem a tarefa (RLS)', async () => {
  await zerar();
  const id = await tarefa();
  await como(P.ana, async () => {
    assertEquals(await recusa(`insert into public.tarefa_comentarios (tarefa_id, autor_id, texto, mencoes) values ($1, $2, '@Carla confere?', $3)`,
      [id, P.ana.col, [P.carla.col]]), null);
    assertEquals(await recusa(`insert into public.tarefa_comentarios (tarefa_id, autor_id, texto) values ($1, $2, 'em nome de outra')`,
      [id, P.carla.col]), '42501');
  });
  await q(`insert into public.tarefa_comentarios (tarefa_id, autor_id, texto) values ($1, $2, 'ok')`, [id, P.ana.col]);
  assertEquals((await como(P.carla, () => q(`select 1 from public.tarefa_comentarios where tarefa_id = $1`, [id]))).length, 1, 'chefe lê');
  assertEquals((await como(P.bruno, () => q(`select 1 from public.tarefa_comentarios where tarefa_id = $1`, [id]))).length, 0);
  assertEquals((await como(P.bruno, () => q(`select 1 from public.tarefa_eventos where tarefa_id = $1`, [id]))).length, 0);
  assert((await como(P.ana, () => q(`select 1 from public.tarefa_eventos where tarefa_id = $1`, [id]))).length >= 1);
});

Deno.test('fim (fechamento)', async () => {
  await zerar();
  await db.end();
});
