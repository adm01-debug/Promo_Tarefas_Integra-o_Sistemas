/**
 * Plano 200, etapas A-08 (responsável por papel e chefe imediato), A-09 (rodízio
 * da fila) e A-10 (vendedor dono da carteira do Singu), contra o Postgres
 * DESCARTÁVEL que `scripts/testar-banco.sh` sobe (sql/*.sql aplicado 2×).
 *
 * Nunca aponte PROMO_TAREFAS_TESTE_DB para um banco de verdade: os testes apagam as tabelas.
 */
import pg from 'npm:pg@8.13.1';
import { assert, assertEquals, assertNotEquals } from 'jsr:@std/assert@1';

const URL_DB = Deno.env.get('PROMO_TAREFAS_TESTE_DB');
if (!URL_DB || !/127\.0\.0\.1|localhost/.test(URL_DB)) {
  throw new Error('PROMO_TAREFAS_TESTE_DB precisa apontar para o Postgres descartável local (scripts/testar-banco.sh)');
}
const db = new pg.Client({ connectionString: URL_DB });
await db.connect();

async function q<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query(sql, params)).rows as T[];
}

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const auth = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
// financeiro: ana, bruno, carla; dani coordena o financeiro (papel provisionado); edu é de compras.
// criacao (rodízio): fe, gil, hu.
const P = { ana: id(801), bruno: id(802), carla: id(803), dani: id(804), edu: id(805), fe: id(811), gil: id(812), hu: id(813) };

let seqEvento = 0;
const novoEvento = () => `20000000-0000-4000-8000-${String(++seqEvento).padStart(12, '0')}`;

async function zerar() {
  await q(`truncate public.tarefa_eventos, public.tarefa_checklist, public.tarefa_comentarios, public.tarefa_anexos,
                    public.tarefa_papeis_vagos, public.tarefas, public.regras_tarefa, public.tarefa_colunas,
                    public.tarefa_quadros, public.tarefa_inbox, public.acesso_usuario, public.acesso_papeis,
                    public.tarefa_times_dp, public.tarefa_rodizio_posicao, public.tarefa_carteira restart identity cascade`);
  const linhas: Array<[string, number, string, string | null, string | null]> = [
    [P.ana, 801, 'financeiro', 'analista_financeiro', P.dani],
    [P.bruno, 802, 'financeiro', 'assistente_financeiro', P.dani],
    [P.carla, 803, 'financeiro', 'assistente_financeiro', P.dani],
    [P.dani, 804, 'financeiro', 'gerente', null],
    [P.edu, 805, 'compras', 'comprador', null],
    [P.fe, 811, 'criacao', 'designer', null],
    [P.gil, 812, 'criacao', 'designer', null],
    [P.hu, 813, 'criacao', 'designer', null],
  ];
  // Ordem: chefe antes de quem aponta para ele (a FK de `chefe_id` e imediata).
  const porChefe = [...linhas.filter(([, , , , chefe]) => chefe === null),
                    ...linhas.filter(([, , , , chefe]) => chefe !== null)];
  for (const [col, n, dep, cargo, chefe] of porChefe) {
    await q(`insert into public.acesso_usuario (colaborador_id, auth_user_id, email, ativo, departamento_id, cargo_id, chefe_id)
             values ($1, $2, $3, true, $4, $5, $6)`, [col, auth(n), `p${n}@promo`, dep, cargo, chefe]);
  }
}

async function evento(tipo: string, dados: Record<string, unknown>, eventoId = novoEvento()) {
  const [r] = await q<{ r: Record<string, unknown> }>(
    tipo.startsWith('acesso.')
      ? `select public.tarefas_processar_acesso($1, $2, 'teste', $3::jsonb, 'dp') as r`
      : `select public.tarefas_processar_evento($1, $2, 'teste', $3::jsonb) as r`, [eventoId, tipo, JSON.stringify(dados)]);
  return r.r as { repetido: boolean; criadas: string[]; papeis_vagos?: Array<Record<string, string>>; vagas_fechadas?: string[]; aplicado?: Record<string, unknown> };
}

async function regra(responsavel: Record<string, unknown>, extra: Record<string, unknown> = {}): Promise<string> {
  const c = {
    sistema: 'finance', nome: 'Pagar fornecedor', evento: 'pagamento.solicitado', tipo: 'pagar_fornecedor',
    titulo_modelo: 'Pagar OC {oc}', time_id: 'financeiro', chave_negocio: 'compra:{oc}',
    responsavel: JSON.stringify(responsavel), ...extra,
  };
  const chaves = Object.keys(c);
  return (await q<{ id: string }>(
    `insert into public.regras_tarefa (${chaves.join(', ')}) values (${chaves.map((_, i) => `$${i + 1}`).join(', ')}) returning id`,
    Object.values(c)))[0].id;
}

async function tarefa(tid: string) {
  return (await q<{ responsavel_id: string | null; responsavel_origem: string | null; tipo: string; status: string; titulo: string; resultado: string | null }>(
    `select responsavel_id, responsavel_origem, tipo, status, titulo, resultado from public.tarefas where id = $1`, [tid]))[0];
}

/** colaborador.atualizado no formato do contrato do DP (dados + ids juntos, como o inbox entrega). */
function colaboradorAtualizado(col: string, campos: Record<string, unknown>, atualizadoEm: string) {
  return {
    dp_colaborador_id: col, colaborador_id: col, data_admissao: '2025-01-02', cargo: 'Cargo', departamento: 'Financeiro',
    campos_alterados: Object.keys(campos), atualizado_em: atualizadoEm, ...campos,
  };
}

// ---------------------------------------------------------------------------
// A-08: papel e chefe imediato
// ---------------------------------------------------------------------------
Deno.test('A-08: regra por papel cria para o ocupante; troca de cargo via colaborador.atualizado faz a próxima ir para o novo', async () => {
  await zerar();
  await regra({ tipo: 'papel', papel: 'analista_financeiro' });
  const r1 = await evento('pagamento.solicitado', { oc: 'oc-1' });
  const t1 = await tarefa(r1.criadas[0]);
  assertEquals([t1.responsavel_id, t1.responsavel_origem], [P.ana, 'papel']);

  // DP: ana sai do cargo, bruno entra.
  await evento('colaborador.atualizado', colaboradorAtualizado(P.ana, { cargo_id: 'assistente_financeiro' }, '2026-12-13T10:00:00Z'));
  await evento('colaborador.atualizado', colaboradorAtualizado(P.bruno, { cargo_id: 'analista_financeiro' }, '2026-12-13T10:00:00Z'));
  const r2 = await evento('pagamento.solicitado', { oc: 'oc-2' });
  assertEquals((await tarefa(r2.criadas[0])).responsavel_id, P.bruno);
  // a tarefa antiga continua com quem a recebeu (o papel vale para a PRÓXIMA)
  assertEquals((await tarefa(r1.criadas[0])).responsavel_id, P.ana);
});

Deno.test('A-08: papel provisionado pelo acesso.provisionar também ocupa; revogar tira', async () => {
  await zerar();
  await regra({ tipo: 'papel', papel: 'aprovador_pagamento', sistema: 'finance' });
  await evento('acesso.provisionar', { dp_colaborador_id: P.carla, sistema: 'finance', perfil: 'aprovador_pagamento', vigencia: { inicio: '2026-01-01T00:00:00Z' } });
  const r1 = await evento('pagamento.solicitado', { oc: 'oc-10' });
  assertEquals((await tarefa(r1.criadas[0])).responsavel_id, P.carla);
  // o mesmo perfil em OUTRO sistema não ocupa o papel do finance
  await evento('acesso.revogar', { dp_colaborador_id: P.carla, sistema: 'finance', perfil: 'aprovador_pagamento', vigencia: { inicio: '2026-12-13T00:00:00Z' } });
  await evento('acesso.provisionar', { dp_colaborador_id: P.bruno, sistema: 'supply', perfil: 'aprovador_pagamento', vigencia: { inicio: '2026-01-01T00:00:00Z' } });
  const r2 = await evento('pagamento.solicitado', { oc: 'oc-11' });
  assertEquals((await tarefa(r2.criadas[0])).responsavel_id, null);
  // revogar não apaga: a linha fica com ativo = false
  const [pap] = await q<{ ativo: boolean }>(`select ativo from public.acesso_papeis where colaborador_id = $1 and sistema = 'finance'`, [P.carla]);
  assertEquals(pap.ativo, false);
});

Deno.test('A-08: papel vago cai na fila e abre UMA tarefa ao coordenador; fecha sozinha quando o papel ganha ocupante', async () => {
  await zerar();
  await evento('acesso.provisionar', { dp_colaborador_id: P.dani, sistema: 'finance', perfil: 'coordenador', vigencia: { inicio: '2026-01-01T00:00:00Z' } });
  await regra({ tipo: 'papel', papel: 'analista_fiscal', do_time: true });
  const r1 = await evento('pagamento.solicitado', { oc: 'oc-20' });
  assertEquals((await tarefa(r1.criadas[0])).responsavel_id, null);           // fila do time
  assertEquals(r1.papeis_vagos?.length, 1);
  const vaga = await tarefa(r1.papeis_vagos![0].vaga_tarefa_id);
  assertEquals([vaga.tipo, vaga.responsavel_id, vaga.status], ['papel_vago', P.dani, 'todo']);
  assert(vaga.titulo.includes('analista_fiscal'));
  const [prazo] = await q<{ ok: boolean }>(`select prazo is not null and sla_horas_uteis = 4 as ok from public.tarefas where id = $1`, [r1.papeis_vagos![0].vaga_tarefa_id]);
  assert(prazo.ok, 'tarefa de papel vago nasce com prazo de 4 h úteis (tarefa_config)');

  // segundo evento com o papel ainda vago: nenhuma tarefa de vaga nova
  const r2 = await evento('pagamento.solicitado', { oc: 'oc-21' });
  assertEquals(r2.papeis_vagos![0].vaga_tarefa_id, r1.papeis_vagos![0].vaga_tarefa_id);
  const [n] = await q<{ n: number }>(`select count(*)::int as n from public.tarefas where tipo = 'papel_vago'`);
  assertEquals(n.n, 1);

  // a vaga é "por evento": ninguém fecha à mão
  const recusa = await db.query(`update public.tarefas set status = 'done' where id = $1`, [r1.papeis_vagos![0].vaga_tarefa_id])
    .then(() => null, (e: { hint?: string }) => e.hint);
  assertEquals(recusa, 'conclusao_por_evento');

  // o DP provisiona o papel para a carla: a vaga fecha sozinha e a próxima vai para ela
  const r3 = await evento('acesso.provisionar', { dp_colaborador_id: P.carla, sistema: 'finance', perfil: 'analista_fiscal', vigencia: { inicio: '2026-01-01T00:00:00Z' } });
  assertEquals(r3.vagas_fechadas, [r1.papeis_vagos![0].vaga_tarefa_id]);
  const fechada = await tarefa(r1.papeis_vagos![0].vaga_tarefa_id);
  assertEquals(fechada.status, 'done');
  assert(fechada.resultado!.includes('acesso.provisionar'));
  const r4 = await evento('pagamento.solicitado', { oc: 'oc-22' });
  assertEquals((await tarefa(r4.criadas[0])).responsavel_id, P.carla);
});

Deno.test('A-08: papel do coordenador vem da configuração (tarefa_config), não do código', async () => {
  await zerar();
  await q(`update public.tarefa_config set valor = '"gerente"' where chave = 'papel_coordenador'`);
  try {
    await regra({ tipo: 'papel', papel: 'tesoureiro', do_time: true });
    const r = await evento('pagamento.solicitado', { oc: 'oc-30' });
    assertEquals((await tarefa(r.papeis_vagos![0].vaga_tarefa_id)).responsavel_id, P.dani); // dani tem o cargo gerente
  } finally {
    await q(`update public.tarefa_config set valor = '"coordenador"' where chave = 'papel_coordenador'`);
  }
});

Deno.test('A-08: chefe_imediato resolve pelo chefe_id do DP; sem chefe vai para a fila', async () => {
  await zerar();
  await regra({ tipo: 'chefe_imediato', campo: 'solicitante_id' }, { nome: 'Aprovar', evento: 'despesa.lancada', chave_negocio: 'despesa:{despesa_id}', titulo_modelo: 'Aprovar despesa {despesa_id}' });
  const r1 = await evento('despesa.lancada', { despesa_id: 'd1', solicitante_id: P.ana });
  assertEquals([(await tarefa(r1.criadas[0])).responsavel_id, (await tarefa(r1.criadas[0])).responsavel_origem], [P.dani, 'chefe_imediato']);
  const r2 = await evento('despesa.lancada', { despesa_id: 'd2', solicitante_id: P.dani });   // dani não tem chefe
  assertEquals((await tarefa(r2.criadas[0])).responsavel_id, null);
  // o DP troca o chefe da ana (colaborador.atualizado): a próxima vai para o novo
  await evento('colaborador.atualizado', colaboradorAtualizado(P.ana, { chefe_id: P.edu }, '2026-12-13T11:00:00Z'));
  const r3 = await evento('despesa.lancada', { despesa_id: 'd3', solicitante_id: P.ana });
  assertEquals((await tarefa(r3.criadas[0])).responsavel_id, P.edu);
});

Deno.test('A-08: colaborador.* alimenta acesso_usuario com o de-para do departamento e ignora evento mais velho', async () => {
  await zerar();
  await q(`insert into public.tarefa_times_dp (dp_departamento, time_id) values ('7d1e0000-0000-4000-8000-000000000001', 'financeiro')`);
  const novo = id(899);
  const r = await evento('colaborador.criado', {
    dp_colaborador_id: novo, colaborador_id: novo, data_admissao: '2026-12-01', cargo: 'Analista', cargo_id: 'analista_financeiro',
    departamento: 'Financeiro', departamento_id: '7d1e0000-0000-4000-8000-000000000001', chefe_id: P.dani, ativo: true, status: 'ativo',
    email_corporativo: 'novo@promobrindes.com.br', atualizado_em: '2026-12-13T09:00:00Z',
  });
  assertEquals(r.aplicado?.aplicado, true);
  const [u] = await q<Record<string, unknown>>(`select departamento_id, cargo_id, chefe_id, email, auth_user_id from public.acesso_usuario where colaborador_id = $1`, [novo]);
  assertEquals(u, { departamento_id: 'financeiro', cargo_id: 'analista_financeiro', chefe_id: P.dani, email: 'novo@promobrindes.com.br', auth_user_id: null });
  // evento atrasado (mais velho) não desfaz o novo
  const velho = await evento('colaborador.atualizado', colaboradorAtualizado(novo, { cargo_id: 'estagiario' }, '2026-12-13T08:00:00Z'));
  assertEquals(velho.aplicado, { colaborador_id: novo, aplicado: false, motivo: 'evento_mais_velho' });
  const [u2] = await q<{ cargo_id: string }>(`select cargo_id from public.acesso_usuario where colaborador_id = $1`, [novo]);
  assertEquals(u2.cargo_id, 'analista_financeiro');
});

// ---------------------------------------------------------------------------
// A-09: rodízio
// ---------------------------------------------------------------------------
async function regraMockup(responsavel: Record<string, unknown> = { tipo: 'rodizio' }, extra: Record<string, unknown> = {}) {
  return await regra(responsavel, {
    sistema: 'design', nome: 'Criar mockup', evento: 'layout.solicitado', tipo: 'criar_mockup', time_id: 'criacao',
    titulo_modelo: 'Criar mockup — orc {orcamento}', chave_negocio: 'orc:{orcamento}', ...extra,
  });
}

Deno.test('A-09: três eventos seguidos para um time de 3 dão 1 tarefa a cada; o 4º volta ao primeiro', async () => {
  await zerar();
  await regraMockup();
  const quem: string[] = [];
  for (let i = 1; i <= 4; i++) {
    const r = await evento('layout.solicitado', { orcamento: `o${i}` });
    const t = await tarefa(r.criadas[0]);
    assertEquals(t.responsavel_origem, 'rodizio');
    quem.push(t.responsavel_id!);
  }
  assertEquals(quem.slice(0, 3).sort(), [P.fe, P.gil, P.hu].sort());
  assertEquals(quem[3], quem[0]);
});

Deno.test('A-09: membro desligado e de férias é pulado', async () => {
  await zerar();
  await regraMockup();
  await evento('colaborador.desligado', { ...colaboradorAtualizado(P.gil, { status: 'desligado', ativo: false }, '2026-12-13T12:00:00Z'), data_desligamento: '2026-12-13' });
  await evento('colaborador.atualizado', colaboradorAtualizado(P.hu, { status: 'ferias', ativo: true }, '2026-12-13T12:00:00Z'));
  const quem = new Set<string>();
  for (let i = 1; i <= 4; i++) {
    const r = await evento('layout.solicitado', { orcamento: `x${i}` });
    quem.add((await tarefa(r.criadas[0])).responsavel_id!);
  }
  assertEquals([...quem], [P.fe]);
  // desligado também perde o login (tarefas_meu_colaborador_id), férias não
  const [u] = await q<{ gil: boolean; hu: boolean }>(
    `select (select ativo from public.acesso_usuario where colaborador_id = $1) as gil,
            (select ativo from public.acesso_usuario where colaborador_id = $2) as hu`, [P.gil, P.hu]);
  assertEquals(u, { gil: false, hu: true });
});

Deno.test('A-09: dois eventos simultâneos nunca caem na mesma pessoa na mesma vez', async () => {
  await zerar();
  await regraMockup();
  const a = new pg.Client({ connectionString: URL_DB });
  const b = new pg.Client({ connectionString: URL_DB });
  await a.connect();
  await b.connect();
  try {
    for (let rodada = 0; rodada < 6; rodada++) {
      const corrida = async (c: pg.Client, orc: string) => {
        await c.query('begin');
        const r = await c.query(`select public.tarefas_processar_evento($1, 'layout.solicitado', 'teste', $2::jsonb) as r`,
          [novoEvento(), JSON.stringify({ orcamento: orc })]);
        await c.query('select pg_sleep(0.05)');                 // segura a trava para o outro esperar
        await c.query('commit');
        return (r.rows[0].r as { criadas: string[] }).criadas[0];
      };
      const [ta, tb] = await Promise.all([corrida(a, `c${rodada}a`), corrida(b, `c${rodada}b`)]);
      assertNotEquals((await tarefa(ta)).responsavel_id, (await tarefa(tb)).responsavel_id, `rodada ${rodada}`);
    }
    // 12 tarefas, 3 pessoas: 4 para cada (ninguém pulado, ninguém repetido)
    const cont = await q<{ n: number }>(`select count(*)::int as n from public.tarefas group by responsavel_id order by 1`);
    assertEquals(cont.map((c) => c.n), [4, 4, 4]);
  } finally {
    await a.end();
    await b.end();
  }
});

Deno.test('A-09: menor_carga vai para quem tem menos tarefas abertas no quadro; o quadro escolhe rodízio para a regra de fila', async () => {
  await zerar();
  const [{ id: quadro }] = await q<{ id: string }>(
    `insert into public.tarefa_quadros (sistema, time_id, nome, distribuicao) values ('design', 'criacao', 'Mockups', 'menor_carga') returning id`);
  // carga atual no quadro: fe 2, gil 0, hu 1
  for (const [quem, n] of [[P.fe, 2], [P.hu, 1]] as const) {
    for (let i = 0; i < n; i++) {
      await q(`insert into public.tarefas (sistema, titulo, time_id, quadro_id, responsavel_id) values ('design', 'carga', 'criacao', $1, $2)`, [quadro, quem]);
    }
  }
  await regraMockup({ tipo: 'fila' }, { quadro_id: quadro });
  const r1 = await evento('layout.solicitado', { orcamento: 'm1' });
  assertEquals([(await tarefa(r1.criadas[0])).responsavel_id, (await tarefa(r1.criadas[0])).responsavel_origem], [P.gil, 'rodizio']);
  // agora gil 1, hu 1 (empate): vai pela vez, depois do último (gil) = hu
  const r2 = await evento('layout.solicitado', { orcamento: 'm2' });
  assertEquals((await tarefa(r2.criadas[0])).responsavel_id, P.hu);
  // quadro de volta para 'fila': a regra de fila deixa sem dono
  await q(`update public.tarefa_quadros set distribuicao = 'fila' where id = $1`, [quadro]);
  const r3 = await evento('layout.solicitado', { orcamento: 'm3' });
  assertEquals((await tarefa(r3.criadas[0])).responsavel_id, null);
});

Deno.test('A-09: evento repetido e mesmo fato com outro evento_id não criam tarefa nem andam o rodízio', async () => {
  await zerar();
  await regraMockup();
  const ev = novoEvento();
  const r1 = await evento('layout.solicitado', { orcamento: 'r1' }, ev);
  const posicao = async () => (await q<{ u: string }>(`select ultimo_colaborador_id as u from public.tarefa_rodizio_posicao`))[0].u;
  const depois1 = await posicao();
  const rep = await evento('layout.solicitado', { orcamento: 'r1' }, ev);
  assertEquals([rep.repetido, rep.criadas], [true, []]);
  const outro = await evento('layout.solicitado', { orcamento: 'r1' });
  assertEquals([outro.repetido, outro.criadas], [false, []]);
  assertEquals(await posicao(), depois1);
  const [n] = await q<{ n: number }>(`select count(*)::int as n from public.tarefas`);
  assertEquals(n.n, 1);
  assertEquals((await tarefa(r1.criadas[0])).responsavel_id, depois1);
});

// ---------------------------------------------------------------------------
// A-10: carteira
// ---------------------------------------------------------------------------
async function regraCobrar() {
  return await regra({ tipo: 'carteira' }, {
    sistema: 'finance', nome: 'Cobrar boleto', evento: 'aviso.financeiro.boleto', tipo: 'cobrar_boleto',
    titulo_modelo: 'Cobrar boleto {boleto}', chave_negocio: 'boleto:{boleto}',
  });
}

Deno.test('A-10: empresa com dono vai para o vendedor; sem dono vai para a fila; transferir faz a próxima ir ao novo dono', async () => {
  await zerar();
  await regraCobrar();
  await evento('singu.carteira.transferida', { singu_empresa_id: 'emp-1', vendedor_colaborador_id: P.ana, transferida_em: '2026-12-01T10:00:00Z', transferencia_id: 't1' });
  const r1 = await evento('aviso.financeiro.boleto', { boleto: 'b1', singu_empresa_id: 'emp-1' });
  assertEquals([(await tarefa(r1.criadas[0])).responsavel_id, (await tarefa(r1.criadas[0])).responsavel_origem], [P.ana, 'carteira']);
  const r2 = await evento('aviso.financeiro.boleto', { boleto: 'b2', singu_empresa_id: 'emp-sem-dono' });
  assertEquals([(await tarefa(r2.criadas[0])).responsavel_id, (await tarefa(r2.criadas[0])).responsavel_origem], [null, 'fila']);

  await evento('singu.carteira.transferida', { singu_empresa_id: 'emp-1', vendedor_colaborador_id: P.bruno, transferida_em: '2026-12-10T10:00:00Z', transferencia_id: 't2' });
  const r3 = await evento('aviso.financeiro.boleto', { boleto: 'b3', singu_empresa_id: 'emp-1' });
  assertEquals((await tarefa(r3.criadas[0])).responsavel_id, P.bruno);
  // transferência velha que chega atrasada não volta a carteira
  const velha = await evento('singu.carteira.transferida', { singu_empresa_id: 'emp-1', vendedor_colaborador_id: P.carla, transferida_em: '2026-12-05T10:00:00Z', transferencia_id: 't3' });
  assertEquals(velha.aplicado, { singu_empresa_id: 'emp-1', aplicado: false });
  const r4 = await evento('aviso.financeiro.boleto', { boleto: 'b4', singu_empresa_id: 'emp-1' });
  assertEquals((await tarefa(r4.criadas[0])).responsavel_id, P.bruno);
  // vendedor desligado: a tarefa do cliente vai para a fila (não para outro vendedor)
  await evento('colaborador.desligado', { ...colaboradorAtualizado(P.bruno, { status: 'desligado', ativo: false }, '2026-12-13T12:00:00Z'), data_desligamento: '2026-12-13' });
  const r5 = await evento('aviso.financeiro.boleto', { boleto: 'b5', singu_empresa_id: 'emp-1' });
  assertEquals((await tarefa(r5.criadas[0])).responsavel_id, null);
});

Deno.test('A-10: nenhuma regra nem o app trocam o vendedor (carteira só pelo evento do Singu)', async () => {
  await zerar();
  await evento('singu.carteira.transferida', { singu_empresa_id: 'emp-9', vendedor_colaborador_id: P.ana, transferida_em: '2026-12-01T10:00:00Z', transferencia_id: 't9' });
  await db.query('begin');
  try {
    await db.query('set local role authenticated');
    await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [auth(801)]);
    for (const sql of [
      `select * from public.tarefa_carteira`,
      `update public.tarefa_carteira set vendedor_colaborador_id = '${P.carla}'`,
      `insert into public.tarefa_carteira (singu_empresa_id, vendedor_colaborador_id, transferida_em) values ('x', '${P.carla}', now())`,
      `select public.tarefas_resolver_responsavel('{"tipo":"carteira"}', '{}', 'financeiro')`,
    ]) {
      await db.query('savepoint s');
      const code = await db.query(sql).then(() => null, (e: { code?: string }) => e.code);
      await db.query('rollback to savepoint s');
      assertEquals(code, '42501', sql);
    }
  } finally {
    await db.query('rollback');
  }
});

// ---------------------------------------------------------------------------
// Gravação da regra e origem do responsável
// ---------------------------------------------------------------------------
Deno.test('regra com responsável inválido é recusada ao gravar', async () => {
  await zerar();
  for (const resp of [{ tipo: 'papel' }, { tipo: 'fixo', colaborador_id: 'ana' }, { tipo: 'rodizio', criterio: 'sorteio' }, { tipo: 'alcada' }]) {
    const code = await regra(resp).then(() => null, (e: { code?: string }) => e.code);
    assertEquals(code, '23514', JSON.stringify(resp));
  }
});

Deno.test('responsável escolhido na tela vira origem manual; o app não grava a origem', async () => {
  await zerar();
  await db.query('begin');
  try {
    await db.query('set local role authenticated');
    await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [auth(801)]);
    const [t] = (await db.query(
      `insert into public.tarefas (sistema, titulo, criado_por_id, responsavel_id) values ('finance', 'minha', $1, $1) returning id, responsavel_origem`,
      [P.ana])).rows;
    assertEquals(t.responsavel_origem, 'manual');
    await db.query('savepoint s');
    const code = await db.query(`update public.tarefas set responsavel_origem = 'carteira' where id = $1`, [t.id]).then(() => null, (e: { code?: string }) => e.code);
    await db.query('rollback to savepoint s');
    assertEquals(code, '42501');
  } finally {
    await db.query('rollback');
  }
});

Deno.test({
  name: 'fecha a conexão',
  fn: async () => { await db.end(); },
  sanitizeResources: false,
  sanitizeOps: false,
});
