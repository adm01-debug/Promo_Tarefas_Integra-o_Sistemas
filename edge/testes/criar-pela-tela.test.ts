/**
 * Criar tarefa pela tela (botão "+") com a fonte `tarefas`: o INSERT que
 * `src/adapters/supabaseTarefas.ts` faz, como `authenticated`, contra o Postgres
 * DESCARTÁVEL que `scripts/testar-banco.sh` sobe (sql/*.sql aplicado 2×).
 *
 * Antes da 0.17.1 o adapter mandava `chave_idempotencia`, o banco não dava GRANT
 * nessa coluna e a policy exigia que ela viesse nula: o "+" falhava sempre.
 * Agora a chave da tela vive no espaço `tela:<criado_por_id>:` e a chave de
 * regra (`<regra_id>:<chave de negócio>`) continua fora do alcance do app.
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

const EU = { col: '00000000-0000-4000-8000-0000000007a1', auth: '10000000-0000-4000-8000-0000000007a1' };
const OUTRO = { col: '00000000-0000-4000-8000-0000000007b1', auth: '10000000-0000-4000-8000-0000000007b1' };

async function zerar() {
  await db.query(`truncate public.tarefa_eventos, public.tarefa_checklist, public.tarefa_comentarios,
                           public.tarefa_anexos, public.tarefas, public.acesso_usuario restart identity cascade`);
  await db.query(
    `insert into public.acesso_usuario (colaborador_id, auth_user_id, email, ativo, departamento_id)
     values ($1, $2, 'eu@promo', true, 'financeiro'), ($3, $4, 'outro@promo', true, 'financeiro')`,
    [EU.col, EU.auth, OUTRO.col, OUTRO.auth],
  );
}

/** O INSERT da tela, com as mesmas colunas de `criarFonteTarefas().inserir`. */
async function inserirPelaTela(chave: string | null): Promise<{ ok: boolean; code?: string }> {
  await db.query('begin');
  try {
    await db.query('set local role authenticated');
    await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [EU.auth]);
    await db.query(
      `insert into public.tarefas (sistema, titulo, descricao, criado_por_id, responsavel_id, prioridade,
                                   status, posicao, prazo, lembrar_em, motivo_espera, chave_idempotencia)
       values ('finance', 'Tarefa do +', null, $1, $1, 'medium', 'backlog', 0, null, null, null, $2)
       returning id`,
      [EU.col, chave],
    );
    await db.query('commit');
    return { ok: true };
  } catch (e) {
    await db.query('rollback');
    return { ok: false, code: (e as { code?: string }).code };
  }
}

Deno.test('tela: "+" cria a tarefa com a chave do clique e o duplo envio vira 23505 (idempotente)', async () => {
  await zerar();
  const chave = `tela:${EU.col}:clique-1`;
  assertEquals(await inserirPelaTela(chave), { ok: true });
  // O adapter trata 23505 como "já existe" e devolve null: nada duplica.
  assertEquals(await inserirPelaTela(chave), { ok: false, code: '23505' });
  const r = await db.query(`select count(*)::int as n from public.tarefas where chave_idempotencia = $1`, [chave]);
  assertEquals(r.rows[0].n, 1);
});

Deno.test('tela: sem chave também cria (chamador antigo)', async () => {
  await zerar();
  assertEquals(await inserirPelaTela(null), { ok: true });
});

Deno.test('tela: chave fora do espaço tela:<eu>: é recusada (42501), inclusive a de regra', async () => {
  await zerar();
  // crua, sem prefixo
  assertEquals(await inserirPelaTela('clique-1'), { ok: false, code: '42501' });
  // no formato da chave de regra: ocupar essa chave calaria a regra (on conflict do nothing)
  assertEquals(await inserirPelaTela('9e1c0c7e-0000-4000-8000-000000000000:compra:1:parcela:1'), { ok: false, code: '42501' });
  // no espaço de outro colaborador
  assertEquals(await inserirPelaTela(`tela:${OUTRO.col}:clique-1`), { ok: false, code: '42501' });
});

Deno.test({
  name: 'fecha a conexão',
  fn: async () => { await db.end(); },
  sanitizeResources: false,
  sanitizeOps: false,
});
