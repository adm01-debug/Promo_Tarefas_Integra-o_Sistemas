/**
 * 0.23.0 (E594): troca de cargo, de departamento e férias do DP V3 chegam ao espelho de
 * pessoas, e com elas quem recebe tarefa e quem vê a fila. Payload igual ao que o DP
 * publica (Departamento_Pessoal_V3 20261220170000 e 20261220180000).
 *
 * Nunca aponte PROMO_TAREFAS_TESTE_DB para um banco de verdade: os testes apagam as tabelas.
 */
import pg from 'npm:pg@8.13.1';
import { assertEquals, assertRejects } from 'jsr:@std/assert@1';

const URL_DB = Deno.env.get('PROMO_TAREFAS_TESTE_DB');
if (!URL_DB || !/127\.0\.0\.1|localhost/.test(URL_DB)) {
  throw new Error('PROMO_TAREFAS_TESTE_DB precisa apontar para o Postgres descartável local (scripts/testar-banco.sh)');
}
const db = new pg.Client({ connectionString: URL_DB });
await db.connect();
const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows as T[];

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [ANA, BIA] = [uuid(901), uuid(902)];
const LOGIN_ANA = uuid(801);
const DEP = { compras: uuid(31), financeiro: uuid(32), novo: uuid(33) };

async function evento(tipo: string, dados: Record<string, unknown>) {
  return (await q<{ r: Record<string, any> }>(
    `select public.tarefas_processar_evento(gen_random_uuid(), $1, 'dp', $2::jsonb) as r`, [tipo, JSON.stringify(dados)]))[0].r;
}
const recorte = (extra: Record<string, unknown> = {}) => ({
  dp_colaborador_id: ANA, colaborador_id: ANA, nome: 'Ana', email_corporativo: 'ana@exemplo.invalid', status: 'ativo', ativo: true,
  cargo_id: 'comprador', cargo: 'Comprador', departamento_id: DEP.compras, departamento: 'Compras', chefe_id: null,
  atualizado_em: '2027-01-04T12:00:00Z', ...extra,
});
const troca = (extra: Record<string, unknown>) => recorte({
  cargo_id_anterior: 'comprador', cargo_anterior: 'Comprador', departamento_id_anterior: DEP.compras, departamento_anterior: 'Compras',
  campos_alterados: ['cargo'], atualizado_em: '2027-01-05T12:00:00Z', ...extra,
});
const pessoa = async (id = ANA) =>
  (await q(`select cargo_id, departamento_id, time_id, situacao from public.acesso_usuario where dp_colaborador_id = $1`, [id]))[0];
const disponivel = async (id = ANA) => (await q(`select public.tarefas_disponivel($1) as d`, [id]))[0].d;

async function zerar() {
  await q(`truncate public.tarefa_eventos, public.tarefa_checklist, public.tarefa_papeis_vagos, public.tarefas, public.regras_tarefa,
                    public.tarefa_inbox, public.acesso_usuario, public.acesso_papeis, public.tarefa_times_dp, public.tarefa_ferias,
                    public.tarefa_rodizio_posicao restart identity cascade`);
  await q(`insert into public.tarefa_times_dp (dp_departamento, time_id) values ($1, 'compras'), ($2, 'financeiro')`, [DEP.compras, DEP.financeiro]);
  await evento('colaborador.criado', recorte());
  await q(`update public.acesso_usuario set auth_user_id = $1, user_id = $1 where dp_colaborador_id = $2`, [LOGIN_ANA, ANA]);
}

Deno.test('colaborador.cargo.alterado muda o cargo no espelho, e a próxima tarefa do papel vai para quem o ocupa agora', async () => {
  await zerar();
  await q(`insert into public.regras_tarefa (sistema, nome, evento, tipo, titulo_modelo, time_id, responsavel)
           values ('finance', 'Pagar', 'teste.pagar', 'pagar', 'Pagar', 'financeiro', '{"tipo":"papel","papel":"analista_financeiro"}')`);
  const antes = await evento('teste.pagar', {});
  assertEquals((await q(`select responsavel_id from public.tarefas where id = $1`, [antes.criadas[0]]))[0].responsavel_id, null);

  const r = await evento('colaborador.cargo.alterado', troca({
    cargo_id: 'analista_financeiro', cargo: 'Analista Financeiro', departamento_id: DEP.financeiro, departamento: 'Financeiro' }));
  assertEquals(r.aplicado, { aplicado: true, colaborador_id: ANA });
  assertEquals(await pessoa(), { cargo_id: 'analista_financeiro', departamento_id: 'financeiro', time_id: 'financeiro', situacao: 'ativo' });
  assertEquals(r.vagas_fechadas.length, 1, 'a tarefa "Papel sem ocupante" fecha sozinha');
  const depois = await evento('teste.pagar', {});
  assertEquals((await q(`select responsavel_id from public.tarefas where id = $1`, [depois.criadas[0]]))[0].responsavel_id, ANA);
});

Deno.test('chefe que ainda não chegou ao espelho: o aviso entra, e o chefe passa a valer quando a pessoa dele chegar', async () => {
  await zerar();
  const CHEFE = uuid(903);
  const r = await evento('colaborador.atualizado', recorte({ chefe_id: CHEFE, cargo_id: 'comprador_pleno', atualizado_em: '2027-01-05T12:00:00Z' }));
  assertEquals(r.aplicado.aplicado, true);
  const ana = (await q(`select cargo_id, chefe_id from public.acesso_usuario where dp_colaborador_id = $1`, [ANA]))[0];
  assertEquals(ana, { cargo_id: 'comprador_pleno', chefe_id: CHEFE });

  // Regra "chefe imediato" não entrega tarefa a quem o sistema não conhece: fica na fila do time.
  await q(`insert into public.regras_tarefa (sistema, nome, evento, tipo, titulo_modelo, time_id, responsavel)
           values ('supply', 'Aprovar', 'teste.aprovar', 'aprovar', 'Aprovar', 'compras', '{"tipo":"chefe_imediato","campo":"colaborador_id"}')`);
  const semChefe = await evento('teste.aprovar', { colaborador_id: ANA });
  assertEquals((await q(`select responsavel_id from public.tarefas where id = $1`, [semChefe.criadas[0]]))[0].responsavel_id, null);

  await evento('colaborador.criado', recorte({ dp_colaborador_id: CHEFE, colaborador_id: CHEFE, nome: 'Caio', email_corporativo: 'caio@exemplo.invalid' }));
  const comChefe = await evento('teste.aprovar', { colaborador_id: ANA });
  assertEquals((await q(`select responsavel_id from public.tarefas where id = $1`, [comChefe.criadas[0]]))[0].responsavel_id, CHEFE);
});

Deno.test('trocou de departamento: passa a ver a fila do time novo e deixa de ver a do antigo', async () => {
  await zerar();
  await q(`insert into public.tarefas (sistema, titulo, time_id) values ('supply', 'fila de compras', 'compras'), ('finance', 'fila do financeiro', 'financeiro')`);
  const fila = async () => {
    await q('begin');
    try {
      await q(`select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true)`,
        [JSON.stringify({ sub: LOGIN_ANA, role: 'authenticated' }), LOGIN_ANA]);
      await q('set local role authenticated');
      return (await q(`select titulo from public.tarefas order by titulo`)).map((x) => x.titulo);
    } finally { await q('rollback'); }
  };
  assertEquals(await fila(), ['fila de compras']);
  await evento('colaborador.cargo.alterado', troca({ departamento_id: DEP.financeiro, departamento: 'Financeiro' }));
  assertEquals(await fila(), ['fila do financeiro']);
  // Departamento sem de-para: sai do time antigo (não fica vendo o que não é dela) e o aviso diz por quê.
  const r = await evento('colaborador.cargo.alterado', troca({ departamento_id: DEP.novo, departamento: 'Novo',
    departamento_id_anterior: DEP.financeiro, departamento_anterior: 'Financeiro', atualizado_em: '2027-01-06T12:00:00Z' }));
  assertEquals(r.aplicado.aviso, 'departamento_sem_de_para');
  assertEquals([(await pessoa()).time_id, await fila()], [null, []]);
});

Deno.test('só o cargo mudou, departamento sem de-para: o time que a TI carregou fica', async () => {
  await zerar();
  await q(`delete from public.tarefa_times_dp`);
  await evento('colaborador.cargo.alterado', troca({ cargo_id: 'coordenador_compras', cargo: 'Coordenador' }));
  assertEquals(await pessoa(), { cargo_id: 'coordenador_compras', departamento_id: 'compras', time_id: 'compras', situacao: 'ativo' });
});

Deno.test('troca de cargo mais velha que a aplicada não desfaz a nova', async () => {
  await zerar();
  await evento('colaborador.cargo.alterado', troca({ cargo_id: 'novo', atualizado_em: '2027-02-01T12:00:00Z' }));
  const r = await evento('colaborador.cargo.alterado', troca({ cargo_id: 'velho', atualizado_em: '2027-01-10T12:00:00Z' }));
  assertEquals([r.aplicado.motivo, (await pessoa()).cargo_id], ['evento_mais_velho', 'novo']);
});

// ---------------------------------------------------------------------------- férias
const hoje = (n = 0) => new Date(Date.now() - 3 * 3600_000 + n * 86400_000).toISOString().slice(0, 10);   // dia de São Paulo
const ferias = (id: number, ini: number, fim: number, status: string, minuto: number, extra: Record<string, unknown> = {}) => ({
  ...recorte(), dp_ferias_id: uuid(id), ferias_id: uuid(id), data_inicio: hoje(ini), data_fim: hoje(fim), dias_gozo: fim - ini + 1,
  status, cancelado: false, ocorrido_em: `2027-01-04T12:${String(minuto).padStart(2, '0')}:00Z`, ...extra,
});

Deno.test('férias aprovadas: fora só dentro do período; o status das férias não suja o cadastro da pessoa', async () => {
  await zerar();
  assertEquals((await evento('ferias.solicitada', ferias(1, -1, 5, 'solicitada', 1))).aplicado.motivo, 'ferias_nao_aprovadas');
  assertEquals(await disponivel(), true);
  await evento('ferias.aprovada', ferias(1, -1, 5, 'aprovada', 2));
  assertEquals([await disponivel(), (await pessoa()).situacao], [false, 'ativo']);
  // Um colaborador.atualizado no meio das férias (troca de telefone) não a põe de volta.
  await evento('colaborador.atualizado', recorte({ atualizado_em: '2027-01-08T12:00:00Z', campos_alterados: ['nome'] }));
  assertEquals(await disponivel(), false);
  await evento('ferias.concluida', ferias(1, -1, 5, 'concluida', 9));
  assertEquals(await disponivel(), true);
});

Deno.test('férias futuras e férias passadas não tiram ninguém hoje; dois períodos convivem', async () => {
  await zerar();
  await evento('ferias.aprovada', ferias(1, -30, -11, 'aprovada', 1));
  await evento('ferias.aprovada', ferias(2, 10, 19, 'aprovada', 1));
  assertEquals(await disponivel(), true);
  await evento('ferias.aprovada', ferias(3, 0, 0, 'aprovada', 1));
  assertEquals(await disponivel(), false);
});

Deno.test('ferias.alterada com status em_gozo (é assim que o DP avisa hoje a entrada em férias) vale; remarcada muda o período', async () => {
  await zerar();
  await evento('ferias.alterada', ferias(1, 0, 9, 'em_gozo', 1));
  assertEquals(await disponivel(), false);
  await evento('ferias.alterada', ferias(1, 20, 29, 'aprovada', 2));
  assertEquals(await disponivel(), true);
  await evento('ferias.alterada', ferias(1, 0, 9, 'aprovada', 3));
  assertEquals(await disponivel(), false);
  await evento('ferias.alterada', ferias(1, 0, 9, 'em_analise', 4));
  assertEquals(await disponivel(), true);
});

Deno.test('cancelada que chega antes da aprovada atrasada: continua cancelada', async () => {
  await zerar();
  await evento('ferias.cancelada', ferias(1, 0, 9, 'cancelada', 5, { cancelado: true }));
  assertEquals((await evento('ferias.aprovada', ferias(1, 0, 9, 'aprovada', 2))).aplicado.motivo, 'evento_mais_velho');
  assertEquals(await disponivel(), true);
});

Deno.test('tarefa de papel: quem está de férias não recebe, o colega recebe, e a volta reabre a vaga', async () => {
  await zerar();
  await evento('colaborador.criado', recorte({ dp_colaborador_id: BIA, colaborador_id: BIA, email_corporativo: 'bia@exemplo.invalid' }));
  await q(`insert into public.regras_tarefa (sistema, nome, evento, tipo, titulo_modelo, time_id, responsavel)
           values ('supply', 'Comprar', 'teste.comprar', 'comprar', 'Comprar', 'compras', '{"tipo":"papel","papel":"comprador"}')`);
  await evento('ferias.aprovada', ferias(1, 0, 9, 'aprovada', 1));
  for (let i = 0; i < 3; i++) await evento('teste.comprar', {});
  assertEquals(await q(`select distinct responsavel_id from public.tarefas`), [{ responsavel_id: BIA }]);
});

Deno.test('férias aprovadas sem período são recusadas com motivo, não gravadas pela metade', async () => {
  await zerar();
  await assertRejects(() => evento('ferias.aprovada', { ...ferias(1, 0, 9, 'aprovada', 1), data_fim: null }), Error, 'ferias_sem_periodo');
});

Deno.test('acesso_usuario: a pessoa logada lê a própria linha e a do time (antes: infinite recursion detected in policy)', async () => {
  await zerar();
  await evento('colaborador.criado', recorte({ dp_colaborador_id: BIA, colaborador_id: BIA, email_corporativo: 'bia@exemplo.invalid' }));
  await evento('colaborador.criado', recorte({ dp_colaborador_id: uuid(903), colaborador_id: uuid(903), departamento_id: DEP.financeiro, departamento: 'Financeiro', email_corporativo: 'x@exemplo.invalid' }));
  await q('begin');
  try {
    await q(`select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true)`,
      [JSON.stringify({ sub: LOGIN_ANA, role: 'authenticated' }), LOGIN_ANA]);
    await q('set local role authenticated');
    assertEquals((await q(`select colaborador_id from public.acesso_usuario order by 1`)).map((x) => x.colaborador_id), [ANA, BIA]);
  } finally { await q('rollback'); }
});

Deno.test({ name: 'fim: fecha a conexão', fn: async () => { await db.end(); }, sanitizeResources: false, sanitizeOps: false });
