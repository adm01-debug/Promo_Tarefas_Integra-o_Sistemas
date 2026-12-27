/**
 * E071 — prazo em horas úteis (RB-005 · DD-89 · RN-16), contra o Postgres
 * DESCARTÁVEL que `scripts/testar-banco.sh` sobe.
 *
 * A régua é a da Parte 5.11: fuso America/Sao_Paulo, expediente 08:00–18:00 de
 * segunda a sexta, feriado do espelho `tarefa_feriados` pula para o próximo dia
 * útil, e com o espelho vazio só o feriado passa despercebido (0.23.4).
 */
import pg from 'npm:pg@8.13.1';
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';

const URL_DB = Deno.env.get('PROMO_TAREFAS_TESTE_DB');
if (!URL_DB || !/127\.0\.0\.1|localhost/.test(URL_DB)) {
  throw new Error('PROMO_TAREFAS_TESTE_DB precisa apontar para o Postgres descartável local (scripts/testar-banco.sh)');
}

const db = new pg.Client({ connectionString: URL_DB });
await db.connect();

async function q<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query(sql, params)).rows as T[];
}

/** Espelho vazio é o estado de quem ainda não recebeu o calendário do DP V3. */
async function semCalendario() {
  await q('truncate public.tarefa_feriados');
}

/** Natal de 2026 cai numa sexta: é o feriado que a etapa usa de exemplo. */
async function comNatal() {
  await semCalendario();
  await q(`insert into public.tarefa_feriados (data, nome, origem) values ('2026-12-25', 'Natal', 'nacional')`);
}

/** Resultado em hora local de São Paulo, que é como a régua é escrita. */
async function prazo(inicio: string, horas: number | null): Promise<string | null> {
  const r = await q<{ p: string | null }>(
    `select to_char(public.tarefas_prazo_horas_uteis($1::timestamptz, $2::numeric) at time zone 'America/Sao_Paulo',
                    'YYYY-MM-DD HH24:MI') as p`,
    [inicio, horas],
  );
  return r[0].p;
}

// --- a régua -----------------------------------------------------------------

Deno.test('dia útil é segunda a sexta fora do espelho de feriados', async () => {
  await comNatal();
  const r = (await q<Record<string, boolean>>(`select
      public.tarefas_eh_dia_util('2026-12-24') as quinta,
      public.tarefas_eh_dia_util('2026-12-25') as natal,
      public.tarefas_eh_dia_util('2026-12-26') as sabado,
      public.tarefas_eh_dia_util('2026-12-27') as domingo,
      public.tarefas_eh_dia_util('2026-12-28') as segunda`))[0];
  assertEquals(r, { quinta: true, natal: false, sabado: false, domingo: false, segunda: true });

  // Tirado o feriado, o mesmo dia volta a ser útil (é sexta).
  await semCalendario();
  await q(`insert into public.tarefa_feriados (data) values ('2026-01-01')`);  // espelho não vazio
  assertEquals((await q<{ u: boolean }>(`select public.tarefas_eh_dia_util('2026-12-25') as u`))[0].u, true);
});

Deno.test('aceite (a): 24/12 17:00 + 8 h úteis com Natal no meio cai na segunda 28/12, no expediente', async () => {
  await comNatal();
  // 1 h na quinta (17→18), 25/12 feriado, fim de semana, 7 h na segunda a partir das 08:00.
  assertEquals(await prazo('2026-12-24 17:00-03', 8), '2026-12-28 15:00');
});

Deno.test('aceite: sexta 17:00 + 8 h úteis com a segunda feriada cai na terça útil', async () => {
  await semCalendario();
  await q(`insert into public.tarefa_feriados (data, nome) values ('2026-12-21', 'ponte')`);
  // 1 h na sexta, segunda feriada, 7 h na terça a partir das 08:00.
  assertEquals(await prazo('2026-12-18 17:00-03', 8), '2026-12-22 15:00');
  // Sem a ponte, a mesma conta cai na segunda.
  await comNatal();
  assertEquals(await prazo('2026-12-18 17:00-03', 8), '2026-12-21 15:00');
});

Deno.test('sem calendário de feriados, conta o expediente do mesmo jeito: só o feriado passa despercebido (0.23.4)', async () => {
  await semCalendario();
  assertEquals(await prazo('2026-12-24 17:00-03', 8), '2026-12-25 15:00');   // o Natal ainda não chegou do DP
  assertEquals(await prazo('2026-12-19 10:00-03', 2), '2026-12-21 10:00');   // sábado não corre
});

Deno.test('começar fora do expediente conta da próxima abertura', async () => {
  await comNatal();
  assertEquals(await prazo('2026-12-21 06:00-03', 1), '2026-12-21 09:00');   // antes de abrir
  assertEquals(await prazo('2026-12-21 19:00-03', 1), '2026-12-22 09:00');   // depois de fechar
  assertEquals(await prazo('2026-12-19 10:00-03', 2), '2026-12-21 10:00');   // sábado → segunda
  assertEquals(await prazo('2026-12-21 08:00-03', 10), '2026-12-21 18:00');  // o dia inteiro fecha às 18:00
});

Deno.test('SLA que atravessa vários dias e frações de hora', async () => {
  await comNatal();
  assertEquals(await prazo('2026-12-18 17:00-03', 30), '2026-12-23 17:00');  // 1 + 10 + 10 + 9
  assertEquals(await prazo('2026-12-21 17:30-03', 0.5), '2026-12-21 18:00'); // meia hora fecha o dia
  assertEquals(await prazo('2026-12-21 17:45-03', 0.5), '2026-12-22 08:15'); // o que sobra vira dia seguinte
});

Deno.test('entradas de borda não explodem nem devolvem surpresa', async () => {
  await comNatal();
  assertEquals(await prazo('2026-12-21 10:00-03', null), null);
  assertEquals(await prazo('2026-12-21 10:00-03', 0), '2026-12-21 10:00');   // sem SLA = o próprio início
  assertEquals((await q<{ p: string | null }>(
    `select public.tarefas_prazo_horas_uteis(null, 8)::text as p`))[0].p, null);
  await assertRejects(() => q(`select public.tarefas_prazo_horas_uteis('2026-12-21 10:00-03', 1e9)`));
});

// --- o prazo chegando na tarefa (aceite b) -----------------------------------

const EVENTO_1 = '30000000-0000-4000-8000-000000000001';

async function regraComSla(sla: number | null, prazoCampo: string | null = null) {
  await q(`truncate public.tarefa_eventos, public.tarefa_checklist, public.tarefas,
                    public.regras_tarefa, public.tarefa_inbox restart identity cascade`);
  const r = await q<{ id: string }>(
    `insert into public.regras_tarefa (sistema, nome, evento, condicao, tipo, titulo_modelo, time_id,
       responsavel, checklist_modelo, chave_negocio, conclusao, sla_horas_uteis, prazo_campo)
     values ('finance', 'R-01 pagar fornecedor', 'pagamento.solicitado', '[]'::jsonb, 'pagar_fornecedor',
       'Pagar OC {compra_numero}', 'financeiro', '{"tipo":"fila"}'::jsonb, '[]'::jsonb,
       '{compra_id}:{parcela}', 'manual', $1::numeric, $2) returning id`,
    [sla, prazoCampo],
  );
  return r[0].id;
}

const dados = { compra_id: '20000000-0000-4000-8000-000000000001', compra_numero: 'OC-123', parcela: 1 };

async function processar(evento_id: string, tipo: string, d: Record<string, unknown>) {
  return (await q<{ r: { repetido: boolean; criadas: string[] } }>(
    'select public.tarefas_processar_evento($1, $2, $3, $4::jsonb) as r',
    [evento_id, tipo, 'finance', JSON.stringify(d)],
  ))[0].r;
}

Deno.test('aceite (b): regra com sla_horas_uteis faz a tarefa nascer COM prazo', async () => {
  await comNatal();
  await regraComSla(8);
  const r = await processar(EVENTO_1, 'pagamento.solicitado', dados);
  assertEquals(r.criadas.length, 1);
  // `now()` dentro da função é o instante da transação, o mesmo de
  // `tarefa_inbox.recebido_em`: dá para conferir o valor exato, sem tolerância.
  const t = (await q<{ prazo: string | null; sla: string; confere: boolean }>(
    `select t.prazo, t.sla_horas_uteis::text as sla,
            t.prazo = public.tarefas_prazo_horas_uteis(i.recebido_em, 8) as confere
       from public.tarefas t, public.tarefa_inbox i
      where t.id = $1 and i.evento_id = $2`, [r.criadas[0], EVENTO_1]))[0];
  assert(t.prazo !== null, 'a tarefa nasceu sem prazo');
  assertEquals(t.sla, '8');
  // Mesma régua, mesmo instante de criação: o prazo é o que a função devolve.
  assertEquals(t.confere, true);
});

Deno.test('sem sla_horas_uteis e sem prazo_campo a tarefa segue nascendo sem prazo', async () => {
  await comNatal();
  await regraComSla(null);
  const r = await processar(EVENTO_1, 'pagamento.solicitado', dados);
  assertEquals((await q<{ prazo: string | null }>(
    'select prazo from public.tarefas where id = $1', [r.criadas[0]]))[0].prazo, null);
});

Deno.test('data pronta no evento (prazo_campo) vence o SLA da regra', async () => {
  await comNatal();
  await regraComSla(8, 'prazo_combinado');
  const r = await processar(EVENTO_1, 'pagamento.solicitado', { ...dados, prazo_combinado: '2027-01-15T12:00:00-03:00' });
  assertEquals((await q<{ p: string }>(
    `select to_char(prazo at time zone 'America/Sao_Paulo', 'YYYY-MM-DD HH24:MI') as p
       from public.tarefas where id = $1`, [r.criadas[0]]))[0].p, '2027-01-15 12:00');
});

// --- espelho do calendário pelo evento assinado ------------------------------

Deno.test('calendario.feriado.criado espelha o dia e calendario.feriado.removido tira', async () => {
  await semCalendario();
  await q('truncate public.tarefa_inbox cascade');
  await processar('30000000-0000-4000-8000-00000000000a', 'calendario.feriado.criado',
    { data: '2027-04-21', nome: 'Tiradentes', origem: 'nacional' });
  assertEquals((await q<{ nome: string; origem: string }>(
    `select nome, origem from public.tarefa_feriados where data = '2027-04-21'`))[0],
    { nome: 'Tiradentes', origem: 'nacional' });
  assertEquals((await q<{ u: boolean }>(`select public.tarefas_eh_dia_util('2027-04-21') as u`))[0].u, false);

  // Correção do nome pelo mesmo dia: atualiza, não duplica (sem id do DP, a chave é data + lugar).
  await processar('30000000-0000-4000-8000-00000000000b', 'calendario.feriado.criado',
    { data: '2027-04-21', nome: 'Tiradentes (corrigido)' });
  const linhas = await q<{ nome: string }>(`select nome from public.tarefa_feriados where data = '2027-04-21'`);
  assertEquals(linhas.length, 1);
  assertEquals(linhas[0].nome, 'Tiradentes (corrigido)');

  // Evento repetido (mesmo evento_id) não reaplica nada.
  const rep = await processar('30000000-0000-4000-8000-00000000000b', 'calendario.feriado.criado',
    { data: '2027-04-21', nome: 'nome que não deve entrar' });
  assertEquals(rep.repetido, true);
  assertEquals((await q<{ nome: string }>(
    `select nome from public.tarefa_feriados where data = '2027-04-21'`))[0].nome, 'Tiradentes (corrigido)');

  await processar('30000000-0000-4000-8000-00000000000c', 'calendario.feriado.removido', { data: '2027-04-21' });
  // Remoção não apaga: a linha fica com `removido_em` e o dia volta a ser útil.
  assertEquals((await q<{ ativo: boolean }>(
    `select removido_em is null as ativo from public.tarefa_feriados where data = '2027-04-21'`)), [{ ativo: false }]);
  assertEquals((await q<{ u: boolean }>(`select public.tarefas_eh_dia_util('2027-04-21') as u`))[0].u, true);
});

Deno.test('evento de calendário sem data é recusado', async () => {
  await assertRejects(
    () => processar('30000000-0000-4000-8000-00000000000d', 'calendario.feriado.criado', { nome: 'sem data' }),
    Error,
    'calendario_feriado_sem_data',
  );
});

// --- quem pode ver e chamar --------------------------------------------------

Deno.test('feriado é leitura para authenticated e nada para anon', async () => {
  await comNatal();
  for (const [papel, podeLer] of [['authenticated', true], ['anon', false]] as const) {
    await db.query('begin');
    try {
      await db.query(`set local role ${papel}`);
      if (podeLer) {
        assertEquals((await q(`select 1 from public.tarefa_feriados`)).length, 1);
        assertEquals(await prazo('2026-12-24 17:00-03', 8), '2026-12-28 15:00');
      } else {
        await assertRejects(() => q(`select 1 from public.tarefa_feriados`));
        await assertRejects(() => q(`select public.tarefas_prazo_horas_uteis(now(), 8)`));
      }
    } finally {
      await db.query('rollback');
    }
  }
  // Escrever no espelho é só do service_role: o espelho vem do evento assinado.
  await db.query('begin');
  try {
    await db.query('set local role authenticated');
    await assertRejects(() => q(`insert into public.tarefa_feriados (data) values ('2027-01-01')`));
  } finally {
    await db.query('rollback');
  }
});

// Deixa o banco como estava para os outros arquivos da suíte.
Deno.test('limpeza: espelho de feriados vazio no fim', async () => {
  await semCalendario();
  assertEquals((await q('select 1 from public.tarefa_feriados')).length, 0);
});

addEventListener('unload', () => { db.end(); });
