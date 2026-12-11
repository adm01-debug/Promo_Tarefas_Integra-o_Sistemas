/**
 * Testes do gate das chaves do dono (E039).
 *
 *   node --test scripts/chaves-mestras.test.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  CHAVE_POR_ENTIDADE,
  conferir,
  entidadeDaTabela,
  problemasDeCnpj,
  problemasDoSql,
  tabelasCriadas,
} from './check-chaves-mestras.mjs';

function pasta() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'chaves-'));
}

function escrever(raiz, relativo, conteudo) {
  const cheio = path.join(raiz, relativo);
  fs.mkdirSync(path.dirname(cheio), { recursive: true });
  fs.writeFileSync(cheio, conteudo);
  return cheio;
}

test('tabela de cliente sem a chave do dono reprova', () => {
  const problemas = problemasDoSql('m.sql', 'create table clientes_x(nome text);');
  assert.equal(problemas.length, 1);
  assert.match(problemas[0], /^chave_do_dono_ausente m\.sql:1 /);
  assert.match(problemas[0], /chave do dono ausente/);
  assert.match(problemas[0], /sem a coluna cnpj/);
});

test('a mesma tabela com a chave passa', () => {
  assert.deepEqual(problemasDoSql('m.sql', 'create table clientes_x(nome text, cnpj text);'), []);
});

test('cada entidade cobra a coluna do catálogo', () => {
  const casos = [
    ['fornecedores', 'singu_fornecedor_id'],
    ['transportadoras', 'singu_transportadora_id'],
    ['produtos', 'gifts_produto_id'],
    ['variantes_produto', 'gifts_variante_id'],
    ['tecnicas', 'gifts_tecnica_id'],
    ['contatos', 'singu_contato_id'],
    ['empresas', 'singu_empresa_id'],
    ['colaboradores', 'dp_colaborador_id'],
  ];
  for (const [tabela, coluna] of casos) {
    const semChave = problemasDoSql('m.sql', `create table ${tabela}(id int);`);
    assert.equal(semChave.length, 1, tabela);
    assert.match(semChave[0], new RegExp(`sem a coluna ${coluna}`), tabela);
    assert.deepEqual(problemasDoSql('m.sql', `create table ${tabela}(id int, ${coluna} uuid);`), [], tabela);
  }
});

test('tabela que não é de entidade do ecossistema é ignorada', () => {
  assert.deepEqual(problemasDoSql('m.sql', 'create table logs_sistema(id int);'), []);
  assert.deepEqual(problemasDoSql('m.sql', 'create table if not exists public.outbox(id int);'), []);
});

test('entidadeDaTabela entende schema, aspas e sufixo', () => {
  assert.equal(entidadeDaTabela('public.clientes'), 'cliente');
  assert.equal(entidadeDaTabela('"colaboradores"'), 'colaborador');
  assert.equal(entidadeDaTabela('cliente_endereco'), 'cliente');
  assert.equal(entidadeDaTabela('faturamento'), null);
  assert.equal(Object.keys(CHAVE_POR_ENTIDADE).length, 9);
});

test('tabelasCriadas separa o corpo de cada create table', () => {
  const sql = 'create table a_clientes(\n id int,\n total numeric(10,2)\n);\ncreate table b_produtos(id int);';
  const achados = tabelasCriadas(sql);
  assert.equal(achados.length, 2);
  assert.equal(achados[0].nome, 'a_clientes');
  assert.match(achados[0].corpo, /numeric\(10,2\)/);
  assert.equal(achados[1].linha, 5);
});

test('apagar não-dígito em campo de CNPJ reprova', () => {
  const codigo = "const cnpj = entrada.replace(/\\D/g, '');";
  const problemas = problemasDeCnpj('a.ts', codigo);
  assert.equal(problemas.length, 1);
  assert.match(problemas[0], /^cnpj_so_digitos a\.ts:1 /);
});

test('as outras formas de apagar também reprovam', () => {
  for (const codigo of [
    "const cnpj = x.replace(/[^0-9]/g, '');",
    "const cnpj = x.replace(/[^\\d]/g, '');",
    "const valido = /^[0-9]{14}$/.test(cnpj);",
    "const valido = /^\\d{14}$/.test(cnpj);",
  ]) {
    assert.equal(problemasDeCnpj('a.ts', codigo).length, 1, codigo);
  }
});

test('apagar não-dígito em telefone ou CEP não é problema', () => {
  assert.deepEqual(problemasDeCnpj('a.ts', "const telefone = x.replace(/\\D/g, '');"), []);
  assert.deepEqual(problemasDeCnpj('a.ts', "const cep = x.replace(/\\D/g, '');"), []);
});

test('CNPJ citado até 2 linhas antes conta como vizinhança', () => {
  const codigo = ['// normaliza o cnpj do fornecedor', 'const limpo = valor', "  .replace(/\\D/g, '');"].join('\n');
  assert.equal(problemasDeCnpj('a.ts', codigo).length, 1);
});

test('linha de comentário não reprova', () => {
  const codigo = [
    '/**',
    " * antes era replace(/\\D/g, '') no cnpj — virou normalizaCnpj()",
    ' */',
    '-- no sql: replace(/\\D/g) no cnpj era o errado',
    "// cnpj: replace(/\\D/g, '')",
  ].join('\n');
  assert.deepEqual(problemasDeCnpj('a.ts', codigo), []);
});

test('conferir lê arquivos de verdade e junta os dois problemas', () => {
  const raiz = pasta();
  escrever(raiz, 'supabase/migrations/20270101000000_x.sql', 'create table clientes_novos(nome text);');
  escrever(raiz, 'src/cnpj.ts', "export const limpa = (cnpj: string) => cnpj.replace(/\\D/g, '');");
  const { problemas, analisados } = conferir({ raiz, dirs: ['supabase/migrations', 'src'] });
  assert.equal(analisados, 2);
  assert.equal(problemas.length, 2);
  assert.equal(problemas.filter((p) => p.startsWith('chave_do_dono_ausente')).length, 1);
  assert.equal(problemas.filter((p) => p.startsWith('cnpj_so_digitos')).length, 1);
});

test('exceção com motivo libera; sem motivo não libera', () => {
  const raiz = pasta();
  escrever(raiz, 'src/legado.ts', "const cnpj = v.replace(/\\D/g, '');");
  const comMotivo = { excecoes: [{ arquivo: 'src/legado.ts', motivo: 'campo é CPF do MEI, migra na E042' }] };
  escrever(raiz, 'scripts/chaves-mestras-excecoes.json', JSON.stringify(comMotivo));
  assert.deepEqual(conferir({ raiz, dirs: ['src'] }).problemas, []);

  escrever(raiz, 'scripts/chaves-mestras-excecoes.json', JSON.stringify({ excecoes: [{ arquivo: 'src/legado.ts' }] }));
  assert.equal(conferir({ raiz, dirs: ['src'] }).problemas.length, 1);

  escrever(raiz, 'scripts/chaves-mestras-excecoes.json', JSON.stringify({ excecoes: [{ arquivo: 'src/legado.ts', motivo: '   ' }] }));
  assert.equal(conferir({ raiz, dirs: ['src'] }).problemas.length, 1, 'motivo em branco não vale');
});

test('--base confere só o que a PR mudou', () => {
  const raiz = pasta();
  const git = (...args) => execFileSync('git', ['-C', raiz, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'teste@exemplo.com');
  git('config', 'user.name', 'teste');
  escrever(raiz, 'supabase/migrations/20260101000000_antiga.sql', 'create table clientes_antigos(nome text);');
  git('add', '-A');
  git('commit', '-qm', 'base suja');
  assert.equal(conferir({ raiz, dirs: ['supabase/migrations'] }).problemas.length, 1, 'varredura total vê o legado');
  assert.deepEqual(conferir({ raiz, base: 'main' }).problemas, [], 'nada mudou na PR');

  git('checkout', '-q', '-b', 'pr');
  escrever(raiz, 'supabase/migrations/20270101000000_nova.sql', 'create table fornecedores_novos(nome text);');
  git('add', '-A');
  git('commit', '-qm', 'tabela nova sem chave');
  const soDaPr = conferir({ raiz, base: 'main' }).problemas;
  assert.equal(soDaPr.length, 1);
  assert.match(soDaPr[0], /20270101000000_nova\.sql/);
  assert.match(soDaPr[0], /sem a coluna singu_fornecedor_id/);
});

test('o próprio kit passa no gate', () => {
  const { problemas } = conferir({ raiz: path.resolve(import.meta.dirname, '..') });
  assert.deepEqual(problemas, []);
});
