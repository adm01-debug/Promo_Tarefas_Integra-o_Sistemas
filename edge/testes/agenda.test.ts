/**
 * Agenda do pg_cron (E093): erro de agendamento não passa mais calado e a saúde
 * da agenda é consultável. Roda nos dois bancos de scripts/testar-banco.sh:
 *   - motor docker: o destino tem pg_cron (jobs agendados de verdade) e a origem não;
 *   - motor local: nenhum dos dois tem pg_cron (só o caminho "nada agendado").
 */
import pg from 'npm:pg@8.13.1';
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';

const URLS = [Deno.env.get('PROMO_EVENTOS_TESTE_DB_ORIGEM'), Deno.env.get('PROMO_TAREFAS_TESTE_DB')];
for (const u of URLS) {
  if (!u || !/127\.0\.0\.1|localhost/.test(u)) {
    throw new Error('PROMO_EVENTOS_TESTE_DB_ORIGEM e PROMO_TAREFAS_TESTE_DB precisam apontar para o Postgres descartável local (scripts/testar-banco.sh)');
  }
}
const JOBS = ['promo-tarefas-escalar-atrasos', 'promo-tarefas-robos', 'promo-tarefas-varrer-atrasos'];
const MODELO = await Deno.readTextFile(new URL('../../sql/promo_tarefas_modelo.sql', import.meta.url));
/** Os blocos `do $$ … end $$;` do modelo que agendam no pg_cron. */
const BLOCOS = (MODELO.match(/^do \$\$[\s\S]*?^end \$\$;/gm) ?? []).filter((b) => b.includes('cron.schedule'));

type Linha = { nome: string; agendado: boolean; ativo: boolean; ultima_execucao: Date | null; ultimo_status: string | null };
const bancos = await Promise.all(URLS.map(async (u) => {
  const db = new pg.Client({ connectionString: u });
  await db.connect();
  const temCron = (await db.query(`select 1 from pg_extension where extname = 'pg_cron'`)).rowCount === 1;
  return { db, temCron, nome: new URL(u!).pathname.slice(1) + ':' + new URL(u!).port };
}));

Deno.test('agenda: os blocos de agendamento do modelo não engolem erro', () => {
  assertEquals(BLOCOS.length, 3);
  for (const b of BLOCOS) assert(!/\bexception\b/i.test(b), `bloco com exception:\n${b}`);
  assertEquals(JOBS.filter((j) => !BLOCOS.some((b) => b.includes(`'${j}'`))), []);
});

for (const { db, temCron, nome } of bancos) {
  const rotulo = `${nome} ${temCron ? 'com' : 'sem'} pg_cron`;

  Deno.test(`agenda (${rotulo}): saúde devolve os jobs do kit com agendado = ${temCron}`, async () => {
    const linhas = (await db.query('select * from public.promo_tarefas_agenda_saude() order by nome')).rows as Linha[];
    assertEquals(linhas.map((l) => l.nome), JOBS);
    for (const l of linhas) {
      assertEquals(l.agendado, temCron, l.nome);
      assertEquals(l.ativo, temCron, l.nome);
      if (!temCron) assertEquals([l.ultima_execucao, l.ultimo_status], [null, null]);
    }
    if (temCron) {
      // O modelo foi aplicado 2×: cron.schedule com nome substitui, não duplica.
      const jobs = (await db.query(
        `select jobname::text, count(*)::int as n from cron.job where jobname = any($1) group by 1 order by 1`, [JOBS])).rows;
      assertEquals(jobs, JOBS.map((j) => ({ jobname: j, n: 1 })));
    }
  });

  Deno.test(`agenda (${rotulo}): job desligado aparece como agendado e inativo`, { ignore: !temCron }, async () => {
    await db.query('begin');
    try {
      await db.query(`select cron.alter_job(jobid, active := false) from cron.job where jobname = 'promo-tarefas-robos'`);
      const [l] = (await db.query(`select * from public.promo_tarefas_agenda_saude() where nome = 'promo-tarefas-robos'`)).rows as Linha[];
      assertEquals([l.agendado, l.ativo], [true, false]);
    } finally {
      await db.query('rollback');
    }
  });

  Deno.test(`agenda (${rotulo}): só service_role consulta a saúde`, async () => {
    const [p] = (await db.query(
      `select has_function_privilege('anon', f, 'execute') as anon,
              has_function_privilege('authenticated', f, 'execute') as authenticated,
              has_function_privilege('service_role', f, 'execute') as service_role
         from (select 'public.promo_tarefas_agenda_saude()'::regprocedure as f) x`)).rows;
    assertEquals(p, { anon: false, authenticated: false, service_role: true });
    await db.query('begin');
    try {
      await db.query('set local role service_role');
      const linhas = (await db.query('select * from public.promo_tarefas_agenda_saude()')).rows as Linha[];
      assertEquals(linhas.filter((l) => l.agendado === temCron).length, JOBS.length);
    } finally {
      await db.query('rollback');
    }
  });

  // Quem não pode agendar (aqui: anon, sem acesso ao schema cron) recebe o erro
  // inteiro, e o psql com ON_ERROR_STOP derruba a migration.
  Deno.test(`agenda (${rotulo}): erro ao agendar sobe em vez de virar aviso`, { ignore: !temCron }, async () => {
    for (const bloco of BLOCOS) {
      await db.query('begin');
      try {
        await db.query('set local role anon');
        await assertRejects(() => db.query(bloco), Error, 'cron');
      } finally {
        await db.query('rollback');
      }
    }
  });
}

Deno.test({ name: 'agenda: fecha as conexões', fn: async () => { for (const { db } of bancos) await db.end(); }, sanitizeResources: false, sanitizeOps: false });
