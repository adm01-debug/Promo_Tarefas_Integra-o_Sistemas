/**
 * Cálculo único de dias e horas úteis (decisão do dono, 14/12/2026), no banco:
 * seção 0.2 de `sql/promo_tarefas_modelo.sql`, contra o Postgres DESCARTÁVEL que
 * `scripts/testar-banco.sh` sobe.
 *
 * Os casos são os mesmos da tela (`src/hooks/tasks/__tests__/diasUteis.test.ts`)
 * e da edge (`edge/_shared/promo-tarefas/horasUteis.test.ts`): as três formas
 * têm de dar a mesma resposta. Calendário: 04/12/2026 é sexta; 25/12/2026
 * (Natal) é sexta; 31/12/2025 é quarta, 01/01/2026 quinta e 02/01/2026 sexta.
 */
import pg from 'npm:pg@8.13.1';
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';

const URL_DB = Deno.env.get('PROMO_TAREFAS_TESTE_DB');
if (!URL_DB || !/127\.0\.0\.1|localhost/.test(URL_DB)) {
  throw new Error('PROMO_TAREFAS_TESTE_DB precisa apontar para o Postgres descartável local (scripts/testar-banco.sh)');
}

const db = new pg.Client({ connectionString: URL_DB });
await db.connect();

async function um<T = unknown>(expr: string, params: unknown[] = []): Promise<T> {
  return (await db.query(`select ${expr} as v`, params)).rows[0].v as T;
}
const dia = (expr: string, params: unknown[] = []) => um<string | null>(`(${expr})::text`, params);
/** Instante devolvido, em UTC, no formato do `toISOString()` da tela. */
const utc = (expr: string, params: unknown[] = []) =>
  um<string | null>(`to_char((${expr}) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS".000Z"')`, params);
const em = (iso: string) => new Date(iso).toISOString();

const NATAL_E_SEGUNDA = `'{2026-12-25,2026-12-28}'::date[]`;
const VAZIA = `'{}'::date[]`;

// --- dias --------------------------------------------------------------------

Deno.test('dia útil é segunda a sexta fora da lista; lista vazia só tira o fim de semana', async () => {
  assertEquals(await um(`public.tarefas_dia_util('2026-12-04', ${VAZIA})`), true);
  assertEquals(await um(`public.tarefas_dia_util('2026-12-05', ${VAZIA})`), false);
  assertEquals(await um(`public.tarefas_dia_util('2026-12-06', ${VAZIA})`), false);
  assertEquals(await um(`public.tarefas_dia_util('2026-12-25', ${VAZIA})`), true);
  assertEquals(await um(`public.tarefas_dia_util('2026-12-25', ${NATAL_E_SEGUNDA})`), false);
  assertEquals(await um(`public.tarefas_dia_util('2026-12-25', null)`), true);
});

Deno.test('somar e subtrair dias úteis: fim de semana, feriado no meio, sexta + segunda, virada de ano', async () => {
  assertEquals(await dia(`public.tarefas_somar_dias_uteis('2026-12-04', 1, ${VAZIA})`), '2026-12-07');
  assertEquals(await dia(`public.tarefas_somar_dias_uteis('2026-12-05', 1, ${VAZIA})`), '2026-12-07');
  assertEquals(await dia(`public.tarefas_subtrair_dias_uteis('2026-12-07', 1, ${VAZIA})`), '2026-12-04');
  assertEquals(await dia(`public.tarefas_subtrair_dias_uteis('2026-12-06', 1, ${VAZIA})`), '2026-12-04');

  assertEquals(await dia(`public.tarefas_somar_dias_uteis('2026-12-07', 3, '{2026-12-09}')`), '2026-12-11');
  assertEquals(await dia(`public.tarefas_subtrair_dias_uteis('2026-12-11', 3, '{2026-12-09}')`), '2026-12-07');

  assertEquals(await dia(`public.tarefas_somar_dias_uteis('2026-12-24', 1, ${NATAL_E_SEGUNDA})`), '2026-12-29');
  assertEquals(await dia(`public.tarefas_subtrair_dias_uteis('2026-12-29', 1, ${NATAL_E_SEGUNDA})`), '2026-12-24');

  assertEquals(await dia(`public.tarefas_somar_dias_uteis('2025-12-31', 1, '{2026-01-01}')`), '2026-01-02');
  assertEquals(await dia(`public.tarefas_subtrair_dias_uteis('2026-01-02', 1, '{2026-01-01}')`), '2025-12-31');

  // "2 dias úteis antes do vencimento": vence na terça, cai na sexta.
  assertEquals(await dia(`public.tarefas_subtrair_dias_uteis('2026-12-08', 2, ${VAZIA})`), '2026-12-04');
});

Deno.test('n = 0 devolve o próprio dia; lista vazia conta o Natal como dia comum; null devolve null', async () => {
  assertEquals(await dia(`public.tarefas_somar_dias_uteis('2026-12-05', 0, ${VAZIA})`), '2026-12-05');
  assertEquals(await dia(`public.tarefas_subtrair_dias_uteis('2026-12-25', 0, ${NATAL_E_SEGUNDA})`), '2026-12-25');
  assertEquals(await dia(`public.tarefas_somar_dias_uteis('2026-12-24', 1, ${VAZIA})`), '2026-12-25');
  assertEquals(await dia(`public.tarefas_somar_dias_uteis('2026-12-24', 2, ${VAZIA})`), '2026-12-28');
  assertEquals(await dia(`public.tarefas_somar_dias_uteis(null, 2, ${VAZIA})`), null);
  assertEquals(await dia(`public.tarefas_somar_dias_uteis('2026-12-24', null, ${VAZIA})`), null);
});

Deno.test('n negativo ou gigante levanta 22023', async () => {
  for (const sql of [
    `public.tarefas_somar_dias_uteis('2026-12-04', -1, ${VAZIA})`,
    `public.tarefas_subtrair_dias_uteis('2026-12-04', 3701, ${VAZIA})`,
    `public.tarefas_dias_uteis_entre('2026-01-01', '2040-01-01', ${VAZIA})`,
    `public.tarefas_somar_horas_uteis('2026-12-04T12:00:00Z', -1)`,
    `public.tarefas_somar_horas_uteis('2026-12-04T12:00:00Z', 20001)`,
    `public.tarefas_somar_horas_uteis('2026-12-04T12:00:00Z', 1, ${VAZIA}, '18:00', '08:00')`,
    `public.tarefas_ajustar_para_janela('2026-12-04T12:00:00Z', ${VAZIA}, '09:00', '09:00')`,
  ]) {
    const e = await assertRejects(() => um(sql)) as { code?: string };
    assertEquals(e.code, '22023', sql);
  }
});

Deno.test('dias úteis entre: depois de a até b, inclusive; negativo de trás para a frente; inverso da soma', async () => {
  assertEquals(await um(`public.tarefas_dias_uteis_entre('2026-12-04', '2026-12-11', ${VAZIA})`), 5);
  assertEquals(await um(`public.tarefas_dias_uteis_entre('2026-12-04', '2026-12-11', '{2026-12-09}')`), 4);
  assertEquals(await um(`public.tarefas_dias_uteis_entre('2026-12-11', '2026-12-04', ${VAZIA})`), -5);
  assertEquals(await um(`public.tarefas_dias_uteis_entre('2026-12-04', '2026-12-04', ${VAZIA})`), 0);
  assertEquals(await um(`public.tarefas_dias_uteis_entre('2026-12-04', '2026-12-06', ${VAZIA})`), 0);
  assertEquals(await um(`public.tarefas_dias_uteis_entre('2025-12-31', '2026-01-02', '{2026-01-01}')`), 1);
  for (const n of [0, 1, 2, 5, 23, 260]) {
    assertEquals(await um(
      `public.tarefas_dias_uteis_entre('2026-12-04', public.tarefas_somar_dias_uteis('2026-12-04', $1, ${NATAL_E_SEGUNDA}), ${NATAL_E_SEGUNDA})`, [n]), n);
    assertEquals(await um(
      `public.tarefas_dias_uteis_entre('2026-12-04', public.tarefas_subtrair_dias_uteis('2026-12-04', $1, ${NATAL_E_SEGUNDA}), ${NATAL_E_SEGUNDA})`, [n]), 0 - n);
  }
});

Deno.test('último dia útil até a data e próximo dia útil', async () => {
  assertEquals(await dia(`public.tarefas_ultimo_dia_util_ate('2026-12-04', ${VAZIA})`), '2026-12-04');
  assertEquals(await dia(`public.tarefas_proximo_dia_util('2026-12-04', ${VAZIA})`), '2026-12-04');
  assertEquals(await dia(`public.tarefas_ultimo_dia_util_ate('2026-12-06', ${VAZIA})`), '2026-12-04');
  assertEquals(await dia(`public.tarefas_proximo_dia_util('2026-12-06', ${VAZIA})`), '2026-12-07');
  assertEquals(await dia(`public.tarefas_ultimo_dia_util_ate('2026-12-28', ${NATAL_E_SEGUNDA})`), '2026-12-24');
  assertEquals(await dia(`public.tarefas_proximo_dia_util('2026-12-25', ${NATAL_E_SEGUNDA})`), '2026-12-29');
  assertEquals(await dia(`public.tarefas_ultimo_dia_util_ate('2026-01-01', '{2026-01-01}')`), '2025-12-31');
  assertEquals(await dia(`public.tarefas_proximo_dia_util('2026-01-01', '{2026-01-01}')`), '2026-01-02');
});

// --- horas -------------------------------------------------------------------

Deno.test('4 h úteis a partir de sexta 16:30 = segunda 10:30; a partir de 20:00 conta da próxima abertura', async () => {
  assertEquals(await utc(`public.tarefas_somar_horas_uteis('2026-12-04T16:30:00-03:00', 4)`), em('2026-12-07T10:30:00-03:00'));
  assertEquals(await utc(`public.tarefas_somar_horas_uteis('2026-12-07T20:00:00-03:00', 4)`), em('2026-12-08T12:00:00-03:00'));
  assertEquals(await utc(`public.tarefas_somar_horas_uteis('2026-12-04T20:00:00-03:00', 4)`), em('2026-12-07T12:00:00-03:00'));
  // Fim do expediente fica no fim do expediente; 0 h devolve o próprio início.
  assertEquals(await utc(`public.tarefas_somar_horas_uteis('2026-12-07T16:00:00-03:00', 2)`), em('2026-12-07T18:00:00-03:00'));
  assertEquals(await utc(`public.tarefas_somar_horas_uteis('2026-12-05T11:00:00-03:00', 0)`), em('2026-12-05T11:00:00-03:00'));
});

Deno.test('horas úteis atravessam noite, feriado e fim de semana; lista vazia conta o Natal', async () => {
  assertEquals(
    await utc(`public.tarefas_somar_horas_uteis('2026-12-24T17:00:00-03:00', 3, ${NATAL_E_SEGUNDA})`),
    em('2026-12-29T10:00:00-03:00'));
  assertEquals(
    await utc(`public.tarefas_somar_horas_uteis('2026-12-24T17:00:00-03:00', 3, ${VAZIA})`),
    em('2026-12-25T10:00:00-03:00'));
});

Deno.test('a janela vale no fuso passado (Manaus −1 h, Rio Branco −2 h) e pode ser outra', async () => {
  assertEquals(
    await utc(`public.tarefas_somar_horas_uteis('2026-12-04T16:30:00-04:00', 4, ${VAZIA}, '08:00', '18:00', 'America/Manaus')`),
    em('2026-12-07T10:30:00-04:00'));
  assertEquals(
    await utc(`public.tarefas_somar_horas_uteis('2026-12-04T16:30:00-05:00', 4, ${VAZIA}, '08:00', '18:00', 'America/Rio_Branco')`),
    em('2026-12-07T10:30:00-05:00'));
  // O mesmo instante, lido em São Paulo, já são 17:30: sobra meia hora na sexta.
  assertEquals(await utc(`public.tarefas_somar_horas_uteis('2026-12-04T16:30:00-04:00', 4)`), em('2026-12-07T11:30:00-03:00'));
  assertEquals(
    await utc(`public.tarefas_somar_horas_uteis('2026-12-07T09:00:00-03:00', 2, ${VAZIA}, '09:00', '12:00')`),
    em('2026-12-07T11:00:00-03:00'));
});

Deno.test('horário de verão no caminho não muda a hora local; hora inexistente vira instante real', async () => {
  // Sexta 02/11/2018 17:00 (−03:00) + 2 h → segunda 05/11 09:00, já em −02:00.
  assertEquals(await utc(`public.tarefas_somar_horas_uteis('2018-11-02T17:00:00-03:00', 2)`), '2018-11-05T11:00:00.000Z');
  // Teerã, terça 22/03/2022: 00:00 pulou para 01:00. Janela 00:00–06:00.
  assertEquals(
    await utc(`public.tarefas_ajustar_para_janela('2022-03-21T12:00:00Z', ${VAZIA}, '00:00', '06:00', 'Asia/Tehran')`),
    '2022-03-21T20:30:00.000Z');
  // A régua da tela para hora inexistente (`deParede`) é a do Postgres.
  assertEquals(await utc(`'2018-11-04 00:30'::timestamp at time zone 'America/Sao_Paulo'`), '2018-11-04T03:30:00.000Z');
});

Deno.test('ajustar para a janela: dentro fica; antes abre no dia; fechamento, noite, sábado e feriado vão adiante', async () => {
  assertEquals(await utc(`public.tarefas_ajustar_para_janela('2026-12-04T08:00:00-03:00')`), em('2026-12-04T08:00:00-03:00'));
  assertEquals(await utc(`public.tarefas_ajustar_para_janela('2026-12-04T17:59:00-03:00')`), em('2026-12-04T17:59:00-03:00'));
  assertEquals(await utc(`public.tarefas_ajustar_para_janela('2026-12-04T06:10:00-03:00')`), em('2026-12-04T08:00:00-03:00'));
  assertEquals(await utc(`public.tarefas_ajustar_para_janela('2026-12-04T18:00:00-03:00')`), em('2026-12-07T08:00:00-03:00'));
  assertEquals(await utc(`public.tarefas_ajustar_para_janela('2026-12-07T20:00:00-03:00')`), em('2026-12-08T08:00:00-03:00'));
  assertEquals(await utc(`public.tarefas_ajustar_para_janela('2026-12-05T11:00:00-03:00')`), em('2026-12-07T08:00:00-03:00'));
  assertEquals(
    await utc(`public.tarefas_ajustar_para_janela('2026-12-25T10:00:00-03:00', ${NATAL_E_SEGUNDA})`),
    em('2026-12-29T08:00:00-03:00'));
  assertEquals(
    await utc(`public.tarefas_ajustar_para_janela('2026-12-04T12:30:00-04:00', ${VAZIA}, '09:00', '12:00', 'America/Manaus')`),
    em('2026-12-07T09:00:00-04:00'));
});

// --- espelho de feriados -----------------------------------------------------

Deno.test('feriados do espelho: sem local vem tudo; com local, nacionais + estado/cidade', async () => {
  await db.query('begin');
  try {
    await db.query('truncate public.tarefa_feriados');
    await db.query(`insert into public.tarefa_feriados (data, nome, origem, uf, cidade) values
      ('2026-12-25', 'Natal', 'nacional', null, null),
      ('2026-09-07', 'Independência', null, null, null),
      ('2026-10-24', 'Aniversário de Goiânia', 'municipal', 'GO', 'Goiânia'),
      ('2026-07-09', 'Revolução Constitucionalista', 'estadual', 'SP', null),
      ('2026-01-25', 'Aniversário de São Paulo', 'municipal', 'SP', 'São Paulo')`);
    const lista = (args: string) => um<string>(`public.tarefas_feriados_do_espelho(${args})::text`);
    assertEquals(await lista(''), '{2026-01-25,2026-07-09,2026-09-07,2026-10-24,2026-12-25}');
    assertEquals(await lista(`'go', 'goiânia'`), '{2026-09-07,2026-10-24,2026-12-25}');
    assertEquals(await lista(`'SP', 'Campinas'`), '{2026-07-09,2026-09-07,2026-12-25}');
    assertEquals(await lista(`'SP', 'São Paulo'`), '{2026-01-25,2026-07-09,2026-09-07,2026-12-25}');
    // 09/07/2026 é quinta: feriado só em SP.
    assertEquals(await um(`public.tarefas_dia_util('2026-07-09', public.tarefas_feriados_do_espelho('SP'))`), false);
    assertEquals(await um(`public.tarefas_dia_util('2026-07-09', public.tarefas_feriados_do_espelho('GO', 'Goiânia'))`), true);

    // Com o espelho preenchido, a régua nova e a do prazo da tarefa (0.1) dão o mesmo instante.
    for (const [inicio, horas] of [
      ['2026-12-04T16:30:00-03:00', 4], ['2026-12-24T17:00:00-03:00', 3], ['2026-12-05T11:00:00-03:00', 1],
      ['2026-12-07T20:00:00-03:00', 26.5], ['2026-12-23T07:00:00-03:00', 100],
    ] as const) {
      assertEquals(
        await utc(`public.tarefas_somar_horas_uteis($1::timestamptz, $2::numeric, public.tarefas_feriados_do_espelho())`, [inicio, horas]),
        await utc(`public.tarefas_prazo_horas_uteis($1::timestamptz, $2::numeric)`, [inicio, horas]),
        `${inicio} + ${horas} h`);
    }
    // 0.23.4: com o lugar do sistema na configuração, feriado de outra cidade ou estado não para o prazo.
    const [quintaSP, sextaGyn] = [`public.tarefas_eh_dia_util('2026-07-09')`, `public.tarefas_eh_dia_util('2026-10-23')`];
    await db.query(`insert into public.tarefa_feriados (data, nome, origem, uf, cidade) values ('2026-10-23', 'Só em Goiânia', 'municipal', 'GO', 'Goiânia')`);
    assertEquals([await um(quintaSP), await um(sextaGyn)], [false, false], 'sem configuração, todos contam, como até a 0.23.3');
    const morar = (valor: string) => db.query(`insert into public.tarefa_config (chave, valor) values ('calendario_local', $1)
                                               on conflict (chave) do update set valor = excluded.valor`, [valor]);
    await morar('{"uf": "sp", "cidade": "São Paulo"}');
    assertEquals([await um(quintaSP), await um(sextaGyn)], [false, true]);
    assertEquals(await lista(''), '{2026-01-25,2026-07-09,2026-09-07,2026-12-25}');
    await morar('{"uf": "SP", "cidade": "Campinas"}');
    assertEquals(await lista(''), '{2026-07-09,2026-09-07,2026-12-25}', '25/01 é feriado só na capital');
    assertEquals(await lista(`'GO', 'Goiânia'`), '{2026-09-07,2026-10-23,2026-10-24,2026-12-25}', 'lugar pedido vence a configuração');
    await morar('{}');
    assertEquals(await um(sextaGyn), false, 'configuração vazia vale como sem configuração');

    // Espelho vazio devolve lista vazia, nunca null.
    await db.query('truncate public.tarefa_feriados');
    assertEquals(await lista(''), '{}');
  } finally {
    await db.query('rollback');
  }
});

Deno.test('o evento do DP grava uf e cidade no espelho', async () => {
  await db.query('begin');
  try {
    await db.query('truncate public.tarefa_feriados');
    await db.query(
      `select public.tarefas_processar_evento($1::uuid, 'calendario.feriado.criado', 'departamento_pessoal', $2::jsonb)`,
      [crypto.randomUUID(), JSON.stringify({ data: '2026-10-24', nome: 'Aniversário de Goiânia', origem: 'municipal', uf: 'GO', cidade: 'Goiânia' })],
    );
    const r = (await db.query(`select data::text, origem, uf, cidade from public.tarefa_feriados`)).rows;
    assertEquals(r, [{ data: '2026-10-24', origem: 'municipal', uf: 'GO', cidade: 'Goiânia' }]);
  } finally {
    await db.query('rollback');
  }
});

// --- espelho por id do feriado no DP (0.19.6) --------------------------------

/** Como o `tarefas-inbox` entrega: os `ids` do envelope juntos de `dados`. */
async function feriado(tipo: 'criado' | 'alterado' | 'removido', dados: Record<string, unknown>) {
  await db.query(
    `select public.tarefas_processar_evento($1::uuid, $2, 'departamento_pessoal', $3::jsonb)`,
    [crypto.randomUUID(), `calendario.feriado.${tipo}`, JSON.stringify(dados)],
  );
}
type LinhaDoEspelho = { dp_feriado_id: string | null; data: string; cidade: string | null; ativo: boolean };
const espelho = async () => (await db.query(
  `select dp_feriado_id, data::text, cidade, removido_em is null as ativo
     from public.tarefa_feriados order by dp_feriado_id nulls last, data, cidade`)).rows as LinhaDoEspelho[];
const utilEm = (diaIso: string, local: string) =>
  um<boolean>(`public.tarefas_dia_util('${diaIso}', public.tarefas_feriados_do_espelho(${local}))`);

Deno.test('dois feriados locais no mesmo dia coexistem; remover um mantém o outro', async () => {
  await db.query('begin');
  try {
    await db.query('truncate public.tarefa_feriados');
    // 11/06/2026 é quinta: feriado em Goiânia e em Campinas, cada um com o seu id no DP.
    const goiania = { dp_feriado_id: 'f-goiania', data: '2026-06-11', nome: 'Padroeira', origem: 'municipal', uf: 'GO', cidade: 'Goiânia' };
    const campinas = { dp_feriado_id: 'f-campinas', data: '2026-06-11', nome: 'Fundação', origem: 'municipal', uf: 'SP', cidade: 'Campinas' };
    await feriado('criado', goiania);
    await feriado('criado', campinas);
    assertEquals(await espelho(), [
      { dp_feriado_id: 'f-campinas', data: '2026-06-11', cidade: 'Campinas', ativo: true },
      { dp_feriado_id: 'f-goiania', data: '2026-06-11', cidade: 'Goiânia', ativo: true },
    ]);
    // Sem local, a data entra uma vez só na lista.
    assertEquals(await um(`public.tarefas_feriados_do_espelho()::text`), '{2026-06-11}');
    assertEquals(await utilEm('2026-06-11', `'GO', 'Goiânia'`), false);
    assertEquals(await utilEm('2026-06-11', `'SP', 'Campinas'`), false);
    assertEquals(await utilEm('2026-06-11', `'SP', 'São Paulo'`), true);
    assertEquals(await um(`public.tarefas_eh_dia_util('2026-06-11')`), false);

    // Evento repetido do mesmo id (outro evento_id) não duplica.
    await feriado('criado', { ...campinas, nome: 'Fundação de Campinas' });
    assertEquals((await espelho()).length, 2);
    assertEquals(await um(`(select nome from public.tarefa_feriados where dp_feriado_id = 'f-campinas')`), 'Fundação de Campinas');

    // Remover o de Goiânia: a linha fica (inativa) e o de Campinas continua valendo.
    await feriado('removido', { dp_feriado_id: 'f-goiania', data: '2026-06-11', uf: 'GO', cidade: 'Goiânia' });
    await feriado('removido', { dp_feriado_id: 'f-goiania', data: '2026-06-11', uf: 'GO', cidade: 'Goiânia' });
    assertEquals(await espelho(), [
      { dp_feriado_id: 'f-campinas', data: '2026-06-11', cidade: 'Campinas', ativo: true },
      { dp_feriado_id: 'f-goiania', data: '2026-06-11', cidade: 'Goiânia', ativo: false },
    ]);
    assertEquals(await utilEm('2026-06-11', `'GO', 'Goiânia'`), true);
    assertEquals(await utilEm('2026-06-11', `'SP', 'Campinas'`), false);
    assertEquals(await um(`public.tarefas_eh_dia_util('2026-06-11')`), false);
    // Quem lê a tabela pela tela (authenticated) não enxerga o removido.
    await db.query('savepoint papel');
    await db.query('set local role authenticated');
    assertEquals(await um(`(select string_agg(cidade, ',') from public.tarefa_feriados)`), 'Campinas');
    await db.query('rollback to savepoint papel');

    // `criado` depois de `removido` do mesmo id reativa a mesma linha.
    await feriado('criado', goiania);
    assertEquals((await espelho()).map((l) => l.ativo), [true, true]);
    assertEquals(await utilEm('2026-06-11', `'GO', 'Goiânia'`), false);

    // Removidos os dois, o dia volta a ser útil e nenhuma linha some.
    // O segundo vem como o gatilho do DP manda hoje: o id em `dados.feriado_id`.
    await feriado('removido', { dp_feriado_id: 'f-goiania', data: '2026-06-11' });
    await feriado('removido', { feriado_id: 'f-campinas', data: '2026-06-11' });
    assertEquals((await espelho()).map((l) => l.ativo), [false, false]);
    assertEquals(await um(`public.tarefas_eh_dia_util('2026-06-11')`), true);
    assertEquals(await um(`public.tarefas_feriados_do_espelho()::text`), '{}');
  } finally {
    await db.query('rollback');
  }
});

Deno.test('linha antiga sem id continua contando e só sai pelo próprio feriado', async () => {
  await db.query('begin');
  try {
    await db.query('truncate public.tarefa_feriados');
    await db.query(`insert into public.tarefa_feriados (data, nome, origem, uf, cidade) values
      ('2026-06-11', 'Padroeira', 'municipal', 'GO', 'Goiânia'),
      ('2026-06-12', 'Ponte', null, null, null)`);
    assertEquals(await utilEm('2026-06-11', `'GO', 'Goiânia'`), false);
    assertEquals(await um(`public.tarefas_eh_dia_util('2026-06-12')`), false);

    // Feriado de outra cidade no mesmo dia: entra ao lado; removê-lo não toca a linha antiga.
    await feriado('criado', { dp_feriado_id: 'f-campinas', data: '2026-06-11', origem: 'municipal', uf: 'SP', cidade: 'Campinas' });
    await feriado('removido', { dp_feriado_id: 'f-campinas', data: '2026-06-11', uf: 'SP', cidade: 'Campinas' });
    assertEquals(await utilEm('2026-06-11', `'GO', 'Goiânia'`), false);
    assertEquals(await utilEm('2026-06-11', `'SP', 'Campinas'`), true);

    // O DP reenvia o `criado` do feriado antigo: a linha ganha o id, não duplica.
    await feriado('criado', { dp_feriado_id: 'f-goiania', data: '2026-06-11', nome: 'Padroeira', origem: 'municipal', uf: 'GO', cidade: 'Goiânia' });
    assertEquals(await espelho(), [
      { dp_feriado_id: 'f-campinas', data: '2026-06-11', cidade: 'Campinas', ativo: false },
      { dp_feriado_id: 'f-goiania', data: '2026-06-11', cidade: 'Goiânia', ativo: true },
      { dp_feriado_id: null, data: '2026-06-12', cidade: null, ativo: true },
    ]);

    // Remoção com id que o espelho não conhece: vale a linha antiga do mesmo dia e lugar.
    await feriado('removido', { dp_feriado_id: 'f-ponte', data: '2026-06-12' });
    assertEquals(await um(`public.tarefas_eh_dia_util('2026-06-12')`), true);
    assertEquals((await espelho()).length, 3);
  } finally {
    await db.query('rollback');
  }
});

Deno.test('espelho no formato antigo (uma linha por data) migra sem perder linha, e reaplicar não duplica', async () => {
  const modelo = await Deno.readTextFile(new URL('../../sql/promo_tarefas_modelo.sql', import.meta.url));
  const trecho = modelo.slice(
    modelo.indexOf('create table if not exists public.tarefa_feriados'),
    modelo.indexOf('alter table public.tarefa_feriados enable row level security'),
  );
  assert(trecho.includes('tarefa_feriados_dp_feriado_id_uk'), 'trecho do espelho não encontrado no modelo');
  await db.query('begin');
  try {
    // Volta a tabela ao formato de antes da 0.19.6: data como chave, sem id nem removido_em.
    await db.query('truncate public.tarefa_feriados');
    await db.query(`drop policy tarefa_feriados_ler on public.tarefa_feriados`);   // depende de removido_em
    await db.query(`alter table public.tarefa_feriados drop column id, drop column dp_feriado_id, drop column removido_em`);
    await db.query(`alter table public.tarefa_feriados add primary key (data)`);
    await db.query(`insert into public.tarefa_feriados (data, nome, origem, uf, cidade) values
      ('2026-12-25', 'Natal', 'nacional', null, null),
      ('2026-06-11', 'Padroeira', 'municipal', 'GO', 'Goiânia')`);
    const linhas = async () => (await db.query(
      `select data::text, nome, origem, uf, cidade from public.tarefa_feriados order by data`)).rows;
    const antes = await linhas();

    await db.query(trecho);
    const ids = (await db.query(`select id from public.tarefa_feriados order by data`)).rows;
    await db.query(trecho);                            // reaplicar: mesmas linhas, mesmos ids
    assertEquals(await linhas(), antes);
    assertEquals((await db.query(`select id from public.tarefa_feriados order by data`)).rows, ids);
    assertEquals(await um(`(select count(*)::int from public.tarefa_feriados where dp_feriado_id is null and removido_em is null)`), 2);
    assertEquals(await um(`public.tarefas_eh_dia_util('2026-12-25')`), false);
    assertEquals(await utilEm('2026-06-11', `'GO', 'Goiânia'`), false);

    // Agora cabe o segundo feriado local do mesmo dia.
    await feriado('criado', { dp_feriado_id: 'f-campinas', data: '2026-06-11', origem: 'municipal', uf: 'SP', cidade: 'Campinas' });
    assertEquals(await um(`(select count(*)::int from public.tarefa_feriados where data = '2026-06-11')`), 2);
  } finally {
    await db.query('rollback');
  }
});

// --- calendario.feriado.alterado (0.19.8) ------------------------------------

/** Espelho sem feriado ativo, sem apagar linha: o que já existia fica removido (a transação é desfeita no fim). */
const esvaziarEspelho = () =>
  db.query(`update public.tarefa_feriados set removido_em = now() where removido_em is null`);
/** Só as linhas destes testes: ids `alt-…` e as antigas (sem id) de nome `legado-alt`. */
const linhasAlt = async () => (await db.query(
  `select dp_feriado_id, data::text, cidade, removido_em is null as ativo
     from public.tarefa_feriados
    where dp_feriado_id like 'alt-%' or (dp_feriado_id is null and nome = 'legado-alt')
    order by dp_feriado_id nulls last, data, cidade`)).rows as LinhaDoEspelho[];

Deno.test('alterado: mudar a data move o feriado; mudar a cidade troca o lugar; repetido não duplica', async () => {
  await db.query('begin');
  try {
    await esvaziarEspelho();
    // 11/06/2026 é quinta e 12/06/2026 é sexta.
    const goiania = { dp_feriado_id: 'alt-goiania', data: '2026-06-11', nome: 'Padroeira', origem: 'municipal', uf: 'GO', cidade: 'Goiânia' };
    await feriado('criado', goiania);
    assertEquals(await utilEm('2026-06-11', `'GO', 'Goiânia'`), false);
    assertEquals(await utilEm('2026-06-12', `'GO', 'Goiânia'`), true);

    // Data nova: o dia antigo volta a ser útil, o novo deixa de ser. Uma linha só.
    const movido = { ...goiania, data: '2026-06-12', nome: 'Padroeira (transferida)' };
    await feriado('alterado', movido);
    await feriado('alterado', movido);                 // repetido, outro evento_id: nada muda
    assertEquals(await linhasAlt(), [{ dp_feriado_id: 'alt-goiania', data: '2026-06-12', cidade: 'Goiânia', ativo: true }]);
    assertEquals(await utilEm('2026-06-11', `'GO', 'Goiânia'`), true);
    assertEquals(await utilEm('2026-06-12', `'GO', 'Goiânia'`), false);
    assertEquals(await um(`public.tarefas_eh_dia_util('2026-06-11')`), true);
    assertEquals(await um(`public.tarefas_eh_dia_util('2026-06-12')`), false);
    assertEquals(
      await um(`(select nome || '|' || origem || '|' || uf from public.tarefa_feriados where dp_feriado_id = 'alt-goiania')`),
      'Padroeira (transferida)|municipal|GO',
    );

    // Cidade nova (id em `dados.feriado_id`, como o gatilho do DP manda): sai de Goiânia, vale em Anápolis.
    await feriado('alterado', { feriado_id: 'alt-goiania', data: '2026-06-12', nome: 'Padroeira', origem: 'municipal', uf: 'GO', cidade: 'Anápolis' });
    assertEquals(await linhasAlt(), [{ dp_feriado_id: 'alt-goiania', data: '2026-06-12', cidade: 'Anápolis', ativo: true }]);
    assertEquals(await utilEm('2026-06-12', `'GO', 'Goiânia'`), true);
    assertEquals(await utilEm('2026-06-12', `'GO', 'Anápolis'`), false);

    // Vira nacional: `uf` e `cidade` ausentes limpam o lugar.
    await feriado('alterado', { dp_feriado_id: 'alt-goiania', data: '2026-06-12', nome: 'Ponte', origem: 'nacional' });
    assertEquals(await utilEm('2026-06-12', `'SP', 'Campinas'`), false);
    assertEquals(await um(`(select uf is null and cidade is null from public.tarefa_feriados where dp_feriado_id = 'alt-goiania')`), true);

    // Sem id não há linha a alterar; sem data, como nos outros dois.
    await db.query('savepoint sem_id');
    await assertRejects(() => feriado('alterado', { data: '2026-06-12' }), Error, 'calendario_feriado_alterado_sem_id');
    await db.query('rollback to savepoint sem_id');
    await assertRejects(() => feriado('alterado', { dp_feriado_id: 'alt-goiania' }), Error, 'calendario_feriado_sem_data');
    await db.query('rollback to savepoint sem_id');
  } finally {
    await db.query('rollback');
  }
});

Deno.test('alterado: id desconhecido insere; removido + alterado segue removido e só o criado reativa', async () => {
  await db.query('begin');
  try {
    await esvaziarEspelho();
    // Evento fora de ordem: o `alterado` chega antes do `criado`.
    const campinas = { dp_feriado_id: 'alt-campinas', data: '2026-06-11', nome: 'Fundação', origem: 'municipal', uf: 'SP', cidade: 'Campinas' };
    await feriado('alterado', campinas);
    assertEquals(await linhasAlt(), [{ dp_feriado_id: 'alt-campinas', data: '2026-06-11', cidade: 'Campinas', ativo: true }]);
    assertEquals(await utilEm('2026-06-11', `'SP', 'Campinas'`), false);
    await feriado('criado', campinas);                 // o `criado` atrasado cai na mesma linha
    assertEquals((await linhasAlt()).length, 1);

    // Removido e depois alterado: os dados mudam, a linha continua fora da conta.
    await feriado('removido', { dp_feriado_id: 'alt-campinas', data: '2026-06-11' });
    await feriado('alterado', { ...campinas, data: '2026-06-12' });
    assertEquals(await linhasAlt(), [{ dp_feriado_id: 'alt-campinas', data: '2026-06-12', cidade: 'Campinas', ativo: false }]);
    assertEquals(await utilEm('2026-06-11', `'SP', 'Campinas'`), true);
    assertEquals(await utilEm('2026-06-12', `'SP', 'Campinas'`), true);

    // Só o `criado` reativa — já com a data que o `alterado` deixou.
    await feriado('criado', { ...campinas, data: '2026-06-12' });
    assertEquals(await linhasAlt(), [{ dp_feriado_id: 'alt-campinas', data: '2026-06-12', cidade: 'Campinas', ativo: true }]);
    assertEquals(await utilEm('2026-06-12', `'SP', 'Campinas'`), false);
  } finally {
    await db.query('rollback');
  }
});

Deno.test('alterado sobre linha antiga sem id: a linha com id prevalece e a antiga fica removida, nunca apagada', async () => {
  await db.query('begin');
  try {
    await esvaziarEspelho();
    // 18/06/2026 é quinta. Linhas de antes da 0.19.6 (sem id) em Goiânia, dias 12 e 18.
    await db.query(`insert into public.tarefa_feriados (data, nome, origem, uf, cidade) values
      ('2026-06-12', 'legado-alt', 'municipal', 'GO', 'Goiânia'),
      ('2026-06-18', 'legado-alt', 'municipal', 'GO', 'Goiânia')`);
    const goiania = { dp_feriado_id: 'alt-goiania', data: '2026-06-11', nome: 'Padroeira', origem: 'municipal', uf: 'GO', cidade: 'Goiânia' };
    await feriado('criado', goiania);

    // O feriado com id muda para o dia 12, onde já há linha antiga do mesmo lugar.
    await feriado('alterado', { ...goiania, data: '2026-06-12' });
    await feriado('alterado', { ...goiania, data: '2026-06-12' });
    assertEquals(await linhasAlt(), [
      { dp_feriado_id: 'alt-goiania', data: '2026-06-12', cidade: 'Goiânia', ativo: true },
      { dp_feriado_id: null, data: '2026-06-12', cidade: 'Goiânia', ativo: false },
      { dp_feriado_id: null, data: '2026-06-18', cidade: 'Goiânia', ativo: true },
    ]);
    assertEquals(await utilEm('2026-06-11', `'GO', 'Goiânia'`), true);
    assertEquals(await utilEm('2026-06-12', `'GO', 'Goiânia'`), false);
    // Removido o feriado com id, o dia 12 volta a ser útil: a antiga não conta mais.
    await feriado('removido', { dp_feriado_id: 'alt-goiania', data: '2026-06-12' });
    assertEquals(await utilEm('2026-06-12', `'GO', 'Goiânia'`), true);

    // Id desconhecido no dia e lugar de uma linha antiga: ela ganha o id, sem segunda linha.
    await feriado('alterado', { dp_feriado_id: 'alt-corpus', data: '2026-06-18', nome: 'Corpus Christi', origem: 'municipal', uf: 'GO', cidade: 'Goiânia' });
    assertEquals(await linhasAlt(), [
      { dp_feriado_id: 'alt-corpus', data: '2026-06-18', cidade: 'Goiânia', ativo: true },
      { dp_feriado_id: 'alt-goiania', data: '2026-06-12', cidade: 'Goiânia', ativo: false },
      { dp_feriado_id: null, data: '2026-06-12', cidade: 'Goiânia', ativo: false },
    ]);
    assertEquals(await utilEm('2026-06-18', `'GO', 'Goiânia'`), false);

    // Feriado removido que muda para cima de uma linha antiga ativa não a derruba.
    await db.query(`insert into public.tarefa_feriados (data, nome, origem, uf, cidade) values
      ('2026-06-11', 'legado-alt', 'municipal', 'GO', 'Goiânia')`);
    await feriado('alterado', { ...goiania, data: '2026-06-11' });
    assertEquals(await utilEm('2026-06-11', `'GO', 'Goiânia'`), false);
    assertEquals((await linhasAlt()).length, 4);
  } finally {
    await db.query('rollback');
  }
});

Deno.test('reaplicar o modelo 2× depois de alterado não perde nem duplica linha do espelho', async () => {
  const modelo = await Deno.readTextFile(new URL('../../sql/promo_tarefas_modelo.sql', import.meta.url));
  await db.query('begin');
  try {
    await db.query(`insert into public.tarefa_feriados (data, nome, origem, uf, cidade) values
      ('2026-06-12', 'legado-alt', 'municipal', 'GO', 'Goiânia')`);
    const goiania = { dp_feriado_id: 'alt-goiania', data: '2026-06-11', nome: 'Padroeira', origem: 'municipal', uf: 'GO', cidade: 'Goiânia' };
    await feriado('criado', goiania);
    await feriado('alterado', { ...goiania, data: '2026-06-12' });           // derruba a antiga do dia 12
    await feriado('alterado', { dp_feriado_id: 'alt-campinas', data: '2026-06-11', origem: 'municipal', uf: 'SP', cidade: 'Campinas' });
    await feriado('removido', { dp_feriado_id: 'alt-campinas', data: '2026-06-11' });
    const tudo = async () => (await db.query(
      `select id, dp_feriado_id, data::text, nome, origem, uf, cidade, removido_em from public.tarefa_feriados order by id`)).rows;
    const antes = await tudo();
    assertEquals((await linhasAlt()).length, 3);

    await db.query(modelo);
    await db.query(modelo);
    assertEquals(await tudo(), antes);
    // A função reaplicada segue tratando o `alterado`.
    await feriado('alterado', { ...goiania, data: '2026-06-18' });
    assertEquals(await um(`(select data::text from public.tarefa_feriados where dp_feriado_id = 'alt-goiania')`), '2026-06-18');
    assertEquals((await tudo()).length, antes.length);
  } finally {
    await db.query('rollback');
  }
});

addEventListener('unload', () => { db.end(); });
