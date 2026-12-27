/**
 * Só o Departamento Pessoal dá papel de acesso a alguém (0.23.3), conferido no banco.
 *
 *   PROMO_TAREFAS_MOTOR=local bash scripts/testar-banco.sh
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
const q = async <T = Record<string, any>>(sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows as T[];
const PESSOA = '00000000-0000-4000-8000-0000000000e1';
const dados = (extra: Record<string, unknown> = {}) => JSON.stringify({ dp_colaborador_id: PESSOA, sistema: 'tarefa', perfil: 'admin',
  vigencia: { inicio: '2026-12-01T00:00:00Z', fim: null }, ...extra });
const papeis = async () => (await q(`select papel from public.acesso_papeis where colaborador_id = $1 and ativo`, [PESSOA])).map((p) => p.papel);
async function zerar() {
  await q(`truncate public.tarefa_inbox, public.evento_inbox, public.evento_inbox_erros, public.acesso_papeis, public.acesso_usuario cascade`);
}
const recebida = async (id: string) => (await q(
  `select i.processado_em is not null as feito, i.remetente, e.erro from public.evento_inbox i
     left join public.evento_inbox_erros e on e.evento_id = i.evento_id and e.resolvido_em is null where i.evento_id = $1`, [id]))[0];

Deno.test('banco: acesso.* direto no motor, ou por outro sistema, é recusado e nada é gravado', async () => {
  await zerar();
  for (const tipo of ['acesso.provisionar', 'acesso.revogar']) {
    await assertRejects(() => q(`select public.tarefas_processar_evento(gen_random_uuid(), $1, 'dp', $2::jsonb)`, [tipo, dados()]), Error, 'acesso_so_pelo_dp');
    for (const de of ['supply', '', null, 'DP']) {
      await assertRejects(() => q(`select public.tarefas_processar_acesso(gen_random_uuid(), $1, 'dp', $2::jsonb, $3)`, [tipo, dados(), de]), Error, 'acesso_so_pelo_dp');
    }
  }
  await assertRejects(() => q(`select public.tarefas_processar_acesso(gen_random_uuid(), 'compra.emitida', 'dp', '{}'::jsonb, 'dp')`), Error, 'tipo_nao_e_de_acesso');
  assertEquals([await papeis(), (await q(`select 1 from public.tarefa_inbox`)).length], [[], 0]);
});

Deno.test('banco: pelo DP entra e sai, e a permissão não sobra para a chamada seguinte da mesma transação', async () => {
  await zerar();
  await q('begin');
  await q(`select public.tarefas_processar_acesso(gen_random_uuid(), 'acesso.provisionar', 'dp', $1::jsonb, 'dp')`, [dados()]);
  await q('savepoint s');
  await assertRejects(() => q(`select public.tarefas_processar_evento(gen_random_uuid(), 'acesso.provisionar', 'dp', $1::jsonb)`, [dados({ perfil: 'gestor' })]), Error, 'acesso_so_pelo_dp');
  await q('rollback to savepoint s');
  await q('commit');
  assertEquals(await papeis(), ['admin']);
  await q(`select public.tarefas_processar_acesso(gen_random_uuid(), 'acesso.revogar', 'dp', $1::jsonb, 'dp')`, [dados()]);
  assertEquals(await papeis(), []);
});

Deno.test('banco: pela caixa de eventos vale quem assinou; o que não é do DP é recusado sem ser guardado, e ele tenta de novo', async () => {
  await zerar();
  const receber = async (de: string | null) => {
    const id = crypto.randomUUID();
    await q(`select public.eventos_receber_identificado($1, $2, 'acesso.provisionar', 'dp', now(), '{}'::jsonb, $3::jsonb)`, [de, id, dados({ remetente: 'dp' })]);
    return id;
  };
  for (const de of ['supply', '', null]) await assertRejects(() => receber(de), Error, 'acesso_so_pelo_dp');
  // Função de borda antiga, que não diz quem assinou: a retirada de acesso não pode sumir calada.
  const velha = crypto.randomUUID();
  const pelaAntiga = () => q(`select public.eventos_receber($1, 'acesso.revogar', 'dp', now(), '{}'::jsonb, $2::jsonb)`, [velha, dados()]);
  await assertRejects(pelaAntiga, Error, 'acesso_so_pelo_dp');
  assertEquals([(await q(`select 1 from public.evento_inbox`)).length, await papeis()], [0, []], 'nada guardado: o mesmo aviso pode voltar');

  assertEquals(await recebida(await receber('dp')), { feito: true, remetente: 'dp', erro: null });
  assertEquals(await papeis(), ['admin']);
  // Função nova no ar: o mesmo aviso, reenviado, entra e tira.
  await q(`select public.eventos_receber_identificado('dp', $1, 'acesso.revogar', 'dp', now(), '{}'::jsonb, $2::jsonb)`, [velha, dados()]);
  assertEquals([(await recebida(velha)).feito, await papeis()], [true, []]);
});

Deno.test('banco: tratador próprio do sistema também leva quem assinou', async () => {
  await zerar();
  await q(`create function public.eventos_tratador_do_sistema(p uuid) returns jsonb language sql set search_path = '' as
           $f$ select public.tarefas_processar_evento(i.evento_id, i.tipo, i.origem, i.dados) from public.evento_inbox i where i.evento_id = p $f$`);
  try {
    const receber = (de: string) => q(`select public.eventos_receber_identificado($1, gen_random_uuid(), 'acesso.provisionar', 'dp', now(), '{}'::jsonb, $2::jsonb)`, [de, dados()]);
    await assertRejects(() => receber('supply'), Error, 'acesso_so_pelo_dp');
    assertEquals(await papeis(), []);
    await receber('dp');
    assertEquals(await papeis(), ['admin']);
  } finally {
    await q(`drop function public.eventos_tratador_do_sistema(uuid)`);
  }
});

Deno.test('banco: quem está logado não alcança as portas novas', async () => {
  const r = await q(`select r.rolname, has_function_privilege(r.rolname, f, 'execute') as pode
    from pg_roles r, unnest(array['public.tarefas_processar_acesso(uuid,text,text,jsonb,text)',
      'public.eventos_receber_identificado(text,uuid,text,text,timestamptz,jsonb,jsonb)']) f
    where r.rolname in ('anon', 'authenticated', 'service_role') order by 1, 2`);
  assertEquals(r.map((l) => `${l.rolname} ${l.pode}`), ['anon false', 'anon false', 'authenticated false', 'authenticated false', 'service_role true', 'service_role true']);
});

Deno.test({ name: 'fim: fecha a conexão', fn: async () => { await db.end(); }, sanitizeResources: false, sanitizeOps: false });
