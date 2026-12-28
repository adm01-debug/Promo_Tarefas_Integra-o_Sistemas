import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { conferir, publica } from './check-publicador.mjs';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const REGISTRO = JSON.parse(fs.readFileSync(path.join(AQUI, '../contratos/registro.json'), 'utf8'));
const sql = (texto, caminho = 'supabase/migrations/20270101000000_x.sql') => [{ caminho, texto }];
const PUBLICA_LEAD = sql(`create function f() returns void language plpgsql as $$ begin
  -- avisa o vendedor
  perform public.eventos_publicar(
    'lead.atribuido', 'x', '{}'::jsonb, '{}'::jsonb, 'lead:1:atribuicao:2');
end $$;`);

test('os avisos de lead têm um publicador só no registro, e é o combinado', () => {
  const unicos = Object.fromEntries(REGISTRO.eventos.filter((e) => e.publicador_unico).map((e) => [e.tipo, e.publicador_unico]));
  assert.deepEqual(unicos, { 'lead.fila.alterada': 'Singu_V2', 'lead.atribuido': 'Singu_V2', 'lead.repassado': 'Promo_Champions_V2.1' });
});

test('Singu e Champions publicando lead.atribuido: reprova; só o Singu: passa; só o Champions: reprova', () => {
  assert.deepEqual(conferir(REGISTRO, { 'Singu_V2': PUBLICA_LEAD, 'Promo_Champions_V2.1': PUBLICA_LEAD }), [
    'dois_publicadores lead.atribuido: Promo_Champions_V2.1, Singu_V2',
    'publicador_errado lead.atribuido: Promo_Champions_V2.1 (o dono é Singu_V2)',
  ]);
  assert.deepEqual(conferir(REGISTRO, { 'Singu_V2': PUBLICA_LEAD, 'Promo_Champions_V2.1': [] }), []);
  assert.deepEqual(conferir(REGISTRO, { 'Singu_V2': [], 'Promo_Champions_V2.1': PUBLICA_LEAD }), [
    'publicador_errado lead.atribuido: Promo_Champions_V2.1 (o dono é Singu_V2)',
  ]);
  assert.deepEqual(conferir(REGISTRO, { 'Singu_V2': [], 'Promo_Champions_V2.1': [] }), []);
});

test('reconhece as formas de publicar, e não confunde com quem só recebe, cita ou comenta', () => {
  for (const texto of [
    `select public.eventos_publicar(p_tipo => 'lead.atribuido', p_origem => 'x')`,
    `insert into public.outbox (evento_id, tipo) values (gen_random_uuid(), 'lead.atribuido')`,
    `insert into public.contratos_produzidos (tipo, versao, dono) values ('pedido.criado', 1, 'x'), ('lead.atribuido', 1, 'x')`,
    `await publicarEvento(cliente, "lead.atribuido", dados)`,
  ]) assert.equal(publica(texto, 'lead.atribuido'), true, texto);
  for (const texto of [
    `if p_tipo = 'lead.atribuido' then return 1; end if; perform public.eventos_publicar('pedido.criado', 'x')`,
    `-- perform public.eventos_publicar('lead.atribuido', 'x')`,
    `/* eventos_publicar('lead.atribuido') */ select 1`,
    `insert into public.regras_tarefa (evento) values ('lead.atribuido')`,
  ]) assert.equal(publica(texto, 'lead.atribuido'), false, texto);
  // A cópia do kit e os testes citam o tipo e não contam.
  for (const caminho of ['supabase/functions/_shared/promo-tarefas/contratos.gerado.ts', 'supabase/functions/x/index.test.ts']) {
    assert.deepEqual(conferir(REGISTRO, { 'Promo_Champions_V2.1': sql(PUBLICA_LEAD[0].texto, caminho) }), []);
  }
});

test('pela linha de comando, na pasta do sistema: sai 1 no Champions e 0 no Singu; sem argumento, sai 2', () => {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'publicador-'));
  fs.mkdirSync(path.join(raiz, 'supabase/migrations'), { recursive: true });
  fs.writeFileSync(path.join(raiz, PUBLICA_LEAD[0].caminho), PUBLICA_LEAD[0].texto);
  const rodar = (...a) => spawnSync(process.execPath, [path.join(AQUI, 'check-publicador.mjs'), ...a], { encoding: 'utf8' });
  const ruim = rodar('--sistema', 'Promo_Champions_V2.1', '--raiz', raiz);
  assert.equal(ruim.status, 1);
  assert.match(ruim.stderr, /publicador_errado lead\.atribuido: Promo_Champions_V2\.1/);
  assert.equal(rodar('--sistema', 'Singu_V2', '--raiz', raiz).status, 0);
  assert.equal(rodar().status, 2);
});
