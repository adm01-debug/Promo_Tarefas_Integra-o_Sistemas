/**
 * 0.23.2: o espelho guarda o nome da pessoa, a lista de colegas sai com nome, e o
 * administrador do módulo configura regra e robô de qualquer time.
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

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [ANA, BIA, CAIO] = [uuid(951), uuid(952), uuid(953)];
const login = (id: string) => id.replace(/^0/, '1');

async function evento(tipo: string, dados: Record<string, unknown>) {
  return (await q(`select public.tarefas_processar_evento(gen_random_uuid(), $1, 'dp', $2::jsonb) as r`, [tipo, JSON.stringify(dados)]))[0].r;
}
const recorte = (id: string, extra: Record<string, unknown> = {}) => ({
  dp_colaborador_id: id, colaborador_id: id, email_corporativo: `${id.slice(-3)}@exemplo.invalid`, status: 'ativo', ativo: true,
  cargo_id: 'comprador', cargo: 'Comprador', departamento_id: null, departamento: 'Compras', chefe_id: null,
  atualizado_em: '2027-01-04T12:00:00Z', ...extra,
});
const nome = async (id = ANA) => (await q(`select nome from public.acesso_usuario where dp_colaborador_id = $1`, [id]))[0]?.nome;

/** Roda como a pessoa logada, como a tela faz. */
async function como<T = Record<string, any>>(pessoa: string, sql: string, p: unknown[] = []): Promise<T[]> {
  await q('begin');
  try {
    await q('set local role authenticated');
    await q(`select set_config('request.jwt.claim.sub', $1, true)`, [login(pessoa)]);
    return await q<T>(sql, p);
  } finally {
    await q('rollback');
  }
}
const papel = (id: string, p: string, sistema = 'tarefa', ativo = true) =>
  q(`insert into public.acesso_papeis (colaborador_id, sistema, papel, ativo) values ($1, $2, $3, $4)`, [id, sistema, p, ativo]);
const configura = async (id: string) =>
  (await como(id, `select public.tarefas_pode_configurar('financeiro') as time, public.tarefas_pode_configurar_algum() as algum,
                          public.tarefas_pode_aprovar_aviso() as aprova`))[0];

async function zerar() {
  await q(`truncate public.tarefa_eventos, public.tarefa_checklist, public.tarefas, public.regras_tarefa, public.tarefa_inbox,
                    public.acesso_usuario, public.acesso_papeis, public.acesso_delegacao, public.tarefa_times_dp
             restart identity cascade`);
  await q(`insert into public.tarefa_times_dp (dp_departamento, time_id) values ('compras', 'compras'), ('financeiro', 'financeiro')`);
  await evento('colaborador.criado', recorte(ANA, { nome: 'Ana Souza', nome_social: null }));
  await evento('colaborador.criado', recorte(BIA, { nome: 'Beatriz Lima', nome_social: 'Bia Lima' }));
  await evento('colaborador.criado', recorte(CAIO, { nome: 'Caio Reis', departamento: 'Financeiro' }));
  await q(`update public.acesso_usuario set user_id = ('1' || substr(colaborador_id::text, 2))::uuid,
                                            auth_user_id = ('1' || substr(colaborador_id::text, 2))::uuid`);
}

Deno.test('o nome vem do DP: o social vence o de cadastro, e aviso sem nome não apaga', async () => {
  await zerar();
  assertEquals([await nome(ANA), await nome(BIA)], ['Ana Souza', 'Bia Lima']);
  await evento('colaborador.atualizado', recorte(ANA, { nome: 'Ana Prado', nome_social: null, atualizado_em: '2027-01-05T12:00:00Z' }));
  assertEquals(await nome(), 'Ana Prado');
  await evento('colaborador.atualizado', recorte(ANA, { atualizado_em: '2027-01-06T12:00:00Z' }));
  await evento('colaborador.atualizado', recorte(ANA, { nome: '  ', atualizado_em: '2027-01-07T12:00:00Z' }));
  assertEquals(await nome(), 'Ana Prado');
  await evento('colaborador.atualizado', recorte(ANA, { nome: 'Velho', atualizado_em: '2026-01-01T12:00:00Z' }));
  assertEquals(await nome(), 'Ana Prado', 'aviso mais velho não vale');
});

Deno.test('nome social: aviso sem o campo não troca pelo de cadastro; vazio diz que a pessoa deixou de usar', async () => {
  await zerar();
  assertEquals(await nome(BIA), 'Bia Lima');
  // O DP mudou o nome de cadastro e não mandou nome_social: continua o social.
  await evento('colaborador.atualizado', recorte(BIA, { nome: 'Beatriz Lima Prado', atualizado_em: '2027-01-05T12:00:00Z' }));
  assertEquals(await nome(BIA), 'Bia Lima');
  await evento('colaborador.cargo.alterado', recorte(BIA, { nome: 'Beatriz Lima Prado', atualizado_em: '2027-01-06T12:00:00Z' }));
  assertEquals(await nome(BIA), 'Bia Lima');
  await evento('colaborador.atualizado', recorte(BIA, { nome: 'Beatriz Lima Prado', nome_social: 'Bia Prado', atualizado_em: '2027-01-07T12:00:00Z' }));
  assertEquals(await nome(BIA), 'Bia Prado');
  for (const [vazio, dia] of [[null, '08'], ['  ', '09']]) {
    await evento('colaborador.atualizado', recorte(BIA, { nome: 'Beatriz Lima Prado', nome_social: vazio, atualizado_em: `2027-01-${dia}T12:00:00Z` }));
    assertEquals(await nome(BIA), 'Beatriz Lima Prado');
  }
  // O colega lê a linha inteira: nada nela pode dizer quem usa nome social.
  assertEquals(await q(`select column_name from information_schema.columns
    where table_schema = 'public' and table_name = 'acesso_usuario' and column_name ~ 'social|civil|cadastro'`), []);
});

Deno.test('regra com {nome} no título escreve o nome social, mesmo quando o aviso só traz o de cadastro', async () => {
  await zerar();
  await q(`insert into public.regras_tarefa (sistema, nome, evento, tipo, titulo_modelo, time_id, responsavel, chave_negocio)
           values ('dp', 'Boas-vindas', 'colaborador.atualizado', 'x', 'Falar com {nome}', 'compras', '{"tipo":"fila"}', 'x:{colaborador_id}:{atualizado_em}'),
                  ('dp', 'Lead', 'lead.captado', 'y', 'Ligar para {nome}', 'compras', '{"tipo":"fila"}', 'y:{lead_captado_id}')`);
  const titulo = async (r: Record<string, any>) => (await q(`select titulo from public.tarefas where id = $1`, [r.criadas[0]]))[0].titulo;
  assertEquals(await titulo(await evento('colaborador.atualizado', recorte(BIA, { nome: 'Beatriz Lima', nome_social: 'Bia Lima', atualizado_em: '2027-01-05T12:00:00Z' }))), 'Falar com Bia Lima');
  assertEquals(await titulo(await evento('colaborador.atualizado', recorte(BIA, { nome: 'Beatriz Lima', atualizado_em: '2027-01-06T12:00:00Z' }))), 'Falar com Bia Lima');
  assertEquals(await titulo(await evento('colaborador.atualizado', recorte(ANA, { nome: 'Ana Souza', atualizado_em: '2027-01-05T12:00:00Z' }))), 'Falar com Ana Souza');
  // Nome de quem não é colaborador passa como veio.
  assertEquals(await titulo(await evento('lead.captado', { lead_captado_id: 'l1', nome: 'Cliente Novo' })), 'Ligar para Cliente Novo');
});

Deno.test('colegas do time saem com nome; de outro time, desligado ou sem login, não', async () => {
  await zerar();
  const lista = async (id: string) =>
    (await como(id, `select nome, departamento_id from public.acesso_colegas_do_time() order by nome`)).map((l) => l.nome);
  assertEquals(await lista(ANA), ['Ana Souza', 'Bia Lima']);
  assertEquals(await lista(CAIO), ['Caio Reis']);
  assertEquals(await lista(uuid(999)), []);
  await evento('colaborador.desligado', recorte(BIA, { atualizado_em: '2027-01-05T12:00:00Z' }));
  assertEquals(await lista(ANA), ['Ana Souza']);
  await q('begin');
  await q('set local role anon');
  await assertRejects(() => q(`select * from public.acesso_colegas_do_time()`), Error, 'permission denied');
  await q('rollback');
});

Deno.test('administrador do módulo configura qualquer time; aprovar aviso continua com quem o dono listar', async () => {
  await zerar();
  const nada = { time: false, algum: false, aprova: false };
  const admin = { time: true, algum: true, aprova: false };
  assertEquals(await configura(ANA), nada);
  await papel(ANA, 'admin');
  assertEquals(await configura(ANA), admin);
  await papel(BIA, '*');
  assertEquals(await configura(BIA), admin);

  // Admin de outro sistema, papel desligado e pessoa desligada não configuram.
  await papel(CAIO, 'admin', 'supply');
  await papel(CAIO, 'admin', 'tarefa', false);
  assertEquals(await configura(CAIO), nada);
  await evento('colaborador.desligado', recorte(ANA, { atualizado_em: '2027-01-05T12:00:00Z' }));
  assertEquals(await configura(ANA), nada);
});

Deno.test('administrador cobre a ausência por delegação, e grava regra de outro time pela tela', async () => {
  await zerar();
  const regra = { sistema: 'supply', nome: 'R', evento: 'teste.nome', tipo: 't', titulo_modelo: 'T', time_id: 'financeiro' };
  const salvar = async () => (await como(BIA, `select public.tarefas_regra_salvar($1::jsonb) as r`, [JSON.stringify(regra)]))[0].r;
  assertEquals(await salvar(), { ok: false, error: 'sem_permissao' });
  await papel(ANA, 'admin');
  await q(`insert into public.acesso_delegacao (de_colaborador, para_colaborador, inicio, fim)
           values ($1, $2, now() - interval '1 day', now() + interval '1 day')`, [ANA, BIA]);
  assertEquals((await salvar()).ok, true);
  await q(`update public.acesso_delegacao set revogada_em = now()`);
  assertEquals(await salvar(), { ok: false, error: 'sem_permissao' });

  // Quem emprestou foi desligado ou venceu: o que ele delegou cai na hora, nos dois caminhos.
  await q(`update public.acesso_delegacao set revogada_em = null`);
  const cobre = async () => (await como(BIA, `select public.acesso_pode('tarefa', 'editar', $1, null, null, 'D') as r`, [ANA]))[0].r;
  assertEquals([(await salvar()).ok, await cobre()], [true, true]);
  await evento('colaborador.desligado', recorte(ANA, { atualizado_em: '2027-01-05T12:00:00Z' }));
  assertEquals([await salvar(), await cobre()], [{ ok: false, error: 'sem_permissao' }, false]);
  await q(`update public.acesso_usuario set ativo = true, valido_ate = now() - interval '1 minute' where colaborador_id = $1`, [ANA]);
  assertEquals([await salvar(), await cobre()], [{ ok: false, error: 'sem_permissao' }, false]);
  await q(`update public.acesso_usuario set valido_ate = null where colaborador_id = $1`, [ANA]);
  // Voltou: a delegação vale de novo, mas o papel de administrador caiu no desligamento (0.23.3).
  assertEquals([await salvar(), await cobre()], [{ ok: false, error: 'sem_permissao' }, true]);
  await q(`update public.acesso_papeis set ativo = true where colaborador_id = $1`, [ANA]);
  assertEquals((await salvar()).ok, true);
});

Deno.test({ name: 'fim: fecha a conexão', fn: async () => { await db.end(); }, sanitizeResources: false, sanitizeOps: false });
