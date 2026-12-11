#!/usr/bin/env node
/**
 * gerar-manifesto — a versao do kit passa a ter impressao digital publicada.
 *
 * `manifesto/<VERSION>.json` guarda o sha256 de cada arquivo copiavel (as
 * pastas de `PASTAS` do vendor-sync: `src/`, as edges e `sql/`). Com ele, um
 * sistema que recebeu a copia pode provar que o que esta no disco dele e a
 * versao que o kit publicou, em vez de confiar no proprio lock.
 *
 * Uso:
 *   node scripts/gerar-manifesto.mjs              # grava manifesto/<VERSION>.json
 *   node scripts/gerar-manifesto.mjs --check       # confere sem gravar
 *   node scripts/gerar-manifesto.mjs --ci --base origin/main
 *
 * Reprova (saida 1):
 *   - `manifesto_ausente <versao>`   — nao existe manifesto da VERSION atual;
 *   - `manifesto_divergente <arquivo>` — o manifesto da VERSION atual nao bate
 *     com o disco (arquivo editado, criado ou apagado sem regravar);
 *   - `versao_nao_subiu`            — (--ci) arquivo copiavel mudou em relacao
 *     a base e a VERSION continua a mesma;
 *   - `manifesto_imutavel <arquivo>` — (--ci) manifesto de versao ja publicada
 *     foi alterado.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { hashDaPasta } from './check-promo-tarefas.mjs';
import { PASTAS } from './vendor-sync.mjs';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DIR_MANIFESTO = 'manifesto';

function argumento(nome, padrao = null) {
  const i = process.argv.indexOf(`--${nome}`);
  return i === -1 ? padrao : process.argv[i + 1] ?? padrao;
}

export function versaoAtual(raiz = RAIZ) {
  return fs.readFileSync(path.join(raiz, 'VERSION'), 'utf8').trim();
}

export function caminhoDoManifesto(versao, raiz = RAIZ) {
  return path.join(raiz, DIR_MANIFESTO, `${versao}.json`);
}

/** Impressao digital das pastas copiaveis, no mesmo formato do `.promo-tarefas.lock`. */
export function montarManifesto(raiz = RAIZ) {
  const pastas = {};
  for (const [origemRel, destinoRel] of Object.entries(PASTAS)) {
    pastas[origemRel] = { destino: destinoRel, ...hashDaPasta(path.join(raiz, origemRel)) };
  }
  return { versao: versaoAtual(raiz), pastas };
}

/** Compara o manifesto gravado com o disco. Devolve a lista de problemas. */
export function conferirManifesto(raiz = RAIZ) {
  const versao = versaoAtual(raiz);
  const caminho = caminhoDoManifesto(versao, raiz);
  if (!fs.existsSync(caminho)) return [`manifesto_ausente ${versao}`];
  const gravado = JSON.parse(fs.readFileSync(caminho, 'utf8'));
  const atual = montarManifesto(raiz);
  const problemas = [];
  if (gravado.versao !== versao) {
    problemas.push(`manifesto_divergente ${DIR_MANIFESTO}/${versao}.json: versao=${gravado.versao}`);
  }
  for (const [origemRel, registro] of Object.entries(atual.pastas)) {
    const esperado = gravado.pastas?.[origemRel];
    if (!esperado) { problemas.push(`manifesto_divergente ${origemRel}: pasta fora do manifesto`); continue; }
    for (const [rel, h] of Object.entries(registro.arquivos)) {
      if (!(rel in (esperado.arquivos ?? {}))) problemas.push(`manifesto_divergente ${origemRel}/${rel}: criado`);
      else if (esperado.arquivos[rel] !== h) problemas.push(`manifesto_divergente ${origemRel}/${rel}: editado`);
    }
    for (const rel of Object.keys(esperado.arquivos ?? {})) {
      if (!(rel in registro.arquivos)) problemas.push(`manifesto_divergente ${origemRel}/${rel}: apagado`);
    }
  }
  for (const origemRel of Object.keys(gravado.pastas ?? {})) {
    if (!(origemRel in atual.pastas)) problemas.push(`manifesto_divergente ${origemRel}: pasta saiu do kit`);
  }
  return problemas;
}

function git(args, raiz) {
  return execFileSync('git', ['-C', raiz, ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

const COPIAVEIS = Object.keys(PASTAS);
export const ehCopiavel = (arquivo) => COPIAVEIS.some((p) => arquivo === p || arquivo.startsWith(`${p}/`));

/**
 * Travas que so fazem sentido comparando com a base da PR:
 * mudou arquivo copiavel sem subir a VERSION, ou mexeu em manifesto publicado.
 */
export function conferirContraBase(base, raiz = RAIZ) {
  const problemas = [];
  const mudados = git(['diff', '--name-only', `${base}...HEAD`], raiz).split('\n').filter(Boolean);
  const copiaveisMudados = mudados.filter(ehCopiavel);
  const versao = versaoAtual(raiz);
  let versaoDaBase = null;
  try { versaoDaBase = git(['show', `${base}:VERSION`], raiz).trim(); } catch { versaoDaBase = null; }

  if (copiaveisMudados.length && versaoDaBase && versao === versaoDaBase) {
    problemas.push(`versao_nao_subiu ${versao} com ${copiaveisMudados.length} arquivo(s) copiavel(is) mudado(s): ${copiaveisMudados.join(', ')}`);
  }
  for (const arquivo of mudados.filter((m) => m.startsWith(`${DIR_MANIFESTO}/`))) {
    let existiaNaBase = true;
    try { git(['cat-file', '-e', `${base}:${arquivo}`], raiz); } catch { existiaNaBase = false; }
    if (existiaNaBase) problemas.push(`manifesto_imutavel ${arquivo}`);
  }
  return problemas;
}

const executadoDireto = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (executadoDireto) {
  const raiz = path.resolve(argumento('raiz', RAIZ));
  const versao = versaoAtual(raiz);
  if (!process.argv.includes('--check') && !process.argv.includes('--ci')) {
    const caminho = caminhoDoManifesto(versao, raiz);
    fs.mkdirSync(path.dirname(caminho), { recursive: true });
    fs.writeFileSync(caminho, `${JSON.stringify(montarManifesto(raiz), null, 2)}\n`);
    const total = Object.values(montarManifesto(raiz).pastas)
      .reduce((n, p) => n + Object.keys(p.arquivos).length, 0);
    console.log(`gerar-manifesto: ${DIR_MANIFESTO}/${versao}.json com ${total} arquivo(s)`);
    process.exit(0);
  }
  const problemas = conferirManifesto(raiz);
  if (process.argv.includes('--ci')) problemas.push(...conferirContraBase(argumento('base', 'origin/main'), raiz));
  for (const p of problemas) console.error(`ERRO ${p}`);
  if (problemas.length) {
    console.error(`gerar-manifesto: ${problemas.length} problema(s) na versao ${versao}`);
    process.exit(1);
  }
  console.log(`gerar-manifesto: manifesto da versao ${versao} bate com o disco`);
}
