/**
 * 0.23.0 (E274): as 31 regras de tarefa do manual, com os prazos aprovados pelo dono,
 * carregadas DESLIGADAS e provadas uma a uma: o aviso do contrato gera a tarefa certa,
 * no sistema certo, com o prazo certo, e o aviso que fecha fecha só a tarefa dele.
 *
 * Os avisos são montados a partir dos contratos registrados e passam pelo validador:
 * regra que dependesse de campo fora do contrato reprovaria aqui.
 *
 * Nunca aponte PROMO_TAREFAS_TESTE_DB para um banco de verdade: os testes apagam as tabelas.
 */
import pg from 'npm:pg@8.13.1';
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { registroDo, validarContrato } from '../_shared/promo-tarefas/contrato.ts';
import { ESQUEMAS } from '../_shared/promo-tarefas/contratos.gerado.ts';

const URL_DB = Deno.env.get('PROMO_TAREFAS_TESTE_DB');
if (!URL_DB || !/127\.0\.0\.1|localhost/.test(URL_DB)) {
  throw new Error('PROMO_TAREFAS_TESTE_DB precisa apontar para o Postgres descartável local (scripts/testar-banco.sh)');
}
const db = new pg.Client({ connectionString: URL_DB });
await db.connect();
const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows as T[];

interface Semente {
  regra: number; chave_regra: string; sistema: string; nome: string; evento: string; tipo: string; titulo_modelo: string; descricao_modelo?: string;
  chave_negocio: string; conclusao: string; evento_conclusao?: string; condicao_conclusao?: Record<string, unknown>; condicao?: unknown; quadro: string;
  responsavel: Record<string, string>; sla_horas_uteis?: number; prazo_dias_uteis?: number; prazo_horas_corridas?: number;
  prazo_campo?: string; para_cada?: string; antes_de_ligar?: string;
}
const SEMENTE = (await q<{ s: Semente }>(`select s from public.tarefas_regras_semente() as s`)).map((x) => x.s);

const REPOSITORIO: Record<string, string> = {
  champions: 'Promo_Champions_V2.1', finance: 'Promo_Finance_V2', supply: 'Promo_Supply_V2', design: 'Promo_Design_V2',
  loggi: 'Loggi_Flow_V2', estoki: 'Estoki_V2', fast: 'Fast_Gravacoes_V2',
};
const SISTEMAS = Object.keys(REPOSITORIO);

async function zerar() {
  await q(`truncate public.tarefa_eventos, public.tarefa_checklist, public.tarefa_papeis_vagos, public.tarefas, public.regras_tarefa,
                    public.tarefa_colunas, public.tarefa_quadros, public.tarefa_inbox, public.acesso_usuario, public.acesso_papeis,
                    public.tarefa_carteira, public.tarefa_ferias, public.tarefa_feriados, public.tarefa_rodizio_posicao restart identity cascade`);
  // Um feriado qualquer, para a régua de horas úteis ter o que pular.
  await q(`insert into public.tarefa_feriados (data, nome, origem) values ('2027-12-25', 'Natal', 'nacional')`);
}

// ---------------------------------------------------------------------------- aviso a partir do contrato
type Esquema = Record<string, any>;
const VENDEDOR = '00000000-0000-4000-8000-0000000000aa';
/** Valor de exemplo de CADA campo do contrato, com o nome do campo dentro: dá para ver no título de onde veio. */
function valor(e: Esquema, nome: string): unknown {
  if (Array.isArray(e.enum)) return e.enum[0];
  const tipo = ([] as string[]).concat(e.type).find((t) => t !== 'null');
  if (tipo === 'object') return Object.fromEntries(Object.entries(e.properties as Record<string, Esquema>).map(([n, s]) => [n, valor(s, n)]));
  if (tipo === 'array') return Array.from({ length: Math.max(e.minItems ?? 1, 1) }, () => valor(e.items ?? { type: 'string' }, nome));
  if (tipo === 'integer') return Math.max(e.minimum ?? 1, 1);
  if (tipo === 'number') return 7;
  if (tipo === 'boolean') return true;
  if (e.format === 'uuid' || nome === 'dp_colaborador_id') return VENDEDOR;
  if (e.format === 'date-time') return '2027-01-11T13:00:00Z';
  if (e.format === 'date') return '2027-03-10';
  return `<${nome}>`.padEnd(e.minLength ?? 1, '.');
}
function aviso(tipo: string, ajuste: { ids?: Record<string, unknown>; dados?: Record<string, unknown> } = {}) {
  const versao = registroDo(tipo, 2) ? 2 : 1;
  const e = ESQUEMAS[`${tipo}@${versao}`] as Esquema;
  const corpo = valor(e, tipo) as { ids: Record<string, unknown>; dados: Record<string, unknown> };
  const final = { ids: { ...corpo.ids, ...ajuste.ids }, dados: { ...corpo.dados, ...ajuste.dados } };
  assertEquals(validarContrato(tipo, versao, final).erros, [], `${tipo}@${versao}`);
  return { ...final.ids, ...final.dados } as Record<string, unknown>;
}
async function chega(tipo: string, dados: Record<string, unknown>) {
  return (await q<{ r: { criadas: string[]; concluidas: string[]; sem_tratador?: boolean; avisos?: unknown[] } }>(
    `select public.tarefas_processar_evento(gen_random_uuid(), $1, 'teste', $2::jsonb) as r`, [tipo, JSON.stringify(dados)]))[0].r;
}

/** O que cada regra exige do aviso para disparar (o contrato aceita os dois lados). */
const AJUSTE: Record<string, { ids?: Record<string, unknown>; dados?: Record<string, unknown> }> = {
  'R-06b': { dados: { situacao: 'revisado' } },
  'R-07': { dados: { tipo: 'desconto' } },
  'R-08': { ids: { champions_cadencia_id: undefined } },
  'R-10': { dados: { decisao: 'reprovado' } },
  'R-17': { dados: { execucao: 'externa' } },
};
const FINANCE_JA_TEM = (s: Semente) => s.regra === 1 || s.regra === 24;   // usa o contexto que só o Finance calcula (testado abaixo)

// ---------------------------------------------------------------------------- catálogo
Deno.test('as 31 regras do manual e a do frete (R-32) estão cobertas, e o prazo de cada uma é o aprovado', () => {
  const regras = [...new Set(SEMENTE.map((s) => s.regra))].sort((a, b) => a - b);
  assertEquals(regras, Array.from({ length: 32 }, (_, i) => i + 1));
  const prazo = (s: Semente) =>
    [s.prazo_campo, s.sla_horas_uteis && `${s.sla_horas_uteis}h úteis`,
      s.prazo_dias_uteis !== undefined && (s.prazo_dias_uteis === 0 ? 'mesmo dia útil' : `${s.prazo_dias_uteis} dia útil`),
      s.prazo_horas_corridas && `${s.prazo_horas_corridas}h corridas`].filter(Boolean).join(' ou ');
  assertEquals(Object.fromEntries(SEMENTE.map((s) => [s.chave_regra, prazo(s)])), {
    'R-01a': 'vencimento', 'R-01b': 'vencimento', 'R-01c': 'vencimento', 'R-01d': 'vencimento', 'R-24a': 'vencimento', 'R-24b': 'vencimento',
    'R-02': '4h úteis', 'R-03': 'prazo_em ou 1h úteis', 'R-04': 'prazo_em ou 1h úteis', 'R-05': '8h úteis', 'R-06a': '2h úteis', 'R-06b': '4h úteis',
    'R-07': '2h úteis', 'R-08': '4h úteis', 'R-09': '2h úteis', 'R-10': '4h úteis', 'R-11': 'mesmo dia útil', 'R-12': '4h úteis',
    'R-13': '1 dia útil', 'R-14': '1 dia útil', 'R-15': 'mesmo dia útil', 'R-16': '8h úteis', 'R-17': 'mesmo dia útil', 'R-18': '4h úteis',
    'R-19a': '4h úteis', 'R-19b': '4h úteis', 'R-19c': '4h úteis', 'R-20': '4h úteis', 'R-21': '4h úteis', 'R-22': '4h úteis',
    'R-23': '8h úteis', 'R-25': '1 dia útil', 'R-26': '8h úteis', 'R-27a': '24h úteis', 'R-27b': '24h úteis',
    'R-28': 'mesmo dia útil', 'R-29a': 'despacho_limite ou 24h úteis', 'R-29b': 'despacho_limite ou 24h úteis',
    'R-30a': '3h úteis', 'R-30b': '1 dia útil', 'R-31': 'vencimento', 'R-32': '1 dia útil',
  });
});

Deno.test('todo aviso de regra tem contrato, e o registro manda esse aviso para o sistema dono da tarefa', () => {
  for (const s of SEMENTE) {
    const versoes = [1, 2].map((v) => registroDo(s.evento, v)).filter((x) => x);
    assert(versoes.length > 0, `${s.chave_regra}: ${s.evento} sem contrato`);
    assert(versoes.some((r) => r!.destinos.some((d) => d.includes(REPOSITORIO[s.sistema]))),
      `${s.chave_regra}: ${s.evento} não vai para ${REPOSITORIO[s.sistema]}`);
    if (s.evento_conclusao) assert(registroDo(s.evento_conclusao) ?? registroDo(s.evento_conclusao, 2), `${s.chave_regra}: ${s.evento_conclusao}`);
    // Aviso (que abre ou que fecha) publicado pelo próprio dono da tarefa precisa de destino
    // para a tarefas-inbox dele mesmo: a semente tem de dizer. A R-01 já está resolvida no Finance.
    const seu = (t?: string) => !!t && (registroDo(t) ?? registroDo(t, 2))!.dono.includes(REPOSITORIO[s.sistema]);
    if (!FINANCE_JA_TEM(s) && (seu(s.evento) || seu(s.evento_conclusao))) {
      assert(s.antes_de_ligar?.includes('tarefas-inbox'), `${s.chave_regra}: falta dizer que o destino é ele mesmo`);
    }
  }
});

// ---------------------------------------------------------------------------- carregar
Deno.test('semear grava tudo desligado, não duplica, e aviso nenhum gera tarefa até alguém ligar', async () => {
  await zerar();
  for (const sistema of SISTEMAS) {
    const [{ r }] = await q<{ r: Record<string, string[]> }>(`select public.tarefas_regras_semear($1) as r`, [sistema]);
    assertEquals(r.criadas_desligadas, SEMENTE.filter((s) => s.sistema === sistema).map((s) => s.chave_regra));
    const [{ r: de_novo }] = await q<{ r: Record<string, string[]> }>(`select public.tarefas_regras_semear($1) as r`, [sistema]);
    assertEquals([de_novo.criadas_desligadas, de_novo.ja_existiam], [[], r.criadas_desligadas]);
  }
  assertEquals(await q(`select count(*)::int as n, count(*) filter (where ativa)::int as ligadas from public.regras_tarefa`), [{ n: 42, ligadas: 0 }]);
  const r = await chega('compra.coleta_autorizada', aviso('compra.coleta_autorizada'));
  assertEquals([r.criadas, r.sem_tratador], [[], true]);
  await assertRejects(() => q(`select public.tarefas_regras_semear('zapp')`), Error, 'sistema_sem_regra_na_semente');
  await assertRejects(() => q(`select public.tarefas_regras_ligar('supply', '{}')`), Error, 'chaves_obrigatorias');
});

Deno.test('semear respeita o que o sistema já tem: regra escrita à mão é pulada, quadro e time vêm do quadro real', async () => {
  await zerar();
  // Como está no Supply (20261222120000): sem chave_regra; a R-16 ouve pedido.criado.
  const [{ id: quadro }] = await q<{ id: string }>(
    `insert into public.tarefa_quadros (sistema, time_id, nome, slug) values ('supply', 'dp-compras', 'Compras', 'compras') returning id`);
  await q(`insert into public.tarefa_colunas (quadro_id, nome, status, posicao) values ($1, 'Backlog', 'backlog', 0), ($1, 'A fazer', 'todo', 1)`, [quadro]);
  for (const [nome, evento] of [['R-02 Enviar comprovante ao fornecedor pelo Zapp', 'pagamento.efetuado'], ['R-16 Cotar e comprar item do pedido', 'pedido.criado'],
    ['R-17 Liberar compra do fabricado', 'os.fechada'], ['R-22 Comunicar OCF ao fornecedor', 'ocorrencia.aberta']]) {
    await q(`insert into public.regras_tarefa (sistema, nome, evento, tipo, titulo_modelo, time_id) values ('supply', $1, $2, 't', 't', 'compras')`, [nome, evento]);
  }
  const [{ r }] = await q<{ r: Record<string, string[]> }>(`select public.tarefas_regras_semear('Supply') as r`);
  assertEquals([r.criadas_desligadas, r.ja_existiam, r.sem_quadro], [['R-16'], ['R-02', 'R-17', 'R-22'], []]);
  const [nova] = await q(`select r.evento, r.time_id, r.ativa, c.nome as coluna from public.regras_tarefa r
                            join public.tarefa_colunas c on c.id = r.coluna_id where r.chave_regra = 'R-16'`);
  assertEquals(nova, { evento: 'pedido.formalizado', time_id: 'dp-compras', ativa: false, coluna: 'A fazer' });
});

// ---------------------------------------------------------------------------- cada regra, com o aviso do contrato
Deno.test('cada regra ligada: o aviso do contrato cria a tarefa do sistema, com título completo, e no prazo aprovado', async () => {
  const esperado = async (s: Semente, criada: string) => {
    if (s.prazo_campo === 'prazo_em') return `timestamptz '2027-01-11T13:00:00Z'`;   // a hora que veio no aviso vence a 1 hora útil
    if (s.prazo_campo === 'despacho_limite' || s.prazo_campo === 'vencimento') return `timestamptz '2027-03-10 18:00-03'`;
    if (s.sla_horas_uteis) return `public.tarefas_prazo_horas_uteis('${criada}', ${s.sla_horas_uteis})`;
    if (s.prazo_horas_corridas) return `(timestamptz '${criada}' + interval '${s.prazo_horas_corridas} hours')`;
    // N dias úteis até as 18:00, pela função pública de dias úteis do kit.
    return `((public.tarefas_somar_dias_uteis(public.tarefas_proximo_dia_util((timestamptz '${criada}' at time zone 'America/Sao_Paulo')::date
      + case when (timestamptz '${criada}' at time zone 'America/Sao_Paulo')::time >= '18:00' then 1 else 0 end, '{}'), ${s.prazo_dias_uteis}, '{}') + time '18:00') at time zone 'America/Sao_Paulo')`;
  };
  for (const s of SEMENTE.filter((x) => !FINANCE_JA_TEM(x))) {
    await zerar();
    await q(`select public.tarefas_regras_semear($1)`, [s.sistema]);
    assertEquals((await q(`select public.tarefas_regras_ligar($1, array[$2]) as n`, [s.sistema, s.chave_regra]))[0].n, 1);
    const dados = aviso(s.evento, AJUSTE[s.chave_regra]);
    const r = await chega(s.evento, dados);
    assertEquals(r.criadas.length, 1, `${s.chave_regra}: ${JSON.stringify(r)}`);
    const [t] = await q<Record<string, any>>(
      `select sistema, tipo, titulo, descricao, status, responsavel_origem, responsavel_id, created_at::text as criada from public.tarefas where id = $1`, [r.criadas[0]]);
    assertEquals([t.sistema, t.tipo, t.status], [s.sistema, s.tipo, 'todo'], s.chave_regra);
    // Marcador sem campo no contrato viraria buraco no título ou na descrição.
    for (const [onde, modelo] of [['titulo', s.titulo_modelo], ['descricao', s.descricao_modelo ?? '']]) {
      for (const [, campo] of String(modelo).matchAll(/\{([\w.]+)\}/g)) {
        const v = campo.split('.').reduce((o: any, k) => o?.[k], s.para_cada ? { ...dados, item: (dados[s.para_cada] as unknown[])[0] } : dados);
        assert(v !== undefined && v !== null, `${s.chave_regra}: {${campo}} do ${onde} não está no contrato de ${s.evento}`);
      }
    }
    if (s.responsavel.tipo === 'campo' && s.responsavel.campo === 'dp_colaborador_id') assertEquals(t.responsavel_id, VENDEDOR, s.chave_regra);
    const [{ certo, prazo }] = await q<{ certo: boolean; prazo: string }>(
      `select abs(extract(epoch from (prazo - ${await esperado(s, t.criada)}))) < 2 as certo, prazo::text as prazo from public.tarefas where id = $1`, [r.criadas[0]]);
    assert(certo, `${s.chave_regra}: prazo ${prazo}`);
    // O mesmo fato de novo não abre outra.
    assertEquals((await chega(s.evento, dados)).criadas, [], s.chave_regra);
    // Nenhuma outra regra do sistema abriu tarefa junto (todas desligadas).
    assertEquals((await q(`select count(*)::int as n from public.tarefas where tipo <> 'papel_vago'`))[0].n, 1, s.chave_regra);
  }
});

Deno.test('cada regra com aviso de fechamento: o aviso certo fecha, o de outra decisão não', async () => {
  for (const s of SEMENTE.filter((x) => x.evento_conclusao && !FINANCE_JA_TEM(x))) {
    await zerar();
    await q(`select public.tarefas_regras_semear($1)`, [s.sistema]);
    await q(`select public.tarefas_regras_ligar($1, array[$2])`, [s.sistema, s.chave_regra]);
    const [id] = (await chega(s.evento, aviso(s.evento, AJUSTE[s.chave_regra]))).criadas;
    // `algum` (R-03) fecha com qualquer um dos valores: aqui vale o primeiro, e o "outro" não pode ser nenhum deles.
    const crua = s.condicao_conclusao as { campo: string; valor: unknown } | { algum: Array<{ campo: string; valor: unknown }> } | undefined;
    const alternativas = !crua ? [] : 'algum' in crua ? crua.algum : [crua];
    const cond = alternativas[0];
    if (cond) {
      const esquema = ((ESQUEMAS[`${s.evento_conclusao}@1`] as Esquema).properties.dados.properties as Record<string, Esquema>)[cond.campo];
      const outro = esquema.enum ? esquema.enum.find((v: unknown) => !alternativas.some((a) => a.valor === v)) : !cond.valor;
      const r = await chega(s.evento_conclusao!, aviso(s.evento_conclusao!, { dados: { [cond.campo]: outro } }));
      assertEquals(r.concluidas, [], `${s.chave_regra}: fechou com ${cond.campo} = ${outro}`);
    }
    const r = await chega(s.evento_conclusao!, aviso(s.evento_conclusao!, cond ? { dados: { [cond.campo]: cond.valor } } : {}));
    assertEquals(r.concluidas, [id], `${s.chave_regra}: ${s.evento_conclusao} não fechou (${JSON.stringify(r)})`);
  }
});

// ---------------------------------------------------------------------------- casos que decidem dinheiro e retrabalho
const parcela = (n: number, valor_alcada: number, liberada: boolean, gatilho = 'entrada') => aviso('conta_pagar.criada', {
  ids: { supply_pedido_compra_id: VENDEDOR },
  dados: { parcela: n, total_parcelas: 9, valor: 100, valor_alcada, liberada, gatilho, fornecedor: 'Fornecedor', oc: '10', vencimento: '2027-03-10T21:00:00Z' },
});
const regrasDas = async (ids: string[]) => (await q(
  `select g.chave_regra from public.tarefas t join public.regras_tarefa g on g.id = t.regra_id where t.id = any($1)`, [ids])).map((x) => x.chave_regra);

Deno.test('R-01 e R-24 no contexto do Finance: alçada, saldo do fabricado em tarefa própria e nunca duas para a mesma parcela', async () => {
  await zerar();
  await q(`select public.tarefas_regras_semear('finance')`);
  await q(`select public.tarefas_regras_ligar('finance', array['R-01a','R-01b','R-01c','R-01d','R-24a','R-24b'])`);
  const nome = async (p: Record<string, unknown>) => regrasDas((await chega('conta_pagar.criada', p)).criadas);
  assertEquals(await nome(parcela(1, 5000, true)), ['R-01a']);
  assertEquals(await nome(parcela(2, 5000.01, true)), ['R-01b']);
  assertEquals(await nome(parcela(3, 5000, false)), ['R-01c']);
  assertEquals(await nome(parcela(4, 9000, false)), ['R-01d']);
  assertEquals(await nome(parcela(5, 5000, false, 'triagem_aprovada')), ['R-24a']);
  assertEquals(await nome(parcela(6, 9000, false, 'triagem_aprovada')), ['R-24b']);
  assertEquals(await nome(parcela(7, 5000, true, 'triagem_aprovada')), ['R-01a']);     // já liberada: vai direto para pagar
  assertEquals(await nome(parcela(5, 5000, false, 'triagem_aprovada')), []);           // o mesmo fato de novo
  const [t] = await q(`select titulo, (prazo = timestamptz '2027-03-10 18:00-03') as no_vencimento from public.tarefas
                         where chave_idempotencia like '%:parcela:5'`);
  assertEquals(t, { titulo: 'Pagar saldo do fabricado — OC 10, parcela 5 de 9', no_vencimento: true });
  const pago = await chega('pagamento.efetuado', { supply_pedido_compra_id: VENDEDOR, parcela: 5, parcela_numero: 5 });
  assertEquals(await regrasDas(pago.concluidas), ['R-24a']);
});

Deno.test('R-24 é pulada onde a R-01 aguardando gatilho já pega o saldo (escrita à mão ou semeada na versão anterior)', async () => {
  for (const chave of [null, 'R-01c']) {
    await zerar();
    await q(`insert into public.regras_tarefa (sistema, chave_regra, nome, evento, tipo, titulo_modelo, time_id)
             values ('finance', $1, 'R-01 Pagar fornecedor (aguardando gatilho, até R$ 5.000)', 'conta_pagar.criada', 't', 't', 'financeiro')`, [chave]);
    const [{ r }] = await q<{ r: Record<string, string[]> }>(`select public.tarefas_regras_semear('finance') as r`);
    assertEquals(r.criadas_desligadas.filter((c) => c.startsWith('R-24')), [], String(chave));
    assertEquals(r.ja_existiam.filter((c) => c.startsWith('R-24')), ['R-24a', 'R-24b'], String(chave));
  }
});

// ---------------------------------------------------------------------------- casos da ordem de serviço
Deno.test('aviso sem o campo que decide a alçada não abre tarefa errada', async () => {
  await zerar();
  await q(`select public.tarefas_regras_semear('finance')`);
  await q(`select public.tarefas_regras_ligar('finance', array['R-01a','R-01b','R-01c','R-01d','R-24a','R-24b'])`);
  const { valor_alcada: _sem, ...incompleto } = parcela(1, 5000, false, 'triagem_aprovada');
  assertEquals((await chega('conta_pagar.criada', incompleto)).criadas, []);
  assertEquals(await q(`select count(*)::int as n from public.tarefas where tipo <> 'papel_vago'`), [{ n: 0 }]);
});

Deno.test('sistema sem regra na semente: leitura vazia, carga recusada com nome e nada gravado', async () => {
  await zerar();
  for (const sistema of ['gifts', 'zapp']) {
    assertEquals(await q(`select * from public.tarefas_regras_semente($1)`, [sistema]), []);
    await assertRejects(() => q(`select public.tarefas_regras_semear($1)`, [sistema]), Error, 'sistema_sem_regra_na_semente');
  }
  assertEquals(await q(`select count(*)::int as n from public.regras_tarefa`), [{ n: 0 }]);
});

Deno.test('anon e authenticated não leem, não semeiam e não ligam a semente', async () => {
  for (const papel of ['anon', 'authenticated']) {
    for (const sql of [`select public.tarefas_regras_semente('supply')`, `select public.tarefas_regras_semear('supply')`,
      `select public.tarefas_regras_ligar('supply', array['R-20'])`]) {
      await q('begin');
      await q(`set local role ${papel}`);
      await assertRejects(() => q(sql), Error, 'permission denied', `${papel}: ${sql}`);
      await q('rollback');
    }
  }
});

Deno.test('duas sessões ao mesmo tempo: semear não duplica regra e o mesmo aviso abre uma tarefa só', async () => {
  await zerar();
  const outra = new pg.Client({ connectionString: URL_DB });
  await outra.connect();
  try {
    const semear = `select public.tarefas_regras_semear('loggi')`;
    await Promise.all([db.query(semear), outra.query(semear)]);
    assertEquals(await q(`select count(*)::int as n, count(distinct chave_regra)::int as d from public.regras_tarefa`),
      [{ n: SEMENTE.filter((s) => s.sistema === 'loggi').length, d: SEMENTE.filter((s) => s.sistema === 'loggi').length }]);
    await q(`select public.tarefas_regras_ligar('loggi', array['R-20'])`);
    const emitir = `select public.tarefas_processar_evento(gen_random_uuid(), 'compra.coleta_autorizada', 'teste', $1::jsonb)`;
    const dados = [JSON.stringify(aviso('compra.coleta_autorizada'))];
    await Promise.all([db.query(emitir, dados), outra.query(emitir, dados)]);
    assertEquals(await q(`select count(*)::int as n from public.tarefas where tipo <> 'papel_vago'`), [{ n: 1 }]);
  } finally {
    await outra.end();
  }
});

Deno.test('4 horas úteis pedidas às 17h vencem às 11h do dia útil seguinte', async () => {
  await zerar();
  assertEquals(await q(`select to_char(public.tarefas_prazo_horas_uteis('2027-01-13 17:00-03', 4) at time zone 'America/Sao_Paulo', 'DD HH24:MI') as p`),
    [{ p: '14 11:00' }]);
});

Deno.test('R-16: um pedido com três itens vira uma tarefa por item liso; o fabricado espera a O.S.; v1 sem itens avisa em vez de calar', async () => {
  await zerar();
  await q(`select public.tarefas_regras_semear('supply')`);
  await q(`select public.tarefas_regras_ligar('supply', array['R-16'])`);
  const base = aviso('pedido.formalizado');
  const item = (n: number, fornecimento: string) => ({ ...(base.itens as Record<string, unknown>[])[0], champions_item_id: `i${n}`, nome: `Item ${n}`, fornecimento });
  const pedido = { ...base, numero: 'C1-597', itens: [item(1, 'liso'), item(2, 'fabricado'), item(3, 'liso')] };
  assertEquals((await chega('pedido.formalizado', pedido)).criadas.length, 2);
  assertEquals((await q(`select titulo from public.tarefas order by 1`)).map((x) => x.titulo),
    ['Cotar e comprar Item 1 (pedido C1-597)', 'Cotar e comprar Item 3 (pedido C1-597)']);
  assertEquals((await chega('pedido.formalizado', pedido)).criadas, []);
  const { itens: _sem, ...v1 } = { ...base, champions_pedido_id: 'outro' } as Record<string, unknown>;
  const r = await chega('pedido.formalizado', v1);
  assertEquals([r.criadas, (r.avisos as Array<{ motivo: string; campo: string }>).map((a) => [a.motivo, a.campo])], [[], [['lista_ausente', 'itens']]]);
});

Deno.test('R-28: a nota fecha só a remessa dela, e ninguém fecha à mão', async () => {
  await zerar();
  await q(`select public.tarefas_regras_semear('finance')`);
  await q(`select public.tarefas_regras_ligar('finance', array['R-28'])`);
  const [um] = (await chega('pedido.completo', aviso('pedido.completo', { dados: { remessa_id: '1' } }))).criadas;
  const [dois] = (await chega('pedido.completo', aviso('pedido.completo', { dados: { remessa_id: '2' } }))).criadas;
  assert(um && dois);
  await assertRejects(() => q(`update public.tarefas set status = 'done', resultado = 'feito' where id = $1`, [um]), Error, 'evento');
  assertEquals((await chega('nf.autorizada', aviso('nf.autorizada', { dados: { remessa_id: '1' } }))).concluidas, [um]);
});

Deno.test('prazo: mesmo dia útil, um dia útil, véspera de fim de semana, feriado e depois das 18:00', async () => {
  await zerar();
  await q(`insert into public.tarefa_feriados (data, nome, origem) values ('2027-01-25', 'Aniversário de São Paulo', 'municipal')`);
  const prazo = async (dias: number, agora: string) =>
    (await q<{ p: string }>(
      `select to_char(public.tarefas_prazo_da_regra(r, '{}', $2::timestamptz) at time zone 'America/Sao_Paulo', 'YYYY-MM-DD HH24:MI') as p
         from (select (jsonb_populate_record(null::public.regras_tarefa, jsonb_build_object('prazo_dias_uteis', $1::int))).*) r0,
              lateral (select r0::public.regras_tarefa as r) x`, [dias, agora]))[0].p;
  assertEquals(await prazo(0, '2027-01-13 10:00-03'), '2027-01-13 18:00');
  assertEquals(await prazo(1, '2027-01-13 10:00-03'), '2027-01-14 18:00');
  assertEquals(await prazo(0, '2027-01-13 18:30-03'), '2027-01-14 18:00');
  assertEquals(await prazo(0, '2027-01-16 09:00-03'), '2027-01-18 18:00');           // sábado
  assertEquals(await prazo(1, '2027-01-22 10:00-03'), '2027-01-26 18:00');           // sexta, segunda feriado
});

Deno.test('regra sem os campos novos segue igual, e a tela antiga não apaga o que a semente trouxe', async () => {
  await zerar();
  await q(`select public.tarefas_regras_semear('design')`);
  const [antes] = await q<Record<string, any>>(`select * from public.regras_tarefa where chave_regra = 'R-06a'`);
  // A tela da 0.22.0 devolve a regra sem conhecer prazo_dias_uteis, para_cada e condicao_conclusao.
  const { prazo_dias_uteis: _a, prazo_horas_corridas: _b, para_cada: _c, condicao_conclusao: _d, criado_em: _e, atualizado_em: _f, ...tela } = antes;
  await q('begin');
  await q(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
  // tarefas_pode_configurar é da tela; aqui só interessa o que a gravação preserva.
  await q(`create or replace function public.tarefas_pode_configurar(p_time_id text) returns boolean language sql as 'select true'`);
  const [{ r }] = await q<{ r: { ok: boolean; error?: string } }>(`select public.tarefas_regra_salvar($1::jsonb) as r`, [JSON.stringify({ ...tela, sla_horas_uteis: 3 })]);
  const [depois] = await q<Record<string, any>>(`select * from public.regras_tarefa where chave_regra = 'R-06a'`);
  await q('rollback');
  assertEquals(r.ok, true, r.error);
  assertEquals([Number(depois.sla_horas_uteis), depois.condicao_conclusao, depois.evento_conclusao], [3, antes.condicao_conclusao, 'layout.entregue']);
});

Deno.test('regra por item sem chave de negócio é recusada: só a primeira tarefa nasceria', async () => {
  await zerar();
  await assertRejects(() => q(`insert into public.regras_tarefa (sistema, nome, evento, tipo, titulo_modelo, time_id, para_cada)
    values ('supply', 'x', 'pedido.formalizado', 't', 't', 'compras', 'itens')`), Error, 'regras_tarefa_para_cada_check');
});

Deno.test({ name: 'fim: fecha a conexão', fn: async () => { await zerar(); await db.end(); }, sanitizeResources: false, sanitizeOps: false });
