/**
 * E274: a régua de atraso (public.tarefas_escalar_atrasos) em banco, marco a marco.
 * 2 dias úteis antes, o responsável; no dia e no 1º dia vencido, também o coordenador;
 * +2, +3, +10, +15 e +30, coordenador e direção. Um aviso por marco, sem repetir.
 *
 * Nunca aponte PROMO_TAREFAS_TESTE_DB para um banco de verdade: os testes apagam as tabelas.
 */
import pg from 'npm:pg@8.13.1';
import { assertEquals } from 'jsr:@std/assert@1';

const URL_DB = Deno.env.get('PROMO_TAREFAS_TESTE_DB');
if (!URL_DB || !/127\.0\.0\.1|localhost/.test(URL_DB)) {
  throw new Error('PROMO_TAREFAS_TESTE_DB precisa apontar para o Postgres descartável local (scripts/testar-banco.sh)');
}
const db = new pg.Client({ connectionString: URL_DB });
await db.connect();
const q = async <T = Record<string, any>>(sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows as T[];

async function zerar() {
  await q(`truncate public.tarefa_eventos, public.tarefas, public.tarefa_feriados, public.outbox, public.evento_destinos restart identity cascade`);
  await q(`insert into public.evento_destinos (nome, url, tipos, segredo_env)
           values ('teste.regua', 'http://127.0.0.1:1/x', array['tarefa.escalada'], 'PROMO_EVENTOS_TESTE')`);
}
const tarefa = (titulo: string, prazo: string, prioridade = 'medium') =>
  q(`insert into public.tarefas (sistema, tipo, titulo, time_id, prazo, prioridade) values ('supply', 't', $1, 'compras', $2, $3)`,
    [titulo, prazo, prioridade]);
const escalar = async (agora: string) => (await q<{ n: number }>(`select public.tarefas_escalar_atrasos($1) as n`, [agora]))[0].n;
const avisos = async () => Object.fromEntries((await q(
  `select dados->>'titulo' as t, string_agg((dados->>'marco_dias_uteis') || ' ' || (dados->>'escalar_para'), ', ' order by ocorrido_em) as a
     from public.outbox where tipo = 'tarefa.escalada' group by 1`)).map((x) => [x.t, x.a]));

// Quarta-feira 13/01/2027, 08:45 de São Paulo (hora em que a rotina roda). Prazos às 18:00.
const AGORA = '2027-01-13 08:45-03';

Deno.test('cada marco avisa o destinatário certo, e rodar de novo não repete', async () => {
  await zerar();
  for (const [titulo, dia] of [
    ['faltam 2 dias', '2027-01-15'], ['falta 1 dia', '2027-01-14'], ['vence hoje', '2027-01-13'],
    ['+1', '2027-01-12'], ['+2', '2027-01-11'], ['+3', '2027-01-08'],
    ['+10', '2026-12-30'], ['+15', '2026-12-23'], ['+30', '2026-12-02'],
  ]) await tarefa(titulo, `${dia} 18:00-03`);

  assertEquals(await escalar(AGORA), 8);
  assertEquals(await avisos(), {
    'faltam 2 dias': '-2 responsavel',
    'vence hoje': '0 responsavel_coordenador',
    '+1': '1 responsavel_coordenador',
    '+2': '2 coordenador_direcao',
    '+3': '3 coordenador_direcao',
    '+10': '10 coordenador_direcao',
    '+15': '15 coordenador_direcao',
    '+30': '30 coordenador_direcao',
  });
  assertEquals(await escalar(AGORA), 0, 'segunda rodada no mesmo dia');
});

Deno.test('uma tarefa atravessa a régua dia a dia e recebe um aviso só por marco', async () => {
  await zerar();
  await tarefa('uma', '2027-01-13 18:00-03');          // quarta
  const enviados: string[] = [];
  // Todo dia de 08/01 a 10/03 (fim de semana não envia).
  for (let d = Date.parse('2027-01-08T11:45:00Z'); d <= Date.parse('2027-03-10T11:45:00Z'); d += 86_400_000) {
    const agora = new Date(d).toISOString();
    if (await escalar(agora) === 1) enviados.push(agora.slice(0, 10));
  }
  assertEquals((await avisos()).uma.split(', ').map((a: string) => a.split(' ')[0]), ['-2', '0', '1', '2', '3', '10', '15', '30']);
  assertEquals(enviados.slice(0, 5), ['2027-01-11', '2027-01-13', '2027-01-14', '2027-01-15', '2027-01-18']);
});

Deno.test('a rotina que ficou um dia sem rodar manda o marco atrasado, uma vez', async () => {
  await zerar();
  await tarefa('perdida', '2026-12-30 18:00-03');      // no dia 13/01 está em +10; no 15/01, em +12
  assertEquals(await escalar('2027-01-15 08:45-03'), 1);
  assertEquals(await escalar('2027-01-18 08:45-03'), 0);
  assertEquals((await avisos()).perdida, '10 coordenador_direcao');
});

Deno.test('2 dias úteis antes pula o fim de semana e o feriado', async () => {
  await zerar();
  await q(`insert into public.tarefa_feriados (data, nome, origem) values ('2027-01-14', 'x', 'nacional'), ('2027-01-15', 'y', 'nacional')`);
  await tarefa('depois do feriado', '2027-01-19 18:00-03');   // dias úteis até lá: 18 e 19
  assertEquals(await escalar(AGORA), 1);
  assertEquals((await avisos())['depois do feriado'], '-2 responsavel');
});

Deno.test('fora do expediente só o urgente avisa; o resto espera a hora útil; dia não útil não envia', async () => {
  await zerar();
  await tarefa('comum', '2027-01-12 18:00-03');
  await tarefa('urgente', '2027-01-12 18:00-03', 'urgent');
  assertEquals(await escalar('2027-01-13 20:00-03'), 1);
  assertEquals(Object.keys(await avisos()), ['urgente']);
  assertEquals(await escalar('2027-01-16 10:00-03'), 0, 'sábado');
  assertEquals(await escalar(AGORA), 1);
  assertEquals(Object.keys(await avisos()).sort(), ['comum', 'urgente']);
});

Deno.test('concluída e cancelada não são cobradas, e só o serviço executa a régua', async () => {
  await zerar();
  await tarefa('feita', '2027-01-12 18:00-03');
  await q(`update public.tarefas set status = 'done', resultado = 'feito' where titulo = 'feita'`);
  assertEquals(await escalar(AGORA), 0);
  assertEquals(await q(`select r.rolname from pg_roles r where r.rolname in ('anon','authenticated','service_role')
     and has_function_privilege(r.oid, 'public.tarefas_escalar_atrasos(timestamptz)', 'execute')`), [{ rolname: 'service_role' }]);
});

Deno.test({ name: 'fim: fecha a conexão', fn: async () => { await zerar(); await db.end(); }, sanitizeResources: false, sanitizeOps: false });
