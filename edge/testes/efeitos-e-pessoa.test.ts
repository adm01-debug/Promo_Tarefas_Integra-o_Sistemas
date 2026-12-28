/**
 * 0.23.3, achados da conferência no Zapp: um efeito não derruba o outro, quem saiu perde o acesso
 * primeiro, desligado não volta por engano, recontratado entra, e a auditoria não aceita nome alheio.
 *
 * Nunca aponte PROMO_TAREFAS_TESTE_DB para um banco de verdade: os testes apagam as tabelas.
 */
import pg from 'npm:pg@8.13.1';
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';

const URL_DB = Deno.env.get('PROMO_TAREFAS_TESTE_DB');
if (!URL_DB || !/127\.0\.0\.1|localhost/.test(URL_DB)) {
  throw new Error('PROMO_TAREFAS_TESTE_DB precisa apontar para o Postgres descartável local (scripts/testar-banco.sh)');
}
const db = new pg.Client({ connectionString: URL_DB });
await db.connect();
const q = async <T = Record<string, any>>(sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows as T[];
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [ANA, BIA, NOVA] = [uuid(961), uuid(962), uuid(963)];
const [CONTA_ANA, CONTA_BIA] = [uuid(9961), uuid(9962)];

const evento = async (tipo: string, dados: Record<string, unknown>, id = crypto.randomUUID() as string) =>
  (await q(`select public.tarefas_processar_evento($1, $2, 'dp', $3::jsonb) as r`, [id, tipo, JSON.stringify(dados)]))[0].r;
const ficha = (id: string, extra: Record<string, unknown> = {}) => ({
  colaborador_id: id, nome: 'Ana Souza', nome_social: null, email_corporativo: 'ana@exemplo.invalid', status: 'ativo', ativo: true,
  departamento: 'Compras', chefe_id: null, atualizado_em: '2027-01-04T12:00:00Z', ...extra,
});
const pessoa = async (id: string) => (await q(`select nome, ativo, situacao, auth_user_id from public.acesso_usuario where colaborador_id = $1`, [id]))[0];
const papeis = async (id: string) => (await q(`select papel from public.acesso_papeis where colaborador_id = $1 and ativo`, [id])).map((p) => p.papel);
const erros = async () => await q(`select efeito, erro, tentativas, resolvido_em is not null as resolvido from public.tarefa_inbox_erros order by efeito`);
const refazer = async (depois = '1 day') => (await q(`select public.tarefas_reprocessar_erros(50, now() + $1::interval) as n`, [depois]))[0].n;
const titulos = async () => (await q(`select titulo, status from public.tarefas order by titulo`)).map((t) => `${t.titulo} ${t.status}`);

/** Defeito de propósito: qualquer gravação com esse nome ou título falha, até `consertar`. */
async function quebrar(tabela: string, quando: string, condicao: string) {
  await q(`create or replace function public.teste_quebra() returns trigger language plpgsql as $$ begin raise exception 'defeito de proposito'; end $$`);
  await q(`create trigger teste_quebra before ${quando} on public.${tabela} for each row when (${condicao}) execute function public.teste_quebra()`);
}
const consertar = () => q(`drop function if exists public.teste_quebra() cascade`);

async function zerar() {
  await consertar();
  await q(`truncate public.tarefa_eventos, public.tarefa_checklist, public.tarefas, public.regras_tarefa, public.tarefa_inbox,
                    public.tarefa_inbox_erros, public.evento_inbox, public.evento_inbox_erros, public.acesso_usuario,
                    public.acesso_papeis, public.acesso_delegacao, public.acesso_auditoria, public.tarefa_times_dp restart identity cascade`);
  await q(`delete from auth.users where id = any($1)`, [[CONTA_ANA, CONTA_BIA]]);
  await q(`insert into auth.users (id, email) values ($1, 'ana@exemplo.invalid'), ($2, 'bia@exemplo.invalid')`, [CONTA_ANA, CONTA_BIA]);
  await q(`insert into public.tarefa_times_dp (dp_departamento, time_id) values ('compras', 'compras')`);
  await evento('colaborador.criado', ficha(ANA));
  await evento('colaborador.criado', ficha(BIA, { nome: 'Bia Lima', email_corporativo: 'bia@exemplo.invalid' }));
  for (const [p, c] of [[ANA, CONTA_ANA], [BIA, CONTA_BIA]]) await q(`update public.acesso_usuario set auth_user_id = $2, user_id = $2 where colaborador_id = $1`, [p, c]);
  await q(`insert into public.acesso_papeis (colaborador_id, sistema, papel) values ($1, 'tarefa', 'admin'), ($2, 'tarefa', 'gestor')`, [ANA, BIA]);
}
const regra = (nome: string, ev: string, titulo: string, chave: string, conclui: string | null = null) =>
  q(`insert into public.regras_tarefa (sistema, nome, evento, tipo, titulo_modelo, time_id, responsavel, chave_negocio, conclusao, evento_conclusao)
     values ('teste', $1, $2, 'x', $3, 'compras', '{"tipo":"fila"}', $4, 'manual', $5)`, [nome, ev, titulo, chave, conclui]);

Deno.test('desligamento com o cadastro quebrado: tira o acesso, cria a tarefa, guarda o erro e refaz só o que faltou', async () => {
  await zerar();
  await regra('Recolher', 'colaborador.desligado', 'Recolher crachá', 'x:{colaborador_id}');
  await quebrar('acesso_usuario', 'insert or update of nome', `new.nome = 'Ana Souza'`);
  const id = crypto.randomUUID();
  const r = await evento('colaborador.desligado', ficha(ANA, { atualizado_em: '2027-01-05T12:00:00Z' }), id);
  assertEquals([r.efeitos_com_erro, r.criadas.length], [['cadastro'], 1]);
  assert(!JSON.stringify(r).includes('defeito'), 'o texto do erro não volta para quem mandou');
  assertEquals([(await pessoa(ANA)).ativo, await papeis(ANA)], [false, []]);
  assertEquals((await erros()).map((e) => [e.efeito, e.erro, e.tentativas, e.resolvido]), [['cadastro', 'defeito de proposito', 1, false]]);

  assertEquals(await refazer('1 minute'), 0, 'espera 5 minutos');
  assertEquals(await refazer(), 1);
  assertEquals((await erros())[0].tentativas, 2, 'ainda quebrado');
  await consertar();
  await refazer();
  assertEquals([(await pessoa(ANA)).situacao, (await erros())[0].resolvido, await titulos()], ['desligado', true, ['Recolher crachá todo']]);
  assertEquals([await refazer(), (await evento('colaborador.desligado', ficha(ANA), id)).repetido], [0, true]);
  const [inbox] = await q(`select resultado from public.tarefa_inbox where evento_id = $1`, [id]);
  assertEquals([inbox.resultado.efeitos_com_erro, inbox.resultado.criadas.length, inbox.resultado.refeito.aplicado.aplicado], [undefined, 1, true]);
});

Deno.test('regra quebrada não impede a outra; reenviar ou refazer cria só a que faltou', async () => {
  await zerar();
  for (const [n, t] of [['A', 'QUEBRA {n}'], ['B', 'Boa {n}'], ['C', 'Outra {n}']]) await regra(n, 'venda.fechada', t, 'v:{n}');
  await quebrar('tarefas', 'insert', `new.titulo like 'QUEBRA%'`);
  const id = crypto.randomUUID();
  const r = await evento('venda.fechada', { n: '7' }, id);
  assertEquals([r.criadas.length, r.efeitos_com_erro.length, await titulos()], [2, 1, ['Boa 7 todo', 'Outra 7 todo']]);
  const de_novo = await evento('venda.fechada', { n: '7' }, id);
  assertEquals([de_novo.criadas, de_novo.repetido, de_novo.efeitos_com_erro.length], [[], false, 1]);
  await consertar();
  await refazer();
  assertEquals([await titulos(), (await erros()).every((e) => e.resolvido)], [['Boa 7 todo', 'Outra 7 todo', 'QUEBRA 7 todo'], true]);
});

Deno.test('conclusão quebrada de uma regra não segura a da outra; regra desligada depois encerra a pendência', async () => {
  await zerar();
  await regra('A', 'abre', 'QUEBRA', 'a:{n}', 'fecha');
  await regra('B', 'abre', 'Boa', 'b:{n}', 'fecha');
  await evento('abre', { n: '1' });
  await quebrar('tarefas', 'update', `new.titulo = 'QUEBRA' and new.status = 'done'`);
  const r = await evento('fecha', { n: '1' });
  assertEquals([r.concluidas.length, r.efeitos_com_erro.length, await titulos()], [1, 1, ['Boa done', 'QUEBRA todo']]);
  await q(`update public.regras_tarefa set ativa = false where nome = 'A'`);
  await refazer();
  assertEquals([(await erros())[0].resolvido, await titulos()], [true, ['Boa done', 'QUEBRA todo']]);
});

Deno.test('refeito depois, o aviso velho não passa por cima do que chegou no meio', async () => {
  await zerar();
  await q(`truncate public.tarefa_carteira`);
  await quebrar('tarefa_carteira', 'insert', 'true');
  await evento('singu.carteira.transferida', { singu_empresa_id: 'e1', vendedor_colaborador_id: ANA });
  await consertar();
  await evento('singu.carteira.transferida', { singu_empresa_id: 'e1', vendedor_colaborador_id: BIA });
  await refazer();
  assertEquals([(await erros())[0].resolvido, (await q(`select vendedor_colaborador_id as v from public.tarefa_carteira`)).map((c) => c.v)], [true, [BIA]]);
});

Deno.test('aviso malformado continua recusado inteiro; mas o de desligamento tira o acesso mesmo assim', async () => {
  await zerar();
  await regra('R', 'colaborador.atualizado', 'Tarefa', 'r:{colaborador_id}:{atualizado_em}');
  await assertRejects(() => evento('colaborador.atualizado', ficha(ANA, { chefe_id: 'nao-e-id', atualizado_em: '2027-01-05T12:00:00Z' })));
  assertEquals([(await pessoa(ANA)).ativo, await titulos(), (await erros()).length], [true, [], 0]);
  await evento('colaborador.desligado', ficha(ANA, { chefe_id: 'nao-e-id', atualizado_em: 'data-ruim' }));
  assertEquals([(await pessoa(ANA)).ativo, await papeis(ANA), (await erros()).map((e) => e.efeito)], [false, [], ['cadastro']]);
  await assertRejects(() => evento('colaborador.desligado', { nome: 'sem id' }), Error, 'colaborador_sem_id');
});

Deno.test('acesso.* é tudo ou nada: falhou, nada fica e ninguém refaz sozinho', async () => {
  await zerar();
  await quebrar('acesso_papeis', 'insert', `new.papel = 'fiscal'`);
  await assertRejects(() => q(`select public.tarefas_processar_acesso(gen_random_uuid(), 'acesso.provisionar', 'dp', $1::jsonb, 'dp')`,
    [JSON.stringify({ colaborador_id: BIA, sistema: 'finance', perfil: 'fiscal', vigencia: { inicio: '2026-12-01T00:00:00Z' } })]), Error, 'defeito');
  assertEquals([(await erros()).length, (await q(`select 1 from public.tarefa_inbox where tipo like 'acesso.%'`)).length], [0, 0]);
});

Deno.test('desligado editado depois continua fora; aviso velho não derruba quem voltou; papel antigo não renasce', async () => {
  await zerar();
  await evento('colaborador.desligado', ficha(ANA, { atualizado_em: '2027-01-05T12:00:00Z' }));
  for (const [extra, dia] of [[{ status: 'desligado', ativo: true }, '06'], [{ status: undefined, ativo: true }, '07'], [{ status: 'Desligado', ativo: undefined }, '08']] as const) {
    await evento('colaborador.atualizado', ficha(ANA, { ...extra, nome: 'Ana Prado', atualizado_em: `2027-01-${dia}T12:00:00Z` }));
    const p = await pessoa(ANA);
    assertEquals([p.ativo, p.situacao, p.nome], [false, 'desligado', 'Ana Prado'], JSON.stringify(extra));
  }
  await evento('colaborador.atualizado', ficha(ANA, { atualizado_em: '2027-01-09T12:00:00Z' }));
  assertEquals([(await pessoa(ANA)).ativo, await papeis(ANA)], [true, []], 'voltou, e o papel o DP concede de novo');
  await evento('colaborador.desligado', ficha(ANA, { atualizado_em: '2027-01-05T12:00:00Z' }));
  assertEquals((await pessoa(ANA)).ativo, true);
  // Afastado sem acesso não é desligado: perde a entrada, não o papel.
  await evento('colaborador.atualizado', ficha(BIA, { status: 'pendente', ativo: false, email_corporativo: 'bia@exemplo.invalid', atualizado_em: '2027-01-06T12:00:00Z' }));
  assertEquals([(await pessoa(BIA)).ativo, await papeis(BIA)], [false, ['gestor']]);
});

Deno.test('papel: vale o fato mais novo, chegue na ordem que chegar', async () => {
  const acesso = (tipo: string, dia: string, extra: Record<string, unknown> = {}) => q(
    `select public.tarefas_processar_acesso(gen_random_uuid(), $1, 'dp', $2::jsonb, 'dp') as r`,
    ['acesso.' + tipo, JSON.stringify({ dp_colaborador_id: ANA, sistema: 'finance', perfil: 'fiscal', vigencia: { inicio: '2026-12-01T00:00:00Z' }, _ocorrido_em: `2027-01-${dia}T12:00:00Z`, ...extra })])
    .then((r) => r[0].r.aplicado.aplicado ?? r[0].r.aplicado.revogados);
  await zerar();
  await q(`delete from public.acesso_papeis`);
  assertEquals([await acesso('provisionar', '02'), await papeis(ANA)], [true, ['fiscal']]);
  assertEquals([await acesso('revogar', '01'), await papeis(ANA)], [0, ['fiscal']], 'retirada velha não derruba a liberação nova');
  assertEquals([await acesso('revogar', '04'), await acesso('provisionar', '03'), await papeis(ANA)], [1, false, []], 'liberação velha não religa');
  assertEquals([await acesso('provisionar', '05'), await papeis(ANA)], [true, ['fiscal']]);
  assertEquals([await acesso('provisionar', '02', { vigencia: { inicio: '2026-12-01T00:00:00Z', fim: '2027-01-03T00:00:00Z' } }), await papeis(ANA)], [false, ['fiscal']]);
  assertEquals((await q(`select valido_ate from public.acesso_papeis where papel = 'fiscal'`))[0].valido_ate, null, 'a vigência nova fica');
  // A retirada chega antes de o papel existir aqui: de um papel, e do sistema inteiro.
  await q(`delete from public.acesso_papeis`);
  assertEquals([await acesso('revogar', '04'), await acesso('provisionar', '03'), await papeis(ANA)], [0, false, []]);
  await acesso('revogar', '06', { perfil: null });
  assertEquals([await acesso('provisionar', '05', { perfil: 'outro' }), await acesso('provisionar', '05', { perfil: 'outro', sistema: 'supply' }), await papeis(ANA)],
    [false, true, ['outro']], 'só o sistema retirado');
  // Desligada: nada mais velho volta, em sistema nenhum. Voltou: papel novo vale.
  await evento('colaborador.desligado', ficha(ANA, { atualizado_em: '2027-01-10T12:00:00Z' }));
  assertEquals([await papeis(ANA), await acesso('provisionar', '09', { sistema: 'loggi' }), await papeis(ANA)], [[], false, []]);
  await evento('colaborador.atualizado', ficha(ANA, { atualizado_em: '2027-01-11T12:00:00Z' }));
  assertEquals([await acesso('provisionar', '09', { sistema: 'loggi' }), await acesso('provisionar', '12'), await papeis(ANA)], [false, true, ['fiscal']]);
  // Tirado antes desta versão (sem a hora do fato): vale a da gravação.
  await q(`update public.acesso_papeis set ativo = false, fato_em = null, atualizado_em = '2027-01-20T00:00:00Z' where papel = 'fiscal'`);
  assertEquals([await acesso('provisionar', '19'), await acesso('provisionar', '21')], [false, true]);
  for (const nome of [{ sistema: '#tudo' }, { perfil: '#tudo' }]) await assertRejects(() => acesso('provisionar', '25', nome), Error, 'acesso_nome_reservado');
  assertEquals((await q(`select 1 from public.acesso_papeis where ativo and '#tudo' in (sistema, papel)`)).length, 0, 'a marca nunca dá acesso');
  // O papel curinga é real: entra, sai sozinho e não leva os outros junto.
  assertEquals([await acesso('provisionar', '26', { perfil: '*' }), await acesso('revogar', '27', { perfil: '*' }), await acesso('provisionar', '25', { perfil: 'leitor' })], [true, 1, true]);
  assertEquals((await papeis(ANA)).sort(), ['fiscal', 'leitor']);
});

Deno.test('aviso que falha cinco vezes abre uma tarefa só, que fecha quando ele dá certo', async () => {
  await zerar();
  await regra('A', 'venda.fechada', 'QUEBRA', 'v:{n}');
  await quebrar('tarefas', 'insert', `new.titulo like 'QUEBRA%'`);
  await evento('venda.fechada', { n: '1', segredo: 'nao-pode-aparecer' });
  for (let i = 0; i < 3; i++) await refazer();
  assertEquals([(await erros())[0].tentativas, await titulos()], [4, []], 'antes da quinta, silêncio');
  for (let i = 0; i < 3; i++) await refazer();
  assertEquals(await titulos(), ['Tratar aviso parado: venda.fechada todo']);
  const [t] = await q(`select tipo, sistema, time_id, prioridade, responsavel_origem, prazo is not null as tem_prazo, descricao from public.tarefas`);
  assertEquals([t.tipo, t.sistema, t.time_id, t.prioridade, t.responsavel_origem, t.tem_prazo], ['aviso_parado', 'teste', 'compras', 'high', 'fila', true], 'no sistema e no time da regra, senão ninguém vê');
  assert(t.descricao.includes('criar:') && !t.descricao.includes('nao-pode-aparecer') && !t.descricao.includes('defeito'), t.descricao);
  await consertar();
  await refazer();
  await refazer();
  assertEquals(await titulos(), ['QUEBRA todo', 'Tratar aviso parado: venda.fechada done']);
  // Falha que não é de regra (cadastro): sistema das regras da casa e o time combinado na adoção.
  const [antes] = await q(`select valor from public.tarefa_config where chave = 'aviso_parado'`);
  try {
    await q(`update public.tarefa_config set valor = '{"sistema":null,"time_id":"ti"}' where chave = 'aviso_parado'`);
    await evento('colaborador.desligado', ficha(ANA, { chefe_id: 'nao-e-id', atualizado_em: '2027-01-05T12:00:00Z' }));
    for (let i = 0; i < 5; i++) await refazer();
    assertEquals((await q(`select sistema, time_id from public.tarefas where titulo like '%colaborador.desligado'`)), [{ sistema: 'teste', time_id: 'ti' }]);
  } finally {
    await q(`update public.tarefa_config set valor = $1::jsonb where chave = 'aviso_parado'`, [JSON.stringify(antes.valor)]);
  }
});

Deno.test('recontratado com o mesmo e-mail recebe o login, sem os papéis antigos, e fica registrado', async () => {
  await zerar();
  await evento('colaborador.desligado', ficha(ANA, { atualizado_em: '2027-01-05T12:00:00Z' }));
  const r = await evento('colaborador.criado', ficha(NOVA, { nome: ' ana  SOUZA ', email_corporativo: ' ANA@exemplo.invalid', atualizado_em: '2027-03-01T12:00:00Z' }));
  assertEquals(r.aplicado.login_recebido_de, ANA);
  assertEquals([(await pessoa(NOVA)).auth_user_id, (await pessoa(ANA)).auth_user_id, await papeis(NOVA)], [CONTA_ANA, null, []]);
  const [a] = await q(`select colaborador_id, origem, antes, depois from public.acesso_auditoria where acao = 'login_passou_para_ficha_nova'`);
  assertEquals([a.colaborador_id, a.origem, a.antes.colaborador_id, a.depois.colaborador_id], [null, 'evento_dp', ANA, NOVA]);
  assertEquals((await q(`select 1 from public.acesso_login_com_outra_pessoa`)).length, 0);
});

Deno.test('login em dúvida não passa sozinho: aparece na lista', async () => {
  const pendentes = async () => (await q(`select colaborador_id, login_esta_com from public.acesso_login_com_outra_pessoa`)).map((l) => [l.colaborador_id, l.login_esta_com]);
  // A dona do login continua ativa.
  await zerar();
  await evento('colaborador.criado', ficha(NOVA));
  assertEquals([(await pessoa(NOVA)).auth_user_id, (await pessoa(ANA)).auth_user_id, await pendentes()], [null, CONTA_ANA, [[NOVA, ANA]]]);
  // Outra pessoa herdou a caixa de quem saiu: a senha e a sessão são de quem saiu.
  await zerar();
  await evento('colaborador.desligado', ficha(ANA, { atualizado_em: '2027-01-05T12:00:00Z' }));
  await evento('colaborador.criado', ficha(NOVA, { nome: 'Carla Dias', atualizado_em: '2027-03-01T12:00:00Z' }));
  assertEquals([(await pessoa(NOVA)).auth_user_id, (await pessoa(ANA)).auth_user_id, await pendentes()], [null, CONTA_ANA, [[NOVA, ANA]]]);
  // O login foi trocado para outro e-mail.
  await zerar();
  await q(`update auth.users set email = 'outra@exemplo.invalid' where id = $1`, [CONTA_ANA]);
  await evento('colaborador.desligado', ficha(ANA, { atualizado_em: '2027-01-05T12:00:00Z' }));
  await evento('colaborador.criado', ficha(NOVA, { atualizado_em: '2027-03-01T12:00:00Z' }));
  assertEquals([(await pessoa(NOVA)).auth_user_id, await pendentes()], [null, [[NOVA, ANA]]]);
  assertEquals((await q(`select has_table_privilege('authenticated', 'public.acesso_login_com_outra_pessoa', 'select') as pode`))[0].pode, false);
});

Deno.test('auditoria: quem está logado não grava em nome de outra pessoa nem de robô; o sistema grava', async () => {
  await zerar();
  await q('begin');
  await q(`select set_config('request.jwt.claim.sub', $1, true)`, [CONTA_BIA]);
  await q('set local role authenticated');
  await q(`select public.acesso_auditar('tarefa', '1', 'apagou', $1, null, null, 'dp')`, [ANA]);
  await q('commit');
  await q(`select public.acesso_auditar('tarefa', '2', 'moveu', $1, null, null, 'robo')`, [ANA]);
  await q(`select public.acesso_auditar('tarefa', '3', 'moveu')`);
  assertEquals((await q(`select colaborador_id, ator_user_id, origem from public.acesso_auditoria order by id`)).map((a) => [a.colaborador_id, a.ator_user_id, a.origem]),
    [[BIA, CONTA_BIA, 'app'], [ANA, null, 'robo'], [null, null, 'app']]);
});

Deno.test('tratador do sistema que falha em parte: fica o que deu certo, o evento segue aberto e volta sozinho', async () => {
  await zerar();
  await q(`create table if not exists public.teste_venda (evento_id uuid primary key)`);
  await q(`truncate public.teste_venda`);
  const tratador = (falhas: string) => q(`create or replace function public.eventos_tratador_do_sistema(p uuid) returns jsonb language plpgsql set search_path = '' as $f$
    begin insert into public.teste_venda values (p) on conflict do nothing; return jsonb_build_object('falhas', '${falhas}'::jsonb); end $f$`);
  const receber = async (tipo: string) => {
    const id = crypto.randomUUID();
    await q(`select public.eventos_receber_identificado('dp', $1, $2, 'x', now(), '{}'::jsonb, '{}'::jsonb)`, [id, tipo]);
    return id;
  };
  const linha = async (id: string) => (await q(`select i.processado_em is not null as feito, x.erro, x.tentativas, x.resolvido_em is not null as resolvido
    from public.evento_inbox i left join public.evento_inbox_erros x using (evento_id) where i.evento_id = $1`, [id]))[0];
  const rodada = async () => (await q(`select public.eventos_reprocessar_erros() as n`))[0].n;
  try {
    await tratador('[{"efeito":"espelho","erro":"sem coluna"},{"efeito":"talkx"}]');
    const id = await receber('venda.fechada');
    assertEquals([await linha(id), (await q(`select 1 from public.teste_venda`)).length],
      [{ feito: false, erro: 'espelho: sem coluna | talkx: ?', tentativas: 1, resolvido: false }, 1]);
    assertEquals(await rodada(), 0, 'espera 5 minutos');
    const acesso = await receber('acesso.revogar');
    await q(`update public.evento_inbox_erros set ultimo_em = now() - interval '6 minutes'`);
    assertEquals([await rodada(), (await linha(id)).tentativas], [1, 2]);
    await q(`update public.evento_inbox_erros set ultimo_em = now() - interval '7 hours'`);
    await tratador('[]');
    assertEquals([await rodada(), await linha(id)], [1, { feito: true, erro: 'espelho: sem coluna | talkx: ?', tentativas: 2, resolvido: true }]);
    assertEquals((await linha(acesso)).feito, false, 'acesso.* espera gente');
    // Depois de 12 tentativas para de insistir e continua visível.
    await tratador('[{"efeito":"x","erro":"y"}]');
    const teimoso = await receber('venda.fechada');
    await q(`update public.evento_inbox_erros set tentativas = 12, ultimo_em = now() - interval '9 days' where evento_id = $1`, [teimoso]);
    assertEquals([await rodada(), (await linha(teimoso)).resolvido], [0, false]);
  } finally {
    await q(`drop function if exists public.eventos_tratador_do_sistema(uuid)`);
    await q(`drop table if exists public.teste_venda`);
  }
});

Deno.test('a rotina dos robôs, que já roda a cada minuto, refaz o que falhou', async () => {
  await zerar();
  await regra('A', 'venda.fechada', 'QUEBRA', 'v:{n}');
  await quebrar('tarefas', 'insert', `new.titulo like 'QUEBRA%'`);
  await evento('venda.fechada', { n: '1' });
  await consertar();
  const [{ r }] = await q(`select public.tarefas_robos_rodar(10, now() + interval '1 day') as r`);
  assertEquals([r.avisos_refeitos, await titulos()], [1, ['QUEBRA todo']]);
  const [{ r: vazia }] = await q(`select public.tarefas_robos_rodar(10) as r`);
  assertEquals('avisos_refeitos' in vazia, false);
});

Deno.test({ name: 'fim: fecha a conexão', fn: async () => { await consertar(); await db.end(); }, sanitizeResources: false, sanitizeOps: false });
