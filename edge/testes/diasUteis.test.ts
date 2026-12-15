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
import { assertEquals, assertRejects } from 'jsr:@std/assert@1';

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

addEventListener('unload', () => { db.end(); });
