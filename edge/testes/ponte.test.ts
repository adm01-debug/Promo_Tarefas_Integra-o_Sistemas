/**
 * Ponte tarefa -> outbox (0.15.0): conclusao, cancelamento, reabertura e a
 * penalidade DIARIA por atraso viram evento para quem pontua (Task_Gifts_V2,
 * direto do dono) e para o Zapp, contra o Postgres DESCARTAVEL que
 * `scripts/testar-banco.sh` sobe (sql/*.sql aplicado 2x).
 *
 * Regua do atraso: a mesma de tarefas_prazo_horas_uteis (fuso America/Sao_Paulo,
 * expediente 08:00-18:00 seg-sex, feriados do espelho). O dono mede; o
 * consumidor nunca recalcula. Todo evento publicado aqui passa pelo contrato
 * registrado (validarContrato com o par tipo + versao que saiu na outbox).
 */
import pg from 'npm:pg@8.13.1';
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { validarContrato } from '../_shared/promo-tarefas/contrato.ts';
import { conferirChaveNegocio } from '../_shared/promo-tarefas/chaveNegocio.ts';

const URL_DB = Deno.env.get('PROMO_TAREFAS_TESTE_DB');
if (!URL_DB || !/127\.0\.0\.1|localhost/.test(URL_DB)) {
  throw new Error('PROMO_TAREFAS_TESTE_DB precisa apontar para o Postgres descartavel local (scripts/testar-banco.sh)');
}
const db = new pg.Client({ connectionString: URL_DB });
await db.connect();

async function q<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query(sql, params)).rows as T[];
}

const ANA = { col: '00000000-0000-4000-8000-0000000000a1', auth: '10000000-0000-4000-8000-0000000000a1' };
const TIPOS = ['tarefa.concluida', 'tarefa.cancelada', 'tarefa.reaberta', 'tarefa.atrasada'];

interface Linha {
  tipo: string;
  versao: number;
  origem: string;
  chave_unica: string;
  ids: Record<string, unknown>;
  dados: Record<string, unknown>;
}

/** Banco limpo, Natal de 2026 no espelho e um destino que assina os 4 tipos. */
async function preparar() {
  await q(`truncate public.tarefa_eventos, public.tarefa_checklist, public.tarefas, public.regras_tarefa,
                    public.tarefa_inbox, public.acesso_usuario, public.tarefa_feriados restart identity cascade`);
  await q(`truncate public.outbox_entregas, public.outbox, public.evento_destinos, public.evento_publicacao_falha cascade`);
  await q(`insert into public.tarefa_feriados (data, nome, origem) values ('2026-12-25', 'Natal', 'nacional')`);
  await q(`insert into public.evento_destinos (nome, url, tipos, segredo_env)
           values ('task_gifts.pontos', 'http://127.0.0.1:9/eventos-inbox', $1, 'PROMO_EVENTOS_TASK_GIFTS')`, [TIPOS]);
  await q(`insert into public.acesso_usuario (colaborador_id, auth_user_id, email, ativo, departamento_id)
           values ($1, $2, 'ana@promo', true, 'financeiro')`, [ANA.col, ANA.auth]);
}

async function limpar() {
  await q(`truncate public.outbox_entregas, public.outbox, public.evento_destinos, public.evento_publicacao_falha cascade`);
  await q(`truncate public.tarefa_eventos, public.tarefa_checklist, public.tarefas, public.acesso_usuario,
                    public.tarefa_feriados restart identity cascade`);
}

async function novaTarefa(extra: { prazo?: string | null; responsavel?: string | null; titulo?: string } = {}): Promise<string> {
  const r = await q<{ id: string }>(
    `insert into public.tarefas (sistema, tipo, titulo, responsavel_id, time_id, prazo)
     values ('finance', 'pagar_fornecedor', $1, $2, 'financeiro', $3) returning id`,
    [extra.titulo ?? 'Pagar fornecedor', extra.responsavel === undefined ? ANA.col : extra.responsavel,
     extra.prazo === undefined ? '2026-12-24 17:00-03' : extra.prazo],
  );
  return r[0].id;
}

async function outbox(tipo?: string): Promise<Linha[]> {
  return await q<Linha>(
    `select tipo, versao, origem, chave_unica, ids, dados from public.outbox
      where ($1::text is null or tipo = $1) order by ocorrido_em, chave_unica`, [tipo ?? null]);
}

/** Todo evento da ponte tem de passar no contrato registrado e na chave declarada. */
function conferirContrato(l: Linha) {
  const r = validarContrato(l.tipo, l.versao, { ids: l.ids, dados: l.dados });
  assert(r.ok, `${l.tipo} v${l.versao}: ${r.erros.join(' | ')}`);
  assertEquals(conferirChaveNegocio(l.tipo, l.versao, l.chave_unica), null, `${l.tipo}: ${l.chave_unica}`);
}

const versaoDe = async (id: string) => Number((await q<{ v: string }>('select versao as v from public.tarefas where id = $1', [id]))[0].v);

// --- a regua: ida e volta com tarefas_prazo_horas_uteis -------------------------

Deno.test('horas_uteis_entre(t, prazo_horas_uteis(t, h)) = h, com e sem calendario', async () => {
  await preparar();
  const casos: [string, number][] = [
    ['2026-12-24 17:00-03', 8],     // Natal + fim de semana no meio
    ['2026-12-18 17:00-03', 8],     // sexta -> segunda
    ['2026-12-19 10:00-03', 3],     // sabado: conta da abertura de segunda
    ['2026-12-21 06:00-03', 0.5],   // antes da abertura
    ['2026-12-21 12:30-03', 25],    // varios dias
    ['2026-12-21 18:30-03', 10],    // depois do fechamento
  ];
  for (const vez of ['com Natal', 'espelho vazio']) {
    if (vez === 'espelho vazio') await q('truncate public.tarefa_feriados');
    for (const [t, h] of casos) {
      const r = await q<{ h: string }>(
        `select public.tarefas_horas_uteis_entre($1::timestamptz, public.tarefas_prazo_horas_uteis($1::timestamptz, $2::numeric)) as h`,
        [t, h]);
      assertEquals(Number(r[0].h), h, `${vez}: ${t} + ${h} h`);
    }
  }
  const r = (await q<Record<string, string | null>>(`select
      public.tarefas_horas_uteis_entre('2026-12-28 10:00-03', '2026-12-28 09:00-03') as invertido,
      public.tarefas_horas_uteis_entre(null, now()) as nulo`))[0];
  assertEquals(Number(r.invertido), 0);
  assertEquals(r.nulo, null);
  // +-infinity nao tem medida (null, com e sem espelho) e janela de mais de 4000
  // dias levanta 22023 em vez de varrer dia a dia sem fim.
  for (const vez of ['espelho vazio', 'com Natal']) {
    if (vez === 'com Natal') await q(`insert into public.tarefa_feriados (data, nome, origem) values ('2026-12-25', 'Natal', 'nacional')`);
    const inf = (await q<Record<string, string | null>>(`select
        public.tarefas_horas_uteis_entre('-infinity', now()) as menos,
        public.tarefas_horas_uteis_entre(now(), 'infinity') as mais`))[0];
    assertEquals(inf, { menos: null, mais: null }, vez);
    const erro = await q(`select public.tarefas_horas_uteis_entre('0001-01-01', '2026-12-28 10:00-03')`).catch((e) => e);
    assertEquals((erro as { code?: string }).code, '22023', vez);
  }
  await limpar();
});

// --- conclusao, cancelamento e reabertura -----------------------------------

Deno.test('concluir publica tarefa.concluida v2 com versao=2 na outbox e o atraso em horas uteis', async () => {
  await preparar();
  const id = await novaTarefa();
  // 24/12 17:00 -> 28/12 15:00 com o Natal no meio = 8 h uteis de atraso.
  await q(`update public.tarefas set status = 'done', concluida_em = '2026-12-28 15:00-03' where id = $1`, [id]);
  const v = await versaoDe(id);

  const [l] = await outbox('tarefa.concluida');
  assertEquals(l.versao, 2);
  assertEquals(l.origem, 'finance');
  assertEquals(l.chave_unica, `tarefa:${id}:v${v}`);
  assertEquals(l.ids, { tarefa_dono_id: id, dp_colaborador_id: ANA.col });
  assertEquals(l.dados.atraso_horas_uteis, 8);
  assertEquals(l.dados.versao_dono, v);
  assertEquals(l.dados.tipo, 'pagar_fornecedor');
  assertEquals(l.dados.responsavel_colaborador_id, ANA.col);
  assertEquals(new Date(l.dados.concluida_em as string).toISOString(), '2026-12-28T18:00:00.000Z');
  conferirContrato(l);
  // A entrega nasce para o destino que assina o tipo, na mesma transacao.
  assertEquals((await q<{ n: string }>(`select count(*) as n from public.outbox_entregas where destino = 'task_gifts.pontos'`))[0].n, '1');
  // O historico local continua igual (nao mudou de formato).
  assertEquals((await q<{ tipo: string }>(`select tipo from public.tarefa_eventos where tarefa_id = $1 order by seq desc limit 1`, [id]))[0].tipo,
    'tarefa.concluida');
  await limpar();
});

Deno.test('concluir antes do prazo da atraso 0; tarefa sem prazo nem responsavel sai sem esses campos', async () => {
  await preparar();
  const noPrazo = await novaTarefa();
  await q(`update public.tarefas set status = 'done', concluida_em = '2026-12-24 09:00-03' where id = $1`, [noPrazo]);
  const semNada = await novaTarefa({ prazo: null, responsavel: null, titulo: 'Fila sem dono' });
  await q(`update public.tarefas set status = 'done' where id = $1`, [semNada]);

  const linhas = await outbox('tarefa.concluida');
  assertEquals(linhas.length, 2);
  const a = linhas.find((l) => l.ids.tarefa_dono_id === noPrazo)!;
  assertEquals(a.dados.atraso_horas_uteis, 0);
  const b = linhas.find((l) => l.ids.tarefa_dono_id === semNada)!;
  assertEquals(b.ids, { tarefa_dono_id: semNada });
  for (const campo of ['prazo', 'responsavel_colaborador_id', 'atraso_horas_uteis']) {
    assert(!(campo in b.dados), `${campo} devia vir ausente`);
  }
  linhas.forEach(conferirContrato);
  await limpar();
});

Deno.test('cancelar publica cancelada v2; reabrir publica reaberta; concluir de novo e evento novo', async () => {
  await preparar();
  const id = await novaTarefa();
  await q(`update public.tarefas set status = 'cancelled', motivo_cancelamento = 'desistiu' where id = $1`, [id]);
  const vCancel = await versaoDe(id);
  await q(`update public.tarefas set status = 'todo' where id = $1`, [id]);
  const vReab = await versaoDe(id);
  await q(`update public.tarefas set status = 'done' where id = $1`, [id]);
  const vConc1 = await versaoDe(id);
  await q(`update public.tarefas set status = 'doing' where id = $1`, [id]);
  await q(`update public.tarefas set titulo = 'Pagar fornecedor (revisto)' where id = $1`, [id]);   // nao publica
  await q(`update public.tarefas set status = 'done' where id = $1`, [id]);
  const vConc2 = await versaoDe(id);

  // Cada update e uma transacao: ocorrido_em (now()) poe a outbox em ordem.
  const linhas = await outbox();
  assertEquals(linhas.map((l) => `${l.tipo}@${l.versao}:${l.chave_unica}`), [
    `tarefa.cancelada@2:tarefa:${id}:v${vCancel}`,
    `tarefa.reaberta@1:tarefa:${id}:v${vReab}`,
    `tarefa.concluida@2:tarefa:${id}:v${vConc1}`,
    `tarefa.reaberta@1:tarefa:${id}:v${vConc1 + 1}`,
    `tarefa.concluida@2:tarefa:${id}:v${vConc2}`,
  ]);
  const cancel = linhas.find((l) => l.tipo === 'tarefa.cancelada')!;
  assertEquals(cancel.dados.motivo_cancelamento, 'Desistiu');
  assert(typeof cancel.dados.concluida_em === 'string', 'cancelada leva a data do cancelamento em concluida_em');
  const reabertas = linhas.filter((l) => l.tipo === 'tarefa.reaberta');
  assertEquals(reabertas.map((l) => l.dados.status_anterior).sort(), ['cancelled', 'done']);
  linhas.forEach(conferirContrato);
  await limpar();
});

Deno.test('troca direta entre done e cancelled: reaberta + novo final, com a data e o atraso DESTA transicao', async () => {
  await preparar();
  const id = await novaTarefa({ prazo: '2026-12-01 10:00-03' });
  // Cancelada "antes do prazo" (data informada), depois concluida direto, ja atrasada.
  await q(`update public.tarefas set status = 'cancelled', motivo_cancelamento = 'Prazo', concluida_em = '2026-11-30 10:00-03' where id = $1`, [id]);
  await q(`update public.tarefas set status = 'done' where id = $1`, [id]);
  const vConc = await versaoDe(id);
  await q(`update public.tarefas set status = 'cancelled', motivo_cancelamento = 'Prazo' where id = $1`, [id]);
  const vCanc = await versaoDe(id);

  const linhas = await outbox();
  linhas.forEach(conferirContrato);
  const de = (v: number) => linhas.filter((l) => l.chave_unica === `tarefa:${id}:v${v}`).map((l) => l.tipo).sort();
  assertEquals(de(vConc), ['tarefa.concluida', 'tarefa.reaberta']);
  assertEquals(de(vCanc), ['tarefa.cancelada', 'tarefa.reaberta']);
  const conc = linhas.find((l) => l.tipo === 'tarefa.concluida')!;
  const reab = linhas.filter((l) => l.tipo === 'tarefa.reaberta');
  assertEquals(reab.map((l) => `${l.dados.status_anterior}@${l.dados.versao_dono}`).sort(),
    [`cancelled@${vConc}`, `done@${vCanc}`]);

  // A conclusao leva a propria data (nao a do cancelamento de 30/11) e o atraso ate ela.
  const esperado = (await q<{ em: string; h: string }>(
    `select concluida_em as em, round(public.tarefas_horas_uteis_entre(prazo, concluida_em), 2) as h
       from public.tarefas where id = $1`, [id]))[0];
  assert(new Date(conc.dados.concluida_em as string).getTime() > new Date('2026-12-01T13:00:00Z').getTime(),
    `concluida_em ${conc.dados.concluida_em} veio do cancelamento anterior`);
  assert((conc.dados.atraso_horas_uteis as number) > 0, 'concluiu depois do prazo: atraso > 0');
  // O cancelamento seguinte tambem leva a propria data, igual a que ficou na tarefa.
  const canc = linhas.filter((l) => l.tipo === 'tarefa.cancelada').find((l) => l.dados.versao_dono === vCanc)!;
  assertEquals(new Date(canc.dados.concluida_em as string).getTime(), new Date(esperado.em).getTime());
  assertEquals(canc.dados.atraso_horas_uteis, Number(esperado.h));
  await limpar();
});

Deno.test('mudar o prazo no mesmo update que conclui nao zera o atraso: mede contra o prazo de antes', async () => {
  await preparar();
  const id = await novaTarefa({ prazo: '2026-12-01 10:00-03' });
  await q(`update public.tarefas set status = 'done', prazo = now() + interval '1 day' where id = $1`, [id]);
  const [l] = await outbox('tarefa.concluida');
  conferirContrato(l);
  assertEquals(new Date(l.dados.prazo as string).toISOString(), '2026-12-01T13:00:00.000Z');
  const h = (await q<{ h: string }>(
    `select round(public.tarefas_horas_uteis_entre('2026-12-01 10:00-03', concluida_em), 2) as h from public.tarefas where id = $1`, [id]))[0].h;
  assertEquals(l.dados.atraso_horas_uteis, Number(h));
  assert(Number(h) > 0);
  await limpar();
});

Deno.test('prazo sem medida nao trava a tarefa nem a varredura das outras', async () => {
  await preparar();
  // A trava da tabela barra +-infinity (o app grava prazo pela API).
  const erro = await q(`insert into public.tarefas (sistema, titulo, time_id, prazo)
                        values ('finance', 'x', 'financeiro', '-infinity')`).catch((e) => e);
  assertEquals((erro as { code?: string }).code, '23514');

  const normal = await novaTarefa();                                   // 24/12 17:00
  const antiga = await novaTarefa({ prazo: '2010-01-04 10:00-03', titulo: 'Prazo de 2010' });   // > 4000 dias
  await db.query('begin');
  try {
    await db.query('set local statement_timeout = 5000');
    // Linha que ja existia antes da trava (not valid): -infinity gravado sem ela.
    await db.query('alter table public.tarefas drop constraint tarefas_prazo_finito');
    const inf = (await db.query(`insert into public.tarefas (sistema, titulo, time_id, prazo, responsavel_id)
                                 values ('finance', 'Infinita', 'financeiro', '-infinity', $1) returning id`, [ANA.col])).rows[0].id;
    // Varredura: as duas sem medida sao puladas, a normal sai.
    assertEquals((await db.query(`select public.tarefas_varrer_atrasos('2026-12-28 08:15-03') as n`)).rows[0].n, 1);
    const atrasadas = (await db.query(`select ids->>'tarefa_dono_id' as id from public.outbox where tipo = 'tarefa.atrasada'`)).rows;
    assertEquals(atrasadas.map((r: { id: string }) => r.id), [normal]);
    // Concluir continua funcionando; o evento sai sem atraso_horas_uteis.
    for (const t of [inf, antiga]) {
      await db.query(`update public.tarefas set status = 'done' where id = $1`, [t]);
      const l = (await db.query(`select tipo, versao, origem, chave_unica, ids, dados from public.outbox
                                  where tipo = 'tarefa.concluida' and ids->>'tarefa_dono_id' = $1`, [t])).rows[0] as Linha;
      conferirContrato(l);
      assert(!('atraso_horas_uteis' in l.dados), `${t}: atraso devia vir ausente`);
    }
  } finally {
    await db.query('rollback');                 // a trava volta para os outros testes
  }
  await limpar();
});

Deno.test('quem conclui pelo app (authenticated, RLS) tambem publica: o gatilho grava como dono', async () => {
  await preparar();
  const id = await novaTarefa();
  await db.query('begin');
  try {
    await db.query('set local role authenticated');
    await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [ANA.auth]);
    const r = await db.query(`update public.tarefas set status = 'done' where id = $1`, [id]);
    assertEquals(r.rowCount, 1);
    await db.query('commit');
  } catch (e) {
    await db.query('rollback');
    throw e;
  }
  assertEquals((await outbox('tarefa.concluida')).length, 1);
  await limpar();
});

// --- penalidade diaria ---------------------------------------------------------

Deno.test('varredura: 1 evento por tarefa atrasada por dia util; 2x no mesmo dia nao duplica', async () => {
  await preparar();
  const atrasada = await novaTarefa();                                          // prazo qui 24/12 17:00
  const cedo = await novaTarefa({ prazo: '2026-12-28 07:00-03', titulo: 'Venceu antes da abertura' });
  const meio = await novaTarefa({ prazo: '2026-12-28 08:05-03', titulo: 'Venceu 10 min antes da varredura' });
  await novaTarefa({ prazo: '2027-01-15 12:00-03', titulo: 'No prazo' });       // futuro: fica fora
  await novaTarefa({ prazo: null, titulo: 'Sem prazo' });                       // sem prazo: fica fora
  const fechada = await novaTarefa({ titulo: 'Ja concluida' });
  await q(`update public.tarefas set status = 'done' where id = $1`, [fechada]);
  await q(`truncate public.outbox_entregas, public.outbox cascade`);

  const varrer = async (agora: string) =>
    Number((await q<{ n: number }>('select public.tarefas_varrer_atrasos($1::timestamptz) as n', [agora]))[0].n);

  // Segunda 28/12 08:15: as duas vencidas antes da abertura, uma vez cada. A que
  // venceu as 08:05 ainda nao conta hoje (a abertura do dia nao e depois do prazo).
  assertEquals(await varrer('2026-12-28 08:15-03'), 2);
  assertEquals(await varrer('2026-12-28 08:15-03'), 0);
  assertEquals(await varrer('2026-12-28 17:00-03'), 0);       // mesmo dia, outra hora
  let linhas = await outbox('tarefa.atrasada');
  assertEquals(linhas.length, 2);
  linhas.forEach(conferirContrato);
  const a = linhas.find((l) => l.ids.tarefa_dono_id === atrasada)!;
  assertEquals(a.versao, 1);
  assertEquals(a.chave_unica, `tarefa:${atrasada}:atraso:2026-12-28`);
  assertEquals(new Date(a.dados.dia as string).toISOString(), '2026-12-28T03:00:00.000Z');  // 00:00 em Brasilia
  assertEquals(a.dados.dias_uteis_atraso, 1);                 // 25 Natal, 26-27 fim de semana
  assertEquals(a.dados.atraso_horas_uteis, 1.25);             // 1 h na quinta + 15 min de segunda
  const c = linhas.find((l) => l.ids.tarefa_dono_id === cedo)!;
  assertEquals(c.dados.dias_uteis_atraso, 1);                 // venceu antes da abertura: conta o proprio dia
  assertEquals(c.dados.atraso_horas_uteis, 0.25);

  // Terca 29/12: novo dia, novo evento; o contador sobe 1 por dia util, sem repetir.
  assertEquals(await varrer('2026-12-29 08:15-03'), 3);
  linhas = await outbox('tarefa.atrasada');
  assertEquals(linhas.length, 5);
  linhas.forEach(conferirContrato);
  const a2 = linhas.find((l) => l.chave_unica === `tarefa:${atrasada}:atraso:2026-12-29`)!;
  assertEquals(a2.dados.dias_uteis_atraso, 2);
  assertEquals(a2.dados.atraso_horas_uteis, 11.25);
  const m = linhas.filter((l) => l.ids.tarefa_dono_id === meio);
  assertEquals(m.map((l) => l.dados.dias_uteis_atraso), [1]);
  assertEquals(m[0].dados.atraso_horas_uteis, 10.17);        // 28/12 08:05-18:00 + 15 min
  assertEquals(await varrer('2026-12-30 08:15-03'), 3);
  assertEquals((await outbox('tarefa.atrasada')).filter((l) => l.ids.tarefa_dono_id === meio)
    .map((l) => l.dados.dias_uteis_atraso), [1, 2]);

  // Feriado e fim de semana: nada.
  assertEquals(await varrer('2026-12-25 08:15-03'), 0);
  assertEquals(await varrer('2027-01-02 08:15-03'), 0);

  // Concluida, sai da varredura.
  await q(`update public.tarefas set status = 'done' where id = $1`, [atrasada]);
  assertEquals(await varrer('2026-12-31 08:15-03'), 2);
  await limpar();
});

Deno.test('varredura sem destino que assine tarefa.atrasada: 0 e nenhuma falha por tarefa por dia', async () => {
  await preparar();
  await novaTarefa();
  await q(`update public.evento_destinos set tipos = '{tarefa.concluida}'`);
  assertEquals((await q<{ n: number }>(`select public.tarefas_varrer_atrasos('2026-12-28 08:15-03') as n`))[0].n, 0);
  assertEquals((await q<{ n: string }>('select count(*) as n from public.evento_publicacao_falha'))[0].n, '0');
  assertEquals((await outbox()).length, 0);
  await limpar();
});

Deno.test('varredura so roda como service_role (app e anon nao chamam)', async () => {
  const pode = (await q<Record<string, boolean>>(`select
      has_function_privilege('anon', 'public.tarefas_varrer_atrasos(timestamptz)', 'execute') as anon,
      has_function_privilege('authenticated', 'public.tarefas_varrer_atrasos(timestamptz)', 'execute') as app,
      has_function_privilege('service_role', 'public.tarefas_varrer_atrasos(timestamptz)', 'execute') as servico,
      has_function_privilege('authenticated', 'public.tarefas_publicar_ponte(public.tarefas, text, timestamptz)', 'execute') as ponte`))[0];
  assertEquals(pode, { anon: false, app: false, servico: true, ponte: false });
});

// --- sem o kit de eventos ------------------------------------------------------

Deno.test('sem o kit (sem eventos_publicar) nada quebra: historico local segue e a varredura devolve 0', async () => {
  await preparar();
  const id = await novaTarefa();
  await db.query('begin');
  try {
    await db.query('drop function public.eventos_publicar(text, text, jsonb, jsonb, text, int)');
    await db.query(`update public.tarefas set status = 'done' where id = $1`, [id]);
    await db.query(`update public.tarefas set status = 'todo' where id = $1`, [id]);
    const tipos = (await db.query(`select tipo from public.tarefa_eventos where tarefa_id = $1 order by seq`, [id])).rows
      .map((r: { tipo: string }) => r.tipo);
    assertEquals(tipos, ['tarefa.criada', 'tarefa.concluida', 'tarefa.atualizada']);
    assertEquals((await db.query(`select public.tarefas_varrer_atrasos('2026-12-28 08:15-03') as n`)).rows[0].n, 0);
    assertEquals((await db.query('select count(*)::int as n from public.outbox')).rows[0].n, 0);
  } finally {
    await db.query('rollback');                 // o kit volta para os outros testes
  }
  await limpar();
});

Deno.test('chamador antigo de eventos_publicar (5 argumentos) segue funcionando e sai com versao 1', async () => {
  await preparar();
  const r = await q<{ id: string }>(
    `select public.eventos_publicar('tarefa.atrasada', 'teste', '{}'::jsonb, '{}'::jsonb, 'tarefa:x:atraso:2026-12-28') as id`);
  assert(r[0].id);
  assertEquals((await q<{ versao: number }>('select versao from public.outbox'))[0].versao, 1);
  await limpar();
});

// --- 0.15.1: origem da tarefa e trava do prazo ----------------------------------

const BIA = { col: '00000000-0000-4000-8000-0000000000b1', auth: '10000000-0000-4000-8000-0000000000b1' };
const CHEFE = { col: '00000000-0000-4000-8000-0000000000c1', auth: '10000000-0000-4000-8000-0000000000c1' };

/** Ana tem a Chefe como chefe imediata; Bia e colega do mesmo time. */
async function prepararPessoas() {
  await preparar();
  // A FK de `chefe_id` e imediata: a linha do chefe nasce primeiro.
  await q(`insert into public.acesso_usuario (colaborador_id, auth_user_id, email, ativo, departamento_id)
           values ($1, $2, 'bia@promo', true, 'financeiro'), ($3, $4, 'chefe@promo', true, 'financeiro')`,
    [BIA.col, BIA.auth, CHEFE.col, CHEFE.auth]);
  await q(`update public.acesso_usuario set chefe_id = $1 where colaborador_id = $2`, [CHEFE.col, ANA.col]);
}

async function tarefaDe(criadoPor: string | null, responsavel: string | null = ANA.col): Promise<string> {
  const r = await q<{ id: string }>(
    `insert into public.tarefas (sistema, tipo, titulo, responsavel_id, criado_por_id, time_id, prazo)
     values ('finance', 'pagar_fornecedor', 'Pagar fornecedor', $1, $2, 'financeiro', '2026-12-24 17:00-03') returning id`,
    [responsavel, criadoPor]);
  return r[0].id;
}

/** Roda um UPDATE como o app (authenticated + RLS) de quem tem o auth_user_id dado. */
async function comoApp(auth: string, sql: string, params: unknown[]): Promise<{ linhas: number; erro?: { code?: string; hint?: string } }> {
  await db.query('begin');
  try {
    await db.query('set local role authenticated');
    await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [auth]);
    const r = await db.query(sql, params);
    await db.query('commit');
    return { linhas: r.rowCount ?? 0 };
  } catch (e) {
    await db.query('rollback');
    return { linhas: 0, erro: e as { code?: string; hint?: string } };
  }
}

const prazoDe = async (id: string) =>
  new Date((await q<{ p: Date }>('select prazo as p from public.tarefas where id = $1', [id]))[0].p).toISOString();

Deno.test('origem no evento: regra, propria (criou para si) e atribuida (criou para outra pessoa)', async () => {
  await prepararPessoas();
  const deRegra = await tarefaDe(null);
  const propria = await tarefaDe(ANA.col);
  const atribuida = await tarefaDe(BIA.col);
  await q(`update public.tarefas set status = 'done' where id = any($1)`, [[deRegra, propria, atribuida]]);
  // cancelar e reabrir tambem levam a origem
  await q(`update public.tarefas set status = 'cancelled', motivo_cancelamento = 'Valor' where id = $1`, [atribuida]);

  const linhas = await outbox();
  const origemDe = (tipo: string, id: string) =>
    linhas.find((l) => l.tipo === tipo && l.ids.tarefa_dono_id === id)!.dados.origem;
  assertEquals(origemDe('tarefa.concluida', deRegra), 'regra');
  assertEquals(origemDe('tarefa.concluida', propria), 'propria');
  assertEquals(origemDe('tarefa.concluida', atribuida), 'atribuida');
  assertEquals(origemDe('tarefa.reaberta', atribuida), 'atribuida');
  assertEquals(origemDe('tarefa.cancelada', atribuida), 'atribuida');
  linhas.forEach(conferirContrato);
  await limpar();
});

Deno.test('origem na penalidade diaria: tarefa propria sai marcada propria em tarefa.atrasada', async () => {
  await prepararPessoas();
  const propria = await tarefaDe(ANA.col);
  const atribuida = await tarefaDe(BIA.col);
  // 28/12/2026 (segunda) 09:00: prazo 24/12 17:00, Natal no meio = 1 dia util de atraso.
  assertEquals((await q<{ n: number }>(`select public.tarefas_varrer_atrasos('2026-12-28 09:00-03') as n`))[0].n, 2);
  const linhas = await outbox('tarefa.atrasada');
  assertEquals(linhas.find((l) => l.ids.tarefa_dono_id === propria)!.dados.origem, 'propria');
  assertEquals(linhas.find((l) => l.ids.tarefa_dono_id === atribuida)!.dados.origem, 'atribuida');
  linhas.forEach(conferirContrato);
  await limpar();
});

Deno.test('trava do prazo: responsavel que nao criou NAO muda o prazo; o resto da tarefa ele edita', async () => {
  await prepararPessoas();
  const id = await tarefaDe(BIA.col);
  const r = await comoApp(ANA.auth, `update public.tarefas set prazo = '2027-01-30 17:00-03' where id = $1`, [id]);
  assertEquals(r.erro?.code, '42501');
  assertEquals(r.erro?.hint, 'prazo_travado');
  assertEquals(await prazoDe(id), '2026-12-24T20:00:00.000Z');
  // mesmo update com outro campo junto tambem cai inteiro
  const junto = await comoApp(ANA.auth, `update public.tarefas set titulo = 'x', prazo = null where id = $1`, [id]);
  assertEquals(junto.erro?.hint, 'prazo_travado');
  // sem mexer no prazo, segue normal (inclusive concluir)
  const ok = await comoApp(ANA.auth, `update public.tarefas set titulo = 'Pagar fornecedor X', status = 'doing' where id = $1`, [id]);
  assertEquals(ok, { linhas: 1 });
  await limpar();
});

Deno.test('trava do prazo: quem criou, o chefe do responsavel e o servidor mudam; dono da propria tarefa tambem', async () => {
  await prepararPessoas();
  const atribuida = await tarefaDe(BIA.col);
  assertEquals(await comoApp(BIA.auth, `update public.tarefas set prazo = '2027-01-05 17:00-03' where id = $1`, [atribuida]), { linhas: 1 });
  assertEquals(await comoApp(CHEFE.auth, `update public.tarefas set prazo = '2027-01-06 17:00-03' where id = $1`, [atribuida]), { linhas: 1 });
  assertEquals(await prazoDe(atribuida), '2027-01-06T20:00:00.000Z');

  const propria = await tarefaDe(ANA.col);
  assertEquals(await comoApp(ANA.auth, `update public.tarefas set prazo = '2027-01-07 17:00-03' where id = $1`, [propria]), { linhas: 1 });

  // tarefa de regra: o responsavel nao muda, o chefe muda, o servidor muda
  const deRegra = await tarefaDe(null);
  assertEquals((await comoApp(ANA.auth, `update public.tarefas set prazo = '2027-01-08 17:00-03' where id = $1`, [deRegra])).erro?.hint, 'prazo_travado');
  assertEquals(await comoApp(CHEFE.auth, `update public.tarefas set prazo = '2027-01-08 17:00-03' where id = $1`, [deRegra]), { linhas: 1 });
  await q(`update public.tarefas set prazo = '2027-01-09 17:00-03' where id = $1`, [deRegra]);
  assertEquals(await prazoDe(deRegra), '2027-01-09T20:00:00.000Z');
  await limpar();
});

/** Roda SQL direto, sem trocar de role (equivalente ao servidor) — devolve o hint do gatilho. */
async function comoServidor(sql: string, params: unknown[] = []): Promise<{ linhas: number; erro?: { code?: string; hint?: string } }> {
  await db.query('begin');
  try {
    const r = await db.query(sql, params);
    await db.query('commit');
    return { linhas: r.rowCount ?? 0 };
  } catch (e) {
    await db.query('rollback');
    return { linhas: 0, erro: e as { code?: string; hint?: string } };
  }
}

Deno.test('coerencia coluna x quadro x status (plano 200, etapa A-02): o gatilho recusa coluna de outro quadro ou com status diferente', async () => {
  await preparar();
  const [quadroA] = await q<{ id: string }>(
    `insert into public.tarefa_quadros (sistema, time_id, nome) values ('finance', 'financeiro', 'Quadro A') returning id`);
  const [quadroB] = await q<{ id: string }>(
    `insert into public.tarefa_quadros (sistema, time_id, nome) values ('finance', 'financeiro', 'Quadro B') returning id`);
  const [colunaDoingA] = await q<{ id: string }>(
    `insert into public.tarefa_colunas (quadro_id, nome, status, posicao) values ($1, 'Fazendo', 'doing', 0) returning id`, [quadroA.id]);
  const [colunaDoingB] = await q<{ id: string }>(
    `insert into public.tarefa_colunas (quadro_id, nome, status, posicao) values ($1, 'Fazendo', 'doing', 0) returning id`, [quadroB.id]);

  // INSERT: coluna de outro quadro é recusada quando o quadro_id é informado.
  assertEquals((await comoServidor(
    `insert into public.tarefas (sistema, tipo, titulo, time_id, quadro_id, coluna_id, status)
     values ('finance', 'avulsa', 'x', 'financeiro', $1, $2, 'doing')`,
    [quadroA.id, colunaDoingB.id],
  )).erro?.hint, 'coluna_incoerente');

  // INSERT: coluna com status diferente do da tarefa é recusada.
  assertEquals((await comoServidor(
    `insert into public.tarefas (sistema, tipo, titulo, time_id, quadro_id, coluna_id, status)
     values ('finance', 'avulsa', 'x', 'financeiro', $1, $2, 'todo')`,
    [quadroA.id, colunaDoingA.id],
  )).erro?.hint, 'coluna_incoerente');

  // INSERT coerente passa.
  assertEquals(await comoServidor(
    `insert into public.tarefas (sistema, tipo, titulo, time_id, quadro_id, coluna_id, status)
     values ('finance', 'avulsa', 'x', 'financeiro', $1, $2, 'doing')`,
    [quadroA.id, colunaDoingA.id],
  ), { linhas: 1 });

  // UPDATE: mover a tarefa para a coluna de OUTRO quadro também é recusado.
  const [tarefa] = await q<{ id: string }>(`select id from public.tarefas where titulo = 'x' limit 1`);
  assertEquals((await comoServidor(
    `update public.tarefas set coluna_id = $1 where id = $2`, [colunaDoingB.id, tarefa.id],
  )).erro?.hint, 'coluna_incoerente');

  await limpar();
});

Deno.test({
  name: 'fim',
  fn: async () => { await db.end(); },
  sanitizeResources: false,
  sanitizeOps: false,
});
