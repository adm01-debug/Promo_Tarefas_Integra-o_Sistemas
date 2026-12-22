/**
 * Plano 200, etapas A-19 (robô por coluna: gatilho, fila, tentativas, cascata),
 * A-20 (as ações), A-21 (condição em árvore) e A-22 (mover por evento), contra os
 * Postgres DESCARTÁVEIS que `scripts/testar-banco.sh` sobe (sql/*.sql aplicado 2×).
 * O banco de tarefas faz o papel do Champions; o de origem, do Finance (outro sistema).
 *
 * Nunca aponte PROMO_TAREFAS_TESTE_DB nem PROMO_EVENTOS_TESTE_DB_ORIGEM para um banco
 * de verdade: os testes apagam as tabelas.
 */
import pg from 'npm:pg@8.13.1';
import { assert, assertEquals } from 'jsr:@std/assert@1';

const URL_DB = Deno.env.get('PROMO_TAREFAS_TESTE_DB');
const URL_OUTRO = Deno.env.get('PROMO_EVENTOS_TESTE_DB_ORIGEM');
for (const u of [URL_DB, URL_OUTRO]) {
  if (!u || !/127\.0\.0\.1|localhost/.test(u)) {
    throw new Error('PROMO_TAREFAS_TESTE_DB e PROMO_EVENTOS_TESTE_DB_ORIGEM precisam apontar para o Postgres descartável local');
  }
}
const db = new pg.Client({ connectionString: URL_DB });
const outro = new pg.Client({ connectionString: URL_OUTRO });
await db.connect();
await outro.connect();

type Linha = Record<string, unknown>;
async function q<T = Linha>(sql: string, params: unknown[] = [], c: pg.Client = db): Promise<T[]> {
  return (await c.query(sql, params)).rows as T[];
}
const um = async <T = Linha>(sql: string, params: unknown[] = [], c: pg.Client = db) => (await q<T>(sql, params, c))[0];

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const auth = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
// comercial: vera (vendedora), rui (conferente), cora (coordenadora). financeiro (outro sistema): fia (faturista).
const P = { vera: id(901), rui: id(902), cora: id(903), fia: id(911) };

let seqEvento = 0;
const novoEvento = () => `30000000-0000-4000-8000-${String(++seqEvento).padStart(12, '0')}`;

const TABELAS = `public.tarefa_robo_passos, public.tarefa_robo_execucoes, public.tarefa_robo_versoes, public.tarefa_robos,
  public.tarefa_modelos_aviso, public.tarefa_eventos, public.tarefa_checklist, public.tarefa_comentarios,
  public.tarefa_anexos, public.tarefa_papeis_vagos, public.tarefas, public.regras_tarefa, public.tarefa_motivos_cancelamento,
  public.tarefa_colunas, public.tarefa_quadros, public.tarefa_inbox, public.acesso_usuario, public.acesso_papeis,
  public.tarefa_rodizio_posicao, public.outbox_entregas, public.outbox, public.evento_destinos, public.evento_publicacao_falha,
  public.evento_inbox`;

async function zerar() {
  await q(`truncate ${TABELAS} restart identity cascade`);
  for (const [col, n, cargo] of [[P.vera, 901, 'vendedor'], [P.rui, 902, 'conferente'], [P.cora, 903, 'coordenador']] as const) {
    await q(`insert into public.acesso_usuario (colaborador_id, auth_user_id, email, ativo, departamento_id, cargo_id)
             values ($1, $2, $3, true, 'comercial', $4)`, [col, auth(n), `p${n}@promo`, cargo]);
  }
  await q(`insert into public.evento_destinos (nome, url, tipos, segredo_env)
           values ('zapp.avisos', 'https://zapp.invalid/inbox', array['tarefa.aviso','tarefa.solicitada'], 'PROMO_EVENTOS_T')`);
}

async function quadro(nome = 'Pedidos'): Promise<string> {
  return (await um<{ id: string }>(
    `insert into public.tarefa_quadros (sistema, time_id, nome) values ('champions', 'comercial', $1) returning id`, [nome]))!.id;
}
async function coluna(qd: string, nome: string, status = 'todo', limite: number | null = null): Promise<string> {
  return (await um<{ id: string }>(
    `insert into public.tarefa_colunas (quadro_id, nome, status, posicao, limite_cartoes)
     values ($1, $2, $3, (select count(*) from public.tarefa_colunas where quadro_id = $1), $4) returning id`,
    [qd, nome, status, limite]))!.id;
}
async function nova(col: string, titulo: string, extra: Linha = {}): Promise<string> {
  const c: Linha = { sistema: 'champions', titulo, responsavel_id: P.vera, time_id: 'comercial', ...extra };
  const k = Object.keys(c);
  return (await um<{ id: string }>(
    `insert into public.tarefas (${k.join(', ')}, quadro_id, coluna_id, status)
     select ${k.map((_, i) => `$${i + 2}`).join(', ')}, c.quadro_id, c.id, c.status from public.tarefa_colunas c where c.id = $1
     returning id`, [col, ...Object.values(c)]))!.id;
}
async function mover(tid: string, col: string) {
  await q(`update public.tarefas t set coluna_id = c.id, status = c.status from public.tarefa_colunas c
            where t.id = $1 and c.id = $2`, [tid, col]);
}
async function robo(c: Linha): Promise<string> {
  const v: Linha = { sistema: 'champions', nome: 'Robô', ...c };
  for (const k of ['acoes', 'condicao']) if (v[k] !== undefined) v[k] = JSON.stringify(v[k]);
  const k = Object.keys(v);
  return (await um<{ id: string }>(
    `insert into public.tarefa_robos (${k.join(', ')}) values (${k.map((_, i) => `$${i + 1}`).join(', ')}) returning id`,
    Object.values(v)))!.id;
}
async function rodar(agora?: string) {
  return (await um<{ r: Record<string, number> }>(
    `select public.tarefas_robos_rodar(100, coalesce($1::timestamptz, now())) as r`, [agora ?? null]))!.r;
}
async function execs(roboId: string) {
  return await q<{ id: string; status: string; tentativas: number; profundidade: number; ultimo_erro: string | null; tarefa_alerta_id: string | null }>(
    `select id, status, tentativas, profundidade, ultimo_erro, tarefa_alerta_id from public.tarefa_robo_execucoes
      where robo_id = $1 order by criado_em, id`, [roboId]);
}
async function tarefa(tid: string) {
  return (await um<{ coluna_id: string | null; status: string; responsavel_id: string | null; responsavel_origem: string | null; motivo_espera: string | null; coluna_retida_id: string | null; motivo_cancelamento: string | null }>(
    `select coluna_id, status, responsavel_id, responsavel_origem, motivo_espera, coluna_retida_id, motivo_cancelamento
       from public.tarefas where id = $1`, [tid]))!;
}
async function evento(tipo: string, dados: Linha, eventoId = novoEvento(), c: pg.Client = db) {
  return (await um<{ r: Linha }>(`select public.tarefas_processar_evento($1, $2, 'teste', $3::jsonb) as r`,
    [eventoId, tipo, JSON.stringify(dados)], c))!.r as { repetido: boolean; criadas: string[]; robos?: Array<Record<string, unknown>> };
}
const comentarios = (tid: string) =>
  q<{ texto: string; autor_tipo: string; autor_id: string | null }>(
    `select texto, autor_tipo, autor_id from public.tarefa_comentarios where tarefa_id = $1 order by criado_em, id`, [tid]);

// ---------------------------------------------------------------------------
// A-19: gatilho por coluna, fila na mesma transação, cascata, tentativas
// ---------------------------------------------------------------------------

Deno.test('A-19: entrar na coluna dispara uma vez (na fila da mesma transação) e registra os passos; sair e voltar dispara de novo', async () => {
  await zerar();
  const qd = await quadro();
  const entrada = await coluna(qd, 'Entrada');
  const conf = await coluna(qd, 'Conferência', 'doing');
  const r1 = await robo({ quadro_id: qd, gatilho: 'entrar_coluna', coluna_id: conf, acoes: [
    { acao: 'comentar', texto: 'Conferir {titulo}' },
    { acao: 'atribuir', responsavel: { tipo: 'fixo', colaborador_id: P.rui } },
  ] });
  const t = await nova(entrada, 'Pedido 1');
  assertEquals((await execs(r1)).length, 0);

  await mover(t, conf);
  const fila = await execs(r1);
  assertEquals(fila.map((e) => [e.status, e.profundidade]), [['pendente', 1]]);
  assertEquals((await comentarios(t)).length, 0, 'enfileira na transação; quem executa é o executor');

  assertEquals((await rodar()).ok, 1);
  assertEquals((await comentarios(t)).map((c) => [c.texto, c.autor_tipo, c.autor_id]), [['Conferir Pedido 1', 'robo', null]]);
  assertEquals([(await tarefa(t)).responsavel_id, (await tarefa(t)).responsavel_origem], [P.rui, 'fixo']);
  const passos = await q<{ ordem: number; acao: string; status: string }>(
    `select ordem, acao, status from public.tarefa_robo_passos where execucao_id = $1 order by ordem`, [fila[0].id]);
  assertEquals(passos.map((p) => [p.ordem, p.acao, p.status]), [[1, 'comentar', 'ok'], [2, 'atribuir', 'ok']]);

  assertEquals((await rodar()).executadas, 0, 'o mesmo fato não roda duas vezes');
  await q(`update public.tarefas set prioridade = 'high' where id = $1`, [t]);
  assertEquals((await execs(r1)).length, 1, 'mexer sem sair da coluna não é entrar de novo');

  const r2 = await robo({ quadro_id: qd, gatilho: 'sair_coluna', coluna_id: conf, acoes: [{ acao: 'comentar', texto: 'Saiu da conferência' }] });
  await mover(t, entrada);
  await mover(t, conf);
  assertEquals((await rodar()).ok, 2);
  assertEquals((await execs(r1)).length, 2, 'sair e voltar é fato novo');
  assertEquals((await execs(r2)).length, 1);
  assertEquals((await comentarios(t)).map((c) => c.texto).sort(), ['Conferir Pedido 1', 'Conferir Pedido 1', 'Saiu da conferência']);
});

Deno.test('A-19: robô que dispara robô para no 3º nível; o 4º fica registrado como ignorado', async () => {
  await zerar();
  const qd = await quadro();
  const k0 = await coluna(qd, 'Fora');
  const k = [await coluna(qd, 'K1'), await coluna(qd, 'K2'), await coluna(qd, 'K3'), await coluna(qd, 'K4')];
  const rs: string[] = [];
  for (let i = 0; i < 4; i++) {
    rs.push(await robo({ quadro_id: qd, nome: `K${i + 1}`, gatilho: 'entrar_coluna', coluna_id: k[i], acoes: [{ acao: 'mover', coluna_id: k[(i + 1) % 4] }] }));
  }
  const t = await nova(k0, 'Cascata');
  await mover(t, k[0]);
  const r = await rodar();
  assertEquals([r.ok, r.executadas], [3, 3]);
  const todas = (await Promise.all(rs.map(execs))).flat();
  assertEquals(todas.map((e) => [e.profundidade, e.status, e.ultimo_erro]),
    [[1, 'ok', null], [2, 'ok', null], [3, 'ok', null], [4, 'ignorada', 'profundidade_maxima']]);
  assertEquals((await tarefa(t)).coluna_id, k[3]);
});

Deno.test('A-19: robô com erro desfaz o que fez, tenta em 30 s/1/2/4 min, morre na 5ª e abre "Tratar robô parado" ao coordenador; reprocessar fecha', async () => {
  await zerar();
  const qd = await quadro();
  const entrada = await coluna(qd, 'Entrada');
  const conf = await coluna(qd, 'Conferência', 'doing');
  const liberado = await coluna(qd, 'Liberado');
  const deOutroQuadro = await coluna(await quadro('Outro'), 'X1');
  const r = await robo({ quadro_id: qd, nome: 'Liberar', gatilho: 'entrar_coluna', coluna_id: conf, acoes: [
    { acao: 'comentar', texto: 'antes do erro' },
    { acao: 'mover', coluna_id: deOutroQuadro },
  ] });
  const t = await nova(entrada, 'Pedido 7');
  await mover(t, conf);

  const t0 = new Date(Date.now() + 60_000);
  const em = (ms: number) => new Date(t0.getTime() + ms).toISOString();
  assertEquals((await rodar(em(0))).erro, 1);
  assertEquals((await rodar(em(10_000))).executadas, 0, 'antes dos 30 s não tenta');
  assertEquals((await rodar(em(31_000))).erro, 1);
  assertEquals((await rodar(em(31_000 + 61_000))).erro, 1);
  assertEquals((await rodar(em(92_000 + 121_000))).erro, 1);
  assertEquals((await rodar(em(213_000 + 239_000))).executadas, 0, 'a 4ª espera é de 4 min');
  assertEquals((await rodar(em(213_000 + 241_000))).morta, 1);

  const [e] = await execs(r);
  assertEquals([e.status, e.tentativas], ['morta', 5]);
  assert(e.ultimo_erro?.includes('nao pertence'), String(e.ultimo_erro));
  const passos = await q<{ tentativa: number; status: string; hint: string | null }>(
    `select tentativa, status, detalhe->>'hint' as hint from public.tarefa_robo_passos where execucao_id = $1 order by tentativa, ordem`, [e.id]);
  assertEquals(passos.length, 10);
  assertEquals(passos.slice(0, 2).map((p) => [p.status, p.hint]), [['desfeito', null], ['erro', 'coluna_incoerente']]);
  assertEquals((await comentarios(t)).length, 0, 'o comentário da tentativa que falhou foi desfeito');
  assertEquals([(await tarefa(t)).coluna_id, (await tarefa(t)).status], [conf, 'doing'], 'a tarefa não se perde');

  const alerta = (await um<{ id: string; tipo: string; responsavel_id: string; responsavel_origem: string; prazo: Date | null; ref_id: string; status: string }>(
    `select id, tipo, responsavel_id, responsavel_origem, prazo, ref_id, status from public.tarefas where id = $1`, [e.tarefa_alerta_id]))!;
  assertEquals([alerta.tipo, alerta.responsavel_id, alerta.responsavel_origem, alerta.ref_id], ['robo_parado', P.cora, 'papel', t]);
  assert(alerta.prazo, 'prazo da configuração (robo_parado_sla_horas_uteis)');
  assertEquals((await rodar(em(3_600_000))).executadas, 0, 'morta não tenta de novo sozinha');

  // Corrige a causa (nova versão do robô) e reprocessa: roda a versão nova e fecha o alerta.
  await q(`update public.tarefa_robos set acoes = $2::jsonb where id = $1`,
    [r, JSON.stringify([{ acao: 'comentar', texto: 'liberado' }, { acao: 'mover', coluna_id: liberado }])]);
  assertEquals((await um<{ n: number }>(`select count(*)::int as n from public.tarefa_robo_versoes where robo_id = $1`, [r]))!.n, 2);
  assertEquals((await um<{ ok: boolean }>(`select public.tarefas_robos_reprocessar($1) as ok`, [e.id]))!.ok, true);
  assertEquals((await rodar()).ok, 1);
  assertEquals((await tarefa(t)).coluna_id, liberado);
  assertEquals((await um<{ status: string }>(`select status from public.tarefas where id = $1`, [alerta.id]))!.status, 'done');
});

// ---------------------------------------------------------------------------
// A-20: as ações
// ---------------------------------------------------------------------------

Deno.test('A-20: avisar só com modelo aprovado e sai pela outbox (tarefa.aviso); criar tarefa filha e cancelar com motivo da lista', async () => {
  await zerar();
  const qd = await quadro();
  const entrada = await coluna(qd, 'Entrada');
  const conf = await coluna(qd, 'Conferência', 'doing');
  const desistiu = await coluna(qd, 'Desistiu');
  await q(`insert into public.tarefa_motivos_cancelamento (motivo) values ('Cliente desistiu')`);
  const modelo = (await um<{ id: string }>(`insert into public.tarefa_modelos_aviso (sistema, nome, canal, texto)
    values ('champions', 'Chegou', 'whatsapp', 'Olá, o pedido {titulo} chegou na conferência') returning id`))!.id;
  const rAviso = await robo({ quadro_id: qd, gatilho: 'entrar_coluna', coluna_id: conf, acoes: [{ acao: 'avisar', modelo_id: modelo }] });
  const rFim = await robo({ quadro_id: qd, gatilho: 'entrar_coluna', coluna_id: desistiu, acoes: [
    { acao: 'criar_tarefa', titulo: 'Devolver sinal de {titulo}', responsavel: { tipo: 'fixo', colaborador_id: P.rui }, prazo_horas_uteis: 8 },
    { acao: 'cancelar', motivo: 'cliente desistiu' },
  ] });

  const t1 = await nova(entrada, 'Pedido A');
  await mover(t1, conf);
  assertEquals((await rodar()).erro, 1);
  assertEquals((await execs(rAviso))[0].ultimo_erro, 'modelo de aviso ' + modelo + ' não aprovado');
  await q(`update public.tarefa_modelos_aviso set aprovado_em = now(), aprovado_por_id = $2 where id = $1`, [modelo, P.cora]);
  const rOk = await rodar(new Date(Date.now() + 3_600_000).toISOString());
  if (!(rOk.ok === 1)) console.log('DIAG rodar', JSON.stringify(rOk), 'execs', JSON.stringify(await execs(rAviso)), 'passos', JSON.stringify(await q(`select ordem, acao, status, detalhe from public.tarefa_robo_passos where execucao_id = $1 order by ordem`, [(await execs(rAviso))[0].id])), 'falhas', JSON.stringify(await q(`select tipo, motivo, chave_negocio from public.evento_publicacao_falha`)));
  assertEquals(rOk.ok, 1);
  // O status `ok` do passo diz que o aviso saiu para a outbox; o que chega nela
  // depende do destino ativo do teste, então a leitura é pelo tipo.
  const [aviso] = await q<{ tipo: string; texto: string; canal: string; para: string; chave_unica: string }>(
    `select tipo, dados->>'texto' as texto, dados->>'canal' as canal, ids->>'dp_colaborador_id' as para, chave_unica
       from public.outbox where tipo = 'tarefa.aviso'`);
  assertEquals([aviso.tipo, aviso.texto, aviso.canal, aviso.para],
    ['tarefa.aviso', 'Olá, o pedido Pedido A chegou na conferência', 'whatsapp', P.vera]);
  assertEquals(aviso.chave_unica, `robo:${(await execs(rAviso))[0].id}:1`);

  const t2 = await nova(entrada, 'Pedido B');
  await mover(t2, desistiu);
  assertEquals((await rodar()).ok, 1);
  const filha = (await um<{ titulo: string; responsavel_id: string; tarefa_mae_id: string; tarefa_mae_sistema: string; prazo: Date | null }>(
    `select titulo, responsavel_id, tarefa_mae_id, tarefa_mae_sistema, prazo from public.tarefas where tipo = 'robo'`))!;
  assertEquals([filha.titulo, filha.responsavel_id, filha.tarefa_mae_id, filha.tarefa_mae_sistema], ['Devolver sinal de Pedido B', P.rui, t2, 'champions']);
  assert(filha.prazo);
  assertEquals([(await tarefa(t2)).status, (await tarefa(t2)).motivo_cancelamento], ['cancelled', 'Cliente desistiu']);
  assertEquals((await execs(rFim)).length, 1);
});

Deno.test('A-20: mover para coluna cheia deixa o cartão bloqueado (espera) sem erro; atribuir não troca o vendedor da carteira', async () => {
  await zerar();
  const qd = await quadro();
  const entrada = await coluna(qd, 'Entrada');
  const triagem = await coluna(qd, 'Triagem');
  const cheia = await coluna(qd, 'Liberado', 'todo', 1);
  await nova(cheia, 'Ocupa a vaga');
  const rMover = await robo({ quadro_id: qd, gatilho: 'entrar_coluna', coluna_id: triagem, acoes: [
    { acao: 'mover', coluna_id: cheia },
    { acao: 'atribuir', responsavel: { tipo: 'fixo', colaborador_id: P.rui } },
  ] });

  const t = await nova(entrada, 'Pedido C', { responsavel_origem: 'carteira' });
  await mover(t, triagem);
  assertEquals((await rodar()).ok, 1);
  const depois = await tarefa(t);
  assertEquals([depois.status, depois.motivo_espera, depois.coluna_retida_id, depois.coluna_id],
    ['waiting', 'Bloqueado: coluna cheia', cheia, null]);
  assertEquals([depois.responsavel_id, depois.responsavel_origem], [P.vera, 'carteira'], 'trava K2: o robô não troca o vendedor');
  const passos = await q<{ status: string; detalhe: Linha }>(
    `select p.status, p.detalhe from public.tarefa_robo_passos p join public.tarefa_robo_execucoes e on e.id = p.execucao_id
      where e.robo_id = $1 order by p.ordem`, [rMover]);
  assertEquals(passos.map((p) => [p.status, p.detalhe.bloqueado ?? p.detalhe.motivo]), [['ok', 'coluna_cheia'], ['pulado', 'carteira_trava_k2']]);
});

Deno.test('A-20: criar tarefa em outro sistema vira tarefa.solicitada e o inbox de lá cria uma só (mesmo com reenvio)', async () => {
  await zerar();
  await q(`truncate public.tarefa_eventos, public.tarefa_checklist, public.tarefas, public.tarefa_inbox, public.acesso_usuario,
                    public.acesso_papeis, public.tarefa_rodizio_posicao, public.evento_publicacao_falha,
                    public.evento_inbox restart identity cascade`, [], outro);
  await q(`insert into public.acesso_usuario (colaborador_id, auth_user_id, email, ativo, departamento_id, cargo_id)
           values ($1, $2, 'fia@promo', true, 'financeiro', 'faturista')`, [P.fia, auth(911)], outro);
  const qd = await quadro();
  const entrada = await coluna(qd, 'Entrada');
  const fechado = await coluna(qd, 'Fechado');
  await robo({ quadro_id: qd, gatilho: 'entrar_coluna', coluna_id: fechado, acoes: [{
    acao: 'criar_tarefa', sistema: 'finance', titulo: 'Faturar {titulo}', time_id: 'financeiro',
    responsavel: { tipo: 'papel', papel: 'faturista' }, prazo_horas_uteis: 4, tipo: 'faturar',
  }] });
  const t = await nova(entrada, 'Pedido D');
  await mover(t, fechado);
  assertEquals((await rodar()).ok, 1);
  assertEquals((await q(`select 1 from public.tarefas where sistema = 'finance'`)).length, 0, 'não cria no sistema errado');
  const ev = (await um<{ evento_id: string; tipo: string; dados: Linha; ids: Linha }>(
    `select evento_id, tipo, dados, ids from public.outbox where tipo = 'tarefa.solicitada'`))!;
  const entregue = { ...ev.ids, ...ev.dados };

  const r1 = await evento(ev.tipo, entregue, ev.evento_id, outro);
  assertEquals(r1.criadas.length, 1);
  const criada = (await um<{ sistema: string; tipo: string; titulo: string; responsavel_id: string; responsavel_origem: string; tarefa_mae_sistema: string; tarefa_mae_id: string; prazo: Date | null }>(
    `select sistema, tipo, titulo, responsavel_id, responsavel_origem, tarefa_mae_sistema, tarefa_mae_id, prazo from public.tarefas where id = $1`,
    [r1.criadas[0]], outro))!;
  assertEquals([criada.sistema, criada.tipo, criada.titulo, criada.responsavel_id, criada.responsavel_origem, criada.tarefa_mae_sistema, criada.tarefa_mae_id],
    ['finance', 'faturar', 'Faturar Pedido D', P.fia, 'papel', 'champions', t]);
  assert(criada.prazo);
  assertEquals((await evento(ev.tipo, entregue, ev.evento_id, outro)).repetido, true);
  assertEquals((await evento(ev.tipo, entregue, novoEvento(), outro)).criadas, [], 'mesmo pedido com outro evento_id');
  assertEquals((await q(`select 1 from public.tarefas`, [], outro)).length, 1);
});

// ---------------------------------------------------------------------------
// A-21: condição em árvore
// ---------------------------------------------------------------------------

Deno.test('A-21: árvore todos/algum com os operadores novos; 4 níveis e operador desconhecido são recusados', async () => {
  const avaliar = async (cond: unknown, dados: unknown) =>
    (await um<{ r: boolean }>(`select public.tarefas_avaliar_condicao($1::jsonb, $2::jsonb) as r`, [JSON.stringify(cond), JSON.stringify(dados)]))!.r;
  const valida = async (cond: unknown) =>
    (await um<{ r: boolean }>(`select public.tarefas_condicao_valida($1::jsonb) as r`, [JSON.stringify(cond)]))!.r;
  const d = { valor: 1500, cliente: { nome: 'Cooperativa Sicoob Norte' }, etiquetas: ['urgente', 'vip'], obs: '  ',
              prazo: new Date(Date.now() + 10 * 86_400_000).toISOString(), uf: 'SC' };

  assertEquals(await avaliar([{ campo: 'valor', op: 'gt', valor: 1000 }, { campo: 'uf', op: 'eq', valor: 'SC' }], d), true, 'lista antiga = todos');
  assertEquals(await avaliar({ algum: [{ campo: 'uf', op: 'eq', valor: 'PR' }, { campo: 'cliente.nome', op: 'contem', valor: 'sicoob' }] }, d), true);
  assertEquals(await avaliar({ todos: [{ campo: 'uf', op: 'eq', valor: 'SC' }, { algum: [{ campo: 'valor', op: 'lt', valor: 10 }, { campo: 'etiquetas', op: 'contem', valor: 'vip' }] }] }, d), true);
  assertEquals(await avaliar({ algum: [] }, d), false);
  assertEquals(await avaliar([], d), true);
  assertEquals(await avaliar([{ campo: 'cliente.nome', op: 'comeca_com', valor: 'coop' }], d), true);
  assertEquals(await avaliar([{ campo: 'obs', op: 'vazio' }, { campo: 'nao_tem', op: 'vazio' }], d), true);
  assertEquals(await avaliar([{ campo: 'etiquetas', op: 'vazio' }], d), false);
  assertEquals(await avaliar([{ campo: 'valor', op: 'entre', valor: [1000, 2000] }], d), true);
  assertEquals(await avaliar([{ campo: 'prazo', op: 'depois_de', valor: { hoje_mais_horas_uteis: 1 } }], d), true);
  assertEquals(await avaliar([{ campo: 'prazo', op: 'antes_de', valor: '2020-01-01T00:00:00Z' }], d), false);
  assertEquals(await avaliar([{ campo: 'prazo', op: 'entre', valor: ['2020-01-01T00:00:00Z', '2999-01-01T00:00:00Z'] }], d), true);
  assertEquals(await avaliar([{ campo: 'uf', op: 'antes_de', valor: '2020-01-01' }], d), false, 'texto que não é data não vale');

  assertEquals(await valida({ todos: [{ algum: [{ todos: [{ campo: 'a', op: 'eq', valor: 1 }] }] }] }), true, '3 níveis');
  assertEquals(await valida({ todos: [{ algum: [{ todos: [{ algum: [{ campo: 'a', op: 'eq', valor: 1 }] }] }] }] }), false, '4 níveis');
  assertEquals(await valida([{ campo: 'a', op: 'parece' }]), false);
  assertEquals(await valida({ todos: [], algum: [] }), false);
  assertEquals(await valida([{ campo: 'a', op: 'entre', valor: [1] }]), false);
});

Deno.test('A-21: regra com árvore cria só quando vale; regra com condição inválida é recusada ao gravar', async () => {
  await zerar();
  await q(`insert into public.regras_tarefa (sistema, nome, evento, tipo, titulo_modelo, time_id, chave_negocio, responsavel, condicao)
           values ('champions', 'Grande ou VIP', 'pedido.criado', 'conferir', 'Conferir {pedido}', 'comercial', 'pedido:{pedido}',
                   '{"tipo":"fila"}', $1::jsonb)`,
    [JSON.stringify({ algum: [{ campo: 'valor', op: 'gte', valor: 5000 }, { campo: 'etiquetas', op: 'contem', valor: 'vip' }] })]);
  assertEquals((await evento('pedido.criado', { pedido: 'p1', valor: 100, etiquetas: [] })).criadas.length, 0);
  assertEquals((await evento('pedido.criado', { pedido: 'p2', valor: 100, etiquetas: ['vip'] })).criadas.length, 1);
  assertEquals((await evento('pedido.criado', { pedido: 'p3', valor: 9000 })).criadas.length, 1);
  const code = await db.query(`insert into public.regras_tarefa (sistema, nome, evento, tipo, titulo_modelo, time_id, chave_negocio, responsavel, condicao)
                               values ('champions', 'x', 'e.x', 'x', 'x', 'comercial', 'x', '{"tipo":"fila"}', '{"talvez":[]}')`).then(() => null, (e: { code?: string }) => e.code);
  assertEquals(code, '23514');
});

// ---------------------------------------------------------------------------
// A-22: mover por evento
// ---------------------------------------------------------------------------

Deno.test('A-22: credito.decidido move o pedido uma vez só (reenvio e outro evento_id do mesmo fato não movem de novo)', async () => {
  await zerar();
  const qd = await quadro();
  const analise = await coluna(qd, 'Análise de crédito');
  const liberado = await coluna(qd, 'Liberado');
  const regra = (await um<{ id: string }>(
    `insert into public.regras_tarefa (sistema, nome, evento, tipo, titulo_modelo, time_id, quadro_id, coluna_id, chave_negocio, responsavel)
     values ('champions', 'Pedido entra', 'pedido.criado', 'pedido', 'Pedido {pedido}', 'comercial', $1, $2, 'pedido:{pedido}', '{"tipo":"fila"}')
     returning id`, [qd, analise]))!.id;
  const r = await robo({ nome: 'Crédito aprovado libera', gatilho: 'evento', evento: 'credito.decidido', regra_id: regra,
    chave_negocio: 'pedido:{pedido}', condicao: [{ campo: 'evento.decisao', op: 'eq', valor: 'aprovado' }],
    acoes: [{ acao: 'mover', coluna_id: liberado }, { acao: 'comentar', texto: 'Crédito aprovado' }] });
  const [t1] = (await evento('pedido.criado', { pedido: 'p1' })).criadas;
  const [t2] = (await evento('pedido.criado', { pedido: 'p2' })).criadas;

  const e1 = novoEvento();
  const res = await evento('credito.decidido', { pedido: 'p1', decisao: 'aprovado' }, e1);
  assertEquals(res.robos?.map((x) => [x.tarefa_id, x.status]), [[t1, 'ok']]);
  assertEquals((await tarefa(t1)).coluna_id, liberado);
  assertEquals((await evento('credito.decidido', { pedido: 'p1', decisao: 'aprovado' }, e1)).repetido, true);
  const outra = await evento('credito.decidido', { pedido: 'p1', decisao: 'aprovado' });
  assertEquals(outra.robos?.map((x) => [x.tarefa_id, x.repetido]), [[t1, true]]);
  assertEquals((await comentarios(t1)).length, 1);

  assertEquals((await evento('credito.decidido', { pedido: 'p2', decisao: 'reprovado' })).robos?.map((x) => x.status), ['ignorada']);
  assertEquals((await tarefa(t2)).coluna_id, analise, 'condição falsa não move');
  const sem = await evento('credito.decidido', { pedido: 'p9', decisao: 'aprovado' });
  assertEquals(sem.robos, [{ robo_id: r, nada_a_mover: true, motivo: 'sem_tarefa_aberta' }]);
  assertEquals((await q(`select 1 from public.tarefa_inbox where resultado->'robos'->0->>'motivo' = 'sem_tarefa_aberta'`)).length, 1,
    'o "nada a mover" fica no resultado do inbox');
});

// ---------------------------------------------------------------------------
// Outros gatilhos, validação e segurança
// ---------------------------------------------------------------------------

Deno.test('A-19: gatilhos criada, campo mudou, comentário e prazo vencido', async () => {
  await zerar();
  const qd = await quadro();
  const entrada = await coluna(qd, 'Entrada');
  const rCriada = await robo({ quadro_id: qd, gatilho: 'criada', acoes: [{ acao: 'comentar', texto: 'Bem-vindo' }] });
  const rCampo = await robo({ quadro_id: qd, gatilho: 'campo_mudou', campo: 'prioridade',
    condicao: [{ campo: 'prioridade', op: 'eq', valor: 'urgent' }], acoes: [{ acao: 'atribuir', responsavel: { tipo: 'fixo', colaborador_id: P.cora } }] });
  const rComent = await robo({ quadro_id: qd, gatilho: 'comentario', condicao: [{ campo: 'comentario.texto', op: 'contem', valor: 'urgente' }],
    acoes: [{ acao: 'atribuir', responsavel: { tipo: 'fixo', colaborador_id: P.rui } }] });
  const rPrazo = await robo({ quadro_id: qd, gatilho: 'prazo_vencido', acoes: [{ acao: 'comentar', texto: 'Venceu o prazo' }] });

  const t = await nova(entrada, 'Pedido E', { prazo: new Date(Date.now() - 3_600_000).toISOString() });
  await q(`update public.tarefas set prioridade = 'high' where id = $1`, [t]);
  assertEquals((await rodar()).prazos_enfileirados, 1);
  // a condição vale contra a tarefa de AGORA (na hora que o executor roda)
  await q(`update public.tarefas set prioridade = 'urgent' where id = $1`, [t]);
  await q(`insert into public.tarefa_comentarios (tarefa_id, autor_id, texto) values ($1, $2, 'isso é urgente')`, [t, P.vera]);
  await rodar();
  assertEquals((await execs(rCriada)).map((e) => e.status), ['ok']);
  assertEquals((await execs(rCampo)).map((e) => e.status), ['ignorada', 'ok'], 'high não vale a condição; urgent vale');
  // os comentários do próprio robô também passam pelo gatilho de comentário (condição falsa = ignorada)
  assertEquals((await execs(rComent)).filter((e) => e.status === 'ok').length, 1);
  assertEquals((await execs(rPrazo)).map((e) => e.status), ['ok']);
  assertEquals((await rodar()).prazos_enfileirados, 0, 'o mesmo prazo vencido não enfileira de novo');
  assert((await comentarios(t)).some((c) => c.texto === 'Venceu o prazo'));
});

Deno.test('robô inválido é recusado ao gravar; o app só lê robôs e não grava comentário de robô nem roda o executor', async () => {
  await zerar();
  const qd = await quadro();
  const c1 = await coluna(qd, 'C1');
  const deOutro = await coluna(await quadro('Outro'), 'X');
  for (const [nome, campos] of [
    ['ação desconhecida', { quadro_id: qd, gatilho: 'criada', acoes: [{ acao: 'explodir' }] }],
    ['sem ação', { quadro_id: qd, gatilho: 'criada', acoes: [] }],
    ['entrar sem coluna', { quadro_id: qd, gatilho: 'entrar_coluna', acoes: [{ acao: 'comentar', texto: 'x' }] }],
    ['coluna de outro quadro', { quadro_id: qd, gatilho: 'entrar_coluna', coluna_id: deOutro, acoes: [{ acao: 'comentar', texto: 'x' }] }],
    ['evento sem regra', { gatilho: 'evento', evento: 'x.y', chave_negocio: 'k', acoes: [{ acao: 'comentar', texto: 'x' }] }],
    ['campo fora da lista', { quadro_id: qd, gatilho: 'campo_mudou', campo: 'chave_idempotencia', acoes: [{ acao: 'comentar', texto: 'x' }] }],
    ['atribuir inválido', { quadro_id: qd, gatilho: 'criada', acoes: [{ acao: 'atribuir', responsavel: { tipo: 'alcada' } }] }],
  ] as const) {
    const code = await robo(campos as unknown as Linha).then(() => null, (e: { code?: string }) => e.code);
    assertEquals(code, '23514', nome);
  }
  const rid = await robo({ quadro_id: qd, gatilho: 'entrar_coluna', coluna_id: c1, acoes: [{ acao: 'comentar', texto: 'x' }] });
  const t = await nova(c1, 'Pedido F');

  await db.query('begin');
  try {
    await db.query('set local role authenticated');
    await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [auth(901)]);
    assertEquals((await db.query(`select id from public.tarefa_robos`)).rows.length, 1, 'quem vê o quadro vê os robôs');
    for (const sql of [
      `insert into public.tarefa_robos (sistema, nome, quadro_id, gatilho, acoes) values ('champions', 'x', '${qd}', 'criada', '[{"acao":"comentar","texto":"x"}]')`,
      `update public.tarefa_robos set ativo = false where id = '${rid}'`,
      `insert into public.tarefa_comentarios (tarefa_id, autor_id, autor_tipo, robo_id, texto) values ('${t}', '${P.vera}', 'robo', '${rid}', 'finge robô')`,
      `select public.tarefas_robos_rodar()`,
      `select public.tarefas_robos_reprocessar('${rid}')`,
      `update public.tarefa_robo_execucoes set status = 'ok'`,
    ]) {
      await db.query('savepoint s');
      const code = await db.query(sql).then((r: { rowCount: number | null }) => (r.rowCount === 0 && sql.startsWith('update') ? 'nada' : null),
        (e: { code?: string }) => e.code);
      await db.query('rollback to savepoint s');
      assert(code === '42501' || code === 'nada', `${sql} -> ${code}`);
    }
  } finally {
    await db.query('rollback');
  }
});

Deno.test({
  name: 'fechar conexões',
  fn: async () => {
    await db.end();
    await outro.end();
  },
  sanitizeResources: false,
  sanitizeOps: false,
});
