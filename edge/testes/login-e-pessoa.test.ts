/**
 * 0.23.4: o login de cada sistema se liga à pessoa que vem do Departamento Pessoal. Sozinho só sem
 * dúvida nenhuma, e só onde isso foi ligado; o resto é lista para o administrador de acessos.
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
const [ANA, BIA, CAIO, NOVA] = [uuid(971), uuid(972), uuid(973), uuid(974)];
const conta = (p: string) => p.replace(/^0/, '1');
const email = (n: string) => `${n}@empresa.invalid`;

const evento = async (tipo: string, dados: Record<string, unknown>) =>
  (await q(`select public.tarefas_processar_evento(gen_random_uuid(), $1, 'dp', $2::jsonb) as r`, [tipo, JSON.stringify(dados)]))[0].r;
const ficha = (id: string, nome: string, extra: Record<string, unknown> = {}) => ({
  colaborador_id: id, nome, nome_social: null, email_corporativo: email(nome), status: 'ativo', ativo: true,
  departamento: 'Compras', chefe_id: null, atualizado_em: '2027-01-04T12:00:00Z', ...extra,
});
const novoLogin = (id: string, mail: string, extra = '') => q(`insert into auth.users (id, email) values ($1, $2)${extra}`, [id, mail]);
const loginDe = async (id: string) => (await q(`select auth_user_id, user_id from public.acesso_usuario where colaborador_id = $1`, [id]))[0]?.auth_user_id ?? null;
const situacao = async (id: string) => (await q(`select motivo from public.acesso_login_situacao($1)`, [id]))[0].motivo;
const automatico = (ligado = true, dominios = ['Empresa.invalid '], visto: string | null = 'Fulano') =>
  q(`select public.acesso_login_configurar($1, $2, $3, 'coordenador')`, [ligado, dominios, visto]);
const trilha = async () => (await q(`select acao, colaborador_id, ator_user_id, origem, antes, depois from public.acesso_auditoria where entidade = 'acesso_login' and acao <> 'configurou' order by id`));

async function como<T = Record<string, any>>(c: string, sql: string, p: unknown[] = []): Promise<T[]> {
  await q('begin');
  try {
    await q(`select set_config('request.jwt.claim.sub', $1, true)`, [c]);
    await q('set local role authenticated');
    const r = await q<T>(sql, p);
    await q('commit');
    return r;
  } catch (e) {
    await q('rollback');
    throw e;
  }
}
async function zerar() {
  await q(`truncate public.tarefa_eventos, public.tarefas, public.regras_tarefa, public.tarefa_inbox, public.tarefa_inbox_erros,
                    public.acesso_usuario, public.acesso_papeis, public.acesso_delegacao, public.acesso_auditoria,
                    public.acesso_login_pedidos restart identity cascade`);
  await q(`delete from auth.users where email like '%@empresa.invalid' or email like '%@fora.invalid'`);
  await automatico(false, [], null);
}

Deno.test('nasce desligado, e só liga com o domínio e com quem conferiu que o cadastro é fechado', async () => {
  await zerar();
  await novoLogin(conta(ANA), email('ana'));
  const r = await evento('colaborador.criado', ficha(ANA, 'ana'));
  assertEquals(['login' in r.aplicado, await situacao(ANA), await loginDe(ANA)], [false, 'email_fora_da_empresa', null]);
  await assertRejects(() => automatico(true, [], 'Fulano'), Error, 'acesso_login_config_trava');
  await assertRejects(() => automatico(true, ['empresa.invalid'], ' '), Error, 'acesso_login_config_trava');
  await automatico(false, ['empresa.invalid'], 'Fulano');
  assertEquals(await situacao(ANA), 'automatico_desligado');
  await assertRejects(() => como(conta(ANA), `select public.acesso_login_configurar(true, '{empresa.invalid}', 'eu', 'eu')`), Error, 'permission denied');
});

Deno.test('sem dúvida nenhuma, liga na hora do aviso, e também quando o login nasce depois', async () => {
  await zerar();
  await automatico();
  await novoLogin(conta(ANA), ' ANA@empresa.invalid');
  assertEquals([(await evento('colaborador.criado', ficha(ANA, 'ana'))).aplicado.login, await loginDe(ANA)], ['ligado', conta(ANA)]);
  assertEquals((await como(conta(ANA), `select public.acesso_meu_colaborador_id() as eu`))[0].eu, ANA);
  assertEquals([(await evento('colaborador.criado', ficha(BIA, 'bia'))).aplicado.login, await situacao(BIA)], [undefined, 'sem_login_com_este_email']);
  await novoLogin(conta(BIA), email('bia'));
  await q(`select public.tarefas_robos_rodar(10)`);
  assertEquals(await loginDe(BIA), conta(BIA));
  assertEquals((await trilha()).map((l) => [l.acao, l.colaborador_id, l.origem, l.depois.pedido_por, l.depois.colaborador_id]),
    [['ligou', null, 'automatico', 'Departamento Pessoal', ANA], ['ligou', null, 'automatico', 'Departamento Pessoal', BIA]]);
});

Deno.test('quem vira administrador depois não fica ligado sozinho: espera uma pessoa confirmar', async () => {
  const papel = (id: string, perfil: string, sistema = 'acesso') => q(`select public.tarefas_processar_acesso(gen_random_uuid(), 'acesso.provisionar', 'dp', $1::jsonb, 'dp')`,
    [JSON.stringify({ dp_colaborador_id: id, sistema, perfil, vigencia: { inicio: '2027-01-01T00:00:00Z' }, _ocorrido_em: new Date().toISOString() })]);
  const listada = async (nome: string) => (await q(`select motivo from public.acesso_login_pendencias() where nome = $1`, [nome])).map((l) => l.motivo);
  for (const [perfil, sistema] of [['admin', 'acesso'], ['*', 'finance']]) {
    await zerar();
    await automatico();
    await novoLogin(conta(ANA), email('ana'));
    await evento('colaborador.criado', ficha(ANA, 'ana'));
    await papel(ANA, 'fiscal', 'finance');
    assertEquals(await loginDe(ANA), conta(ANA), 'papel comum não mexe na ligação');
    await papel(ANA, perfil, sistema);
    assertEquals([await loginDe(ANA), await listada('ana')], [null, ['papel_de_administrador']], `${perfil} em ${sistema}`);
    assertEquals((await como(conta(ANA), `select public.acesso_tem_papel('admin', 'acesso') as r`))[0].r, false);
    // Nenhum caminho religa sozinho: nem aviso novo, nem a rotina.
    await evento('colaborador.atualizado', ficha(ANA, 'ana', { atualizado_em: '2027-01-05T12:00:00Z' }));
    await q(`select public.acesso_ligar_logins()`);
    assertEquals(await loginDe(ANA), null);
    assertEquals((await trilha()).map((l) => [l.acao, l.origem]), [['ligou', 'automatico'], ['desligou', 'automatico']]);
    // Uma pessoa confirma: fica, mesmo com o papel dado de novo.
    await q(`select public.acesso_login_ligar($1, $2, 'Diretoria')`, [ANA, conta(ANA)]);
    await papel(ANA, perfil, sistema);
    await papel(ANA, 'admin', 'tarefa');
    assertEquals([await loginDe(ANA), await listada('ana')], [conta(ANA), []]);
  }
});

Deno.test('cada dúvida segura a ligação e diz o motivo', async () => {
  const casos: Array<[string, () => Promise<unknown>]> = [
    ['mais_de_um_login', () => novoLogin(conta(BIA), 'Ana@empresa.invalid')],
    ['login_nao_confirmado', () => q(`update auth.users set email_confirmed_at = null where id = $1`, [conta(ANA)])],
    ['login_nao_confirmado', () => q(`update auth.users set banned_until = now() + interval '1 day' where id = $1`, [conta(ANA)])],
    ['login_nao_confirmado', () => q(`update auth.users set deleted_at = now() where id = $1`, [conta(ANA)])],
    ['email_de_mais_de_uma_pessoa', () => evento('colaborador.criado', ficha(CAIO, 'caio', { email_corporativo: email('ana') }))],
    ['email_de_mais_de_uma_pessoa', () => evento('colaborador.criado', ficha(CAIO, 'caio', { email_corporativo: email('ana'), status: 'afastado', ativo: false }))],
    ['papel_de_administrador', () => q(`insert into public.acesso_papeis (colaborador_id, sistema, papel) values ($1, 'finance', 'admin')`, [ANA])],
    ['papel_de_administrador', () => q(`insert into public.acesso_papeis (colaborador_id, sistema, papel) values ($1, '*', '*')`, [ANA])],
    ['login_de_outra_pessoa', () => q(`insert into public.acesso_usuario (auth_user_id, user_id, email) values ($1, $1, 'ti@fora.invalid')`, [conta(ANA)])],
    // Ana herdou a caixa de quem saiu, com ou sem o login ainda ligado à ficha antiga.
    ['login_de_quem_saiu', () => q(`insert into public.acesso_usuario (colaborador_id, nome, email, ativo, situacao) values ($1, 'caio', $2, false, 'desligado')`, [CAIO, email('ana')])],
    ['login_de_quem_saiu', () => q(`insert into public.acesso_usuario (colaborador_id, nome, email, ativo, situacao, auth_user_id, user_id) values ($1, 'caio', 'x@fora.invalid', false, 'desligado', $2, $2)`, [CAIO, conta(ANA)])],
    ['email_fora_da_empresa', () => automatico(true, ['outra.invalid'])],
    ['sem_email', () => q(`update public.acesso_usuario set email = ' ' where colaborador_id = $1`, [ANA])],
    ['pessoa_inativa', () => q(`update public.acesso_usuario set valido_ate = now() - interval '1 minute' where colaborador_id = $1`, [ANA])],
  ];
  for (const [motivo, preparar] of casos) {
    await zerar();
    await evento('colaborador.criado', ficha(ANA, 'ana'));
    await automatico();
    await novoLogin(conta(ANA), email('ana'));
    assertEquals(await situacao(ANA), 'pode_ligar');
    await preparar();
    assertEquals([await situacao(ANA), (await q(`select public.acesso_ligar_login($1) as r`, [ANA]))[0].r, await loginDe(ANA)], [motivo, motivo, null]);
  }
});

Deno.test('recontratado com o mesmo e-mail recebe o login da ficha antiga, sem os papéis dela', async () => {
  await zerar();
  await automatico();
  await novoLogin(conta(ANA), email('ana'));
  await evento('colaborador.criado', ficha(ANA, 'ana'));
  await q(`insert into public.acesso_papeis (colaborador_id, sistema, papel) values ($1, 'tarefa', 'gestor')`, [ANA]);
  await evento('colaborador.desligado', ficha(ANA, 'ana', { atualizado_em: '2027-01-05T12:00:00Z' }));
  assertEquals((await evento('colaborador.criado', ficha(NOVA, 'ana', { atualizado_em: '2027-03-01T12:00:00Z' }))).aplicado.login, 'ligado');
  assertEquals([await loginDe(NOVA), await loginDe(ANA)], [conta(ANA), null]);
  assertEquals(await como(conta(ANA), `select public.acesso_tem_papel('gestor', 'tarefa') as tem`), [{ tem: false }]);
  assertEquals((await trilha()).at(-1)!.antes, { colaborador_id: ANA });
});

Deno.test('lista do administrador: mostra o que falta, liga e desliga com nome e motivo; os demais não entram', async () => {
  await zerar();
  for (const [p, n] of [[ANA, 'ana'], [BIA, 'bia'], [CAIO, 'caio']]) await evento('colaborador.criado', ficha(p, n));
  await novoLogin(conta(ANA), email('ana'));
  await novoLogin(conta(BIA), 'bia.lima@fora.invalid');
  await novoLogin(conta(CAIO), email('caio'));
  await q(`update public.acesso_usuario set auth_user_id = $2, user_id = $2 where colaborador_id = $1`, [ANA, conta(ANA)]);
  await q(`insert into public.acesso_papeis (colaborador_id, sistema, papel) values ($1, 'acesso', 'admin')`, [ANA]);

  // Bia entrou com outro e-mail e não foi reconhecida: pede.
  assertEquals((await como(conta(BIA), `select public.acesso_login_pedir(' sou a Bia ') as r`))[0].r, 'pedido');
  assertEquals((await como(conta(ANA), `select public.acesso_login_pedir() as r`))[0].r, 'ja_ligada');
  const lista = () => como(conta(ANA), `select colaborador_id, motivo, conta, conta_email, recado from public.acesso_login_pendencias() order by motivo, colaborador_id`);
  assertEquals((await lista()).map((l) => [l.colaborador_id, l.motivo, l.conta, l.recado]), [
    [CAIO, 'email_fora_da_empresa', conta(CAIO), null],
    [null, 'login_sem_pessoa', conta(BIA), 'sou a Bia'],
    [BIA, 'sem_login_com_este_email', null, null],
  ]);
  for (const s of [`select * from public.acesso_login_pendencias()`, `select public.acesso_login_ligar('${BIA}', '${conta(BIA)}', 'eu')`, `select public.acesso_login_desligar('${ANA}', 'x')`]) {
    await assertRejects(() => como(conta(BIA), s), Error, 'sem_permissao');
  }
  await assertRejects(() => como(conta(BIA), `select * from public.acesso_login_pedidos`), Error, 'permission denied');

  const ligar = (p: string, c: string, quem = 'Bia, por telefone') => como(conta(ANA), `select public.acesso_login_ligar($1, $2, $3, 'conferi o documento')`, [p, c, quem]);
  await assertRejects(() => ligar(BIA, conta(ANA)), Error, 'nao_ligue_a_si_mesmo');
  await assertRejects(() => ligar(BIA, conta(BIA), ' '), Error, 'diga_quem_pediu');
  await assertRejects(() => ligar(BIA, uuid(1)), Error, 'login_nao_confirmado');
  await ligar(BIA, conta(BIA));
  await assertRejects(() => ligar(CAIO, conta(BIA)), Error, 'login_de_outra_pessoa');
  await assertRejects(() => ligar(BIA, conta(CAIO)), Error, 'pessoa_ja_tem_login');
  assertEquals([await loginDe(BIA), (await lista()).length], [conta(BIA), 1]);
  assertEquals((await como(conta(ANA), `select colaborador_id, motivo from public.acesso_login_pendencias(true) order by colaborador_id`)).map((l) => [l.colaborador_id, l.motivo]),
    [[ANA, 'ja_ligada'], [BIA, 'ja_ligada']]);
  const [pedido] = await q(`select atendido_em is not null as ok, atendido_por from public.acesso_login_pedidos`);
  assertEquals(pedido, { ok: true, atendido_por: ANA });

  const desligar = (p: string, m: string) => como(conta(ANA), `select public.acesso_login_desligar($1, $2)`, [p, m]);
  await assertRejects(() => desligar(ANA, 'x'), Error, 'nao_desligue_a_si_mesmo');
  await assertRejects(() => desligar(BIA, ' '), Error, 'diga_o_motivo');
  await desligar(BIA, 'login errado');
  await assertRejects(() => desligar(BIA, 'de novo'), Error, 'pessoa_sem_login');
  assertEquals(await loginDe(BIA), null);
  assertEquals((await trilha()).map((l) => [l.acao, l.colaborador_id, l.ator_user_id, l.depois.pedido_por ?? l.depois.motivo]),
    [['ligou', ANA, conta(ANA), 'Bia, por telefone'], ['desligou', ANA, conta(ANA), 'login errado']]);
});

Deno.test('ninguém muda o e-mail do próprio cadastro: ele é a chave da ligação', async () => {
  await zerar();
  await evento('colaborador.criado', ficha(ANA, 'ana'));
  await q(`update public.acesso_usuario set auth_user_id = $2, user_id = $2 where colaborador_id = $1`, [ANA, conta(ANA)]);
  await assertRejects(() => como(conta(ANA), `update public.acesso_usuario set email = 'bia@empresa.invalid'`), Error, 'permission denied');
});

Deno.test('carga das pessoas: 600 avisos seguidos ligam cada um à sua pessoa, e a repetição não muda nada', async () => {
  await zerar();
  await automatico();
  const pessoas = Array.from({ length: 600 }, (_, i) => uuid(20000 + i));
  await q(`insert into auth.users (id, email) select x.id, x.mail from unnest($1::uuid[], $2::text[]) as x(id, mail)`,
    [pessoas.map(conta), pessoas.map((_, i) => email(`p${i}`))]);
  for (const vez of [1, 2]) {
    for (const [i, p] of pessoas.entries()) await evento('colaborador.atualizado', ficha(p, `p${i}`));
    const [r] = await q(`select count(*)::int as pessoas, count(*) filter (where auth_user_id::text = '1' || substr(colaborador_id::text, 2))::int as certas from public.acesso_usuario`);
    assertEquals([r.pessoas, r.certas, (await trilha()).length, (await q(`select 1 from public.tarefa_inbox_erros`)).length], [600, 600, 600, 0], `${vez}ª vez`);
  }
  await zerar();
});

Deno.test({ name: 'fim: fecha a conexão', fn: async () => { await db.end(); }, sanitizeResources: false, sanitizeOps: false });
