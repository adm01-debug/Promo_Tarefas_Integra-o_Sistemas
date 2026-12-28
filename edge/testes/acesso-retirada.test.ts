/**
 * 0.23.4: a retirada de acesso só se desfaz por liberação explícita e mais nova. No mesmo dia vale o
 * aviso mais novo; na dúvida, a pessoa fica sem o acesso e quem administra recebe a tarefa.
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
type Linha = Record<string, any>;
const q = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows as Linha[];

const ANA = '00000000-0000-4000-8000-0000000000a1';
const ADM = '00000000-0000-4000-8000-0000000000b2';
const acesso = async (tipo: 'provisionar' | 'revogar', em: string | null, extra: Linha = {}) => (await q(
  `select public.tarefas_processar_acesso(gen_random_uuid(), $1, 'dp', $2::jsonb, 'dp') as r`,
  ['acesso.' + tipo, JSON.stringify({ dp_colaborador_id: ANA, sistema: 'finance', perfil: 'fiscal',
    vigencia: { inicio: '2026-12-01T00:00:00Z' }, ...(em ? { _ocorrido_em: em } : {}), ...extra })]))[0].r.aplicado;
const ficha = (tipo: string, em: string, extra: Linha = {}) => q(
  `select public.tarefas_processar_evento(gen_random_uuid(), $1, 'dp', $2::jsonb)`,
  [tipo, JSON.stringify({ colaborador_id: ANA, nome: 'Ana', status: 'ativo', ativo: true, atualizado_em: em, ...extra })]);
const papeis = async () => (await q(`select papel from public.acesso_papeis where colaborador_id = $1 and ativo order by 1`, [ANA])).map((p) => p.papel);
const entra = async () => (await q(`select ativo from public.acesso_usuario where dp_colaborador_id = $1`, [ANA]))[0].ativo;
const avisos = async () => (await q(`select titulo, responsavel_id, ref_id, prazo is not null as prazo from public.tarefas where tipo = 'acesso_em_duvida' order by created_at`));

async function zerar() {
  await q(`truncate public.tarefa_eventos, public.tarefas, public.regras_tarefa, public.tarefa_inbox, public.tarefa_inbox_erros,
                    public.evento_inbox, public.evento_inbox_erros, public.acesso_usuario, public.acesso_papeis, public.acesso_auditoria
           restart identity cascade`);
  await q(`insert into public.acesso_usuario (colaborador_id, dp_colaborador_id, email) values ($1, $1, 'adm@exemplo.invalid')`, [ADM]);
  await q(`insert into public.acesso_papeis (colaborador_id, sistema, papel) values ($1, 'tarefa', 'admin')`, [ADM]);
  await ficha('colaborador.criado', '2026-12-01T09:00:00-03:00');
}
const DIA = '2026-12-10';                            // já passou: o dia inteiro está decidido
const as = (hora: string, dia = DIA) => `${dia}T${hora}:00-03:00`;

Deno.test('caso A: quem segue empregado e perdeu o papel não o recebe de volta por atualização de cadastro', async () => {
  for (const perfil of ['fiscal', null]) {
    await zerar();
    await acesso('provisionar', as('10:00'));
    await acesso('revogar', as('14:00'), { perfil });
    assertEquals(await papeis(), []);
    await ficha('colaborador.atualizado', as('15:00'));
    await ficha('colaborador.cargo.alterado', as('09:00', '2026-12-11'), { cargo_id: 'c2' });
    await ficha('colaborador.atualizado', as('09:00', '2026-12-12'), { status: 'ativo', ativo: true });
    assertEquals([await papeis(), await entra()], [[], true], 'segue empregada, sem o papel');
    await acesso('provisionar', as('08:00', '2026-12-13'));
    assertEquals(await papeis(), ['fiscal'], 'só a liberação explícita e mais nova devolve');
  }
});

Deno.test('caso B: retirada sem hora vence a liberação do mesmo dia, e avisa', async () => {
  for (const semHora of [DIA, `${DIA}T00:00:00Z`, `${DIA}T00:00:00-03:00`]) {
    await zerar();
    await acesso('provisionar', as('10:00'));
    assertEquals((await acesso('revogar', semHora)).revogados, 1, semHora);
    assertEquals(await papeis(), [], semHora);
    assertEquals(await avisos(), [{ titulo: 'Conferir acesso: fiscal em finance', responsavel_id: ADM, ref_id: ANA, prazo: true }], semHora);
    assertEquals([(await acesso('provisionar', as('09:00'))).motivo, (await acesso('provisionar', as('16:00'))).motivo, await papeis()],
      ['acesso_em_duvida', 'acesso_em_duvida', []], 'no mesmo dia, sem saber a ordem');
    await acesso('provisionar', as('08:00', '2026-12-11'));
    assertEquals(await papeis(), ['fiscal'], 'no dia seguinte é mais nova, sem dúvida');
  }
});

Deno.test('caso B pela outra porta: o eventos-inbox entrega a data já como instante', async () => {
  await zerar();
  await acesso('provisionar', as('10:00'));
  await q(`select public.eventos_receber_identificado('dp', gen_random_uuid(), 'acesso.revogar', 'dp', $1, '{}', $2::jsonb)`,
    [DIA, JSON.stringify({ dp_colaborador_id: ANA, sistema: 'finance', vigencia: { inicio: DIA } })]);
  await q(`select public.evento_inbox_processar(evento_id) from public.evento_inbox where processado_em is null`);
  assertEquals([await papeis(), (await avisos()).length], [[], 1]);
});

Deno.test('retirada sem hora não alcança o dia seguinte; a de hoje vale até agora', async () => {
  await zerar();
  await acesso('provisionar', as('08:00', '2026-12-11'));
  await acesso('revogar', DIA);
  assertEquals([await papeis(), await avisos()], [['fiscal'], []]);

  await zerar();
  const [{ hoje, depois }] = await q(`select (now() at time zone 'America/Sao_Paulo')::date::text as hoje, (now() + interval '1 minute')::text as depois`);
  await acesso('revogar', hoje);
  assertEquals((await acesso('provisionar', depois)).aplicado, true, 'liberada depois da retirada de hoje');
  assertEquals([await papeis(), await avisos()], [['fiscal'], []]);
});

Deno.test('com hora, vale o mais novo; empate, liberação sem hora ou sem data não devolvem', async () => {
  await zerar();
  await acesso('revogar', as('14:00'));
  assertEquals([(await acesso('provisionar', as('16:00'))).aplicado, await avisos()], [true, []]);
  for (const em of [as('14:00'), DIA, null]) {
    await zerar();
    await acesso('revogar', as('14:00'));
    assertEquals([(await acesso('provisionar', em)).motivo, await papeis(), (await avisos()).length], ['acesso_em_duvida', [], 1], String(em));
  }
  // Mais velha de outro dia: sem dúvida, sem aviso.
  await zerar();
  await acesso('revogar', as('14:00'));
  assertEquals([(await acesso('provisionar', as('16:00', '2026-12-09'))).motivo, await avisos()], ['evento_mais_velho', []]);
  // Empate com o papel ligado: sai. Liberação sem data perde para qualquer retirada.
  await zerar();
  await acesso('provisionar', as('14:00'));
  await acesso('revogar', as('14:00'));
  assertEquals([await papeis(), (await avisos()).length], [[], 1]);
  await zerar();
  await acesso('provisionar', null);
  assertEquals(await papeis(), ['fiscal']);
  await acesso('revogar', as('14:00'));
  assertEquals(await papeis(), []);
});

Deno.test('desligamento sem hora não perde para a edição da ficha no mesmo dia', async () => {
  await zerar();
  await acesso('provisionar', as('09:30'));
  await ficha('colaborador.atualizado', as('10:00'));
  await ficha('colaborador.desligado', DIA, { status: 'desligado', ativo: false });
  assertEquals([await entra(), await papeis()], [false, []]);
  await ficha('colaborador.atualizado', as('11:00'));
  assertEquals([await entra(), await papeis()], [false, []], 'edição do mesmo dia, atrasada, não devolve a entrada');
  await ficha('colaborador.atualizado', as('09:00', '2026-12-11'));
  assertEquals([await entra(), await papeis()], [true, []], 'voltou no dia seguinte; o papel, só pelo DP');
});

Deno.test({ name: 'fecha a conexão', fn: () => db.end(), sanitizeOps: false, sanitizeResources: false });
