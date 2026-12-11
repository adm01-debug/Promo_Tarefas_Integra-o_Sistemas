#!/usr/bin/env node
// Confere as chamadas `cliente.rpc('fn', { p_x: ... })` do código das edges contra as
// assinaturas `create function public.fn(...)` do SQL do kit.
//
// Por que existe: em producao as edges falam com o banco por supabase-js, que monta um
// POST /rest/v1/rpc/<fn> com o corpo que o chamador passou. Se o nome da funcao ou de um
// parametro mudar no SQL, nada no repo reprova — supabase-js so descobre em runtime, e o
// erro chega ao usuario como 500 `falha_ao_processar` na inbox. Os testes nao pegam: eles
// usam um BancoTarefas montado sobre `pg` (modelo.test.ts), nao o adaptador de producao.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const PASTAS_CODIGO = ['edge', 'src'];
const PASTA_SQL = 'sql';

function arquivos(dir, fim, achados = []) {
  let itens;
  try { itens = readdirSync(dir); } catch { return achados; }
  for (const nome of itens) {
    if (nome === 'node_modules' || nome.startsWith('.')) continue;
    const caminho = join(dir, nome);
    if (statSync(caminho).isDirectory()) arquivos(caminho, fim, achados);
    else if (nome.endsWith(fim)) achados.push(caminho);
  }
  return achados;
}

// Devolve o conteudo entre o delimitador aberto em `i` e o seu par, contando aninhamento.
function bloco(texto, i, abre, fecha) {
  let nivel = 0;
  for (let j = i; j < texto.length; j++) {
    if (texto[j] === abre) nivel++;
    else if (texto[j] === fecha && --nivel === 0) return texto.slice(i + 1, j);
  }
  return null;
}

// Quebra a lista de argumentos/parametros nas virgulas de nivel zero.
function itens(lista) {
  const partes = [];
  let nivel = 0, atual = '';
  for (const c of lista) {
    if ('([{'.includes(c)) nivel++;
    else if (')]}'.includes(c)) nivel--;
    if (c === ',' && nivel === 0) { partes.push(atual); atual = ''; continue; }
    atual += c;
  }
  partes.push(atual);
  return partes.map((p) => p.trim()).filter(Boolean);
}

export function assinaturasSql(raiz = RAIZ) {
  const mapa = new Map();
  for (const caminho of arquivos(join(raiz, PASTA_SQL), '.sql')) {
    const texto = readFileSync(caminho, 'utf8');
    const re = /create\s+(?:or\s+replace\s+)?function\s+public\.(\w+)\s*\(/gi;
    for (let m; (m = re.exec(texto)); ) {
      const lista = bloco(texto, re.lastIndex - 1, '(', ')');
      if (lista === null) continue;
      const params = itens(lista).map((p) => ({
        nome: p.split(/\s+/)[0],
        opcional: /\s(?:default\s|=)/i.test(p),
      }));
      mapa.set(m[1], { params, arquivo: relative(raiz, caminho) });
    }
  }
  return mapa;
}

export function chamadasRpc(raiz = RAIZ) {
  const achadas = [];
  for (const pasta of PASTAS_CODIGO) {
    for (const caminho of arquivos(join(raiz, pasta), '.ts')) {
      const texto = readFileSync(caminho, 'utf8');
      const re = /\.rpc\(\s*'([a-z_0-9]+)'\s*,\s*\{/gi;
      for (let m; (m = re.exec(texto)); ) {
        const corpo = bloco(texto, re.lastIndex - 1, '{', '}');
        if (corpo === null) continue;
        achadas.push({
          fn: m[1],
          args: itens(corpo).map((a) => a.split(':')[0].trim()),
          arquivo: relative(raiz, caminho),
          linha: texto.slice(0, m.index).split('\n').length,
        });
      }
    }
  }
  return achadas;
}

export function conferir(raiz = RAIZ) {
  const sql = assinaturasSql(raiz);
  const erros = [];
  const chamadas = chamadasRpc(raiz);
  for (const c of chamadas) {
    const onde = `${c.arquivo}:${c.linha}`;
    const assinatura = sql.get(c.fn);
    if (!assinatura) {
      erros.push(`${onde}: rpc '${c.fn}' nao existe em ${PASTA_SQL}/`);
      continue;
    }
    const nomes = new Set(assinatura.params.map((p) => p.nome));
    for (const a of c.args) {
      if (!nomes.has(a)) erros.push(`${onde}: rpc '${c.fn}' nao tem o parametro '${a}' (${assinatura.arquivo})`);
    }
    for (const p of assinatura.params) {
      if (!p.opcional && !c.args.includes(p.nome)) {
        erros.push(`${onde}: rpc '${c.fn}' exige '${p.nome}' e a chamada nao passa (${assinatura.arquivo})`);
      }
    }
  }
  return { erros, total: chamadas.length };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { erros, total } = conferir();
  if (erros.length) {
    console.error('contrato rpc <-> sql quebrado:');
    for (const e of erros) console.error(`  - ${e}`);
    process.exit(1);
  }
  console.log(`contrato rpc: ${total} chamadas conferem com as assinaturas em ${PASTA_SQL}/`);
}
