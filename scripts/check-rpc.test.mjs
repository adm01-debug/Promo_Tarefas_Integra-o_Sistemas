// Testes do gate de contrato rpc <-> sql (scripts/check-rpc.mjs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { conferir } from './check-rpc.mjs';

// Monta uma arvore minima com sql/ e edge/ e devolve o resultado da conferencia.
function arvore(sql, ts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promo-tarefas-rpc-'));
  fs.mkdirSync(path.join(dir, 'sql'));
  fs.mkdirSync(path.join(dir, 'edge'));
  fs.writeFileSync(path.join(dir, 'sql', 'modelo.sql'), sql);
  fs.writeFileSync(path.join(dir, 'edge', 'banco.ts'), ts);
  try { return conferir(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const SQL = `
create or replace function public.tarefas_api_listar(p_responsavel_id uuid, p_desde_seq bigint default 0)
returns jsonb language plpgsql as $$ begin return null; end $$;
create or replace function public.eventos_finalizar(
  p_evento_id uuid,
  p_destino text,
  p_ok boolean,
  p_erro text default null
)
returns text language plpgsql as $$ begin return null; end $$;
`;

test('aceita chamada que bate com a assinatura, omitindo so o parametro com default', () => {
  const { erros, total } = arvore(SQL, `
    await cliente.rpc('tarefas_api_listar', { p_responsavel_id: id });
    await cliente.rpc('eventos_finalizar', { p_evento_id: id, p_destino: d, p_ok: ok, p_erro: erro });
  `);
  assert.deepEqual(erros, []);
  assert.equal(total, 2);
});

test('reprova nome de funcao que nao existe no sql (rename de migration)', () => {
  const { erros } = arvore(SQL, `await cliente.rpc('tarefas_listar', { p_responsavel_id: id });`);
  assert.equal(erros.length, 1);
  assert.match(erros[0], /rpc 'tarefas_listar' nao existe/);
  assert.match(erros[0], /edge\/banco\.ts:1/);
});

test('reprova parametro que a funcao nao tem (rename de parametro)', () => {
  const { erros } = arvore(SQL, `await cliente.rpc('tarefas_api_listar', { p_responsavel: id });`);
  assert.equal(erros.length, 2);
  assert.match(erros.join(' '), /nao tem o parametro 'p_responsavel'/);
  assert.match(erros.join(' '), /exige 'p_responsavel_id' e a chamada nao passa/);
});

test('reprova parametro obrigatorio que a chamada esqueceu', () => {
  const { erros } = arvore(SQL, `await cliente.rpc('eventos_finalizar', { p_evento_id: id, p_destino: d });`);
  assert.deepEqual(erros.map((e) => e.replace(/^.*rpc /, 'rpc ')), [
    "rpc 'eventos_finalizar' exige 'p_ok' e a chamada nao passa (sql/modelo.sql)",
  ]);
});

test('objeto aninhado no argumento nao confunde a leitura das chaves', () => {
  const { erros } = arvore(SQL, `
    await cliente.rpc('tarefas_api_listar', { p_responsavel_id: { a: 1, b: { c: 2 } }, p_desde_seq: 0 });
  `);
  assert.deepEqual(erros, []);
});

test('o kit de verdade confere: as chamadas das edges batem com o sql do repo', () => {
  const { erros, total } = conferir();
  assert.deepEqual(erros, []);
  assert.ok(total >= 6, `esperava pelo menos 6 chamadas rpc no kit, achei ${total}`);
});
