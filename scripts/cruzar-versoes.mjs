#!/usr/bin/env node
/**
 * cruzar-versoes — prova que a versão nova do kit convive com as antigas, nos dois
 * sentidos, antes de alguém subir (0.23.0).
 *
 *   npm run test:cruzada                              # todas as versões do histórico do kit
 *   CRUZAR_PROJETOS=~/projetos npm run test:cruzada    # e a cópia da versão principal de cada sistema
 *
 * Três provas, sempre com `edge/testes/cruzada-versoes.ts` e bancos descartáveis:
 *   1. CÓDIGO: este kit envia -> a cópia antiga recebe; a cópia antiga envia -> este kit
 *      recebe. Uma vez por versão do histórico e por sistema.
 *   2. BANCO ANTIGO com funções novas: o modelo SQL de cada versão em uso, sem migration,
 *      servindo às edges novas. É o estado do sistema que só copiou arquivo.
 *   3. SUBIDA: o modelo novo aplicado 2x por cima do antigo, e a prova de novo.
 *
 * Não lê nem escreve em sistema nenhum: as cópias saem do git (`origin/main`).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [PROD, CONS] = [process.env.CRUZADA_PROD, process.env.CRUZADA_CONS];
if (!PROD || !CONS || !/127\.0\.0\.1|localhost/.test(PROD + CONS)) {
  console.error('rode por `npm run test:cruzada`: precisa de CRUZADA_PROD e CRUZADA_CONS em bancos descartáveis locais');
  process.exit(2);
}
/** Versões que há em algum banco de sistema em 26/12/2026 (garimpo do kit), mais a anterior a esta. */
const MODELOS_EM_USO = (process.env.CRUZAR_MODELOS ?? '0.15.5,0.19.26,0.19.28,0.20.1,0.20.7,0.22.0').split(',');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cruzar-versoes-'));
const git = (repo, ...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
const extrair = (repo, ref, pasta, destino) => {
  fs.mkdirSync(destino, { recursive: true });
  const tar = execFileSync('git', ['-C', repo, 'archive', ref, pasta], { maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
  execFileSync('tar', ['-x', '-C', destino], { input: tar });
  return path.join(destino, pasta);
};

/** versão -> commit em que ela ficou na main. */
function historico() {
  const mapa = new Map();
  for (const commit of git(RAIZ, 'log', '--first-parent', '--format=%H', 'HEAD', '--', 'VERSION').trim().split('\n')) {
    const versao = git(RAIZ, 'show', `${commit}:VERSION`).trim();
    if (!mapa.has(versao)) mapa.set(versao, commit);
  }
  return mapa;
}

const resultados = [];
function cruzar(rotulo, env) {
  const r = spawnSync('deno', ['run', '--node-modules-dir=none', '--no-check', '--allow-net', '--allow-run=psql', '--allow-env', '--allow-read',
    path.join(RAIZ, 'edge/testes/cruzada-versoes.ts')], { encoding: 'utf8', env: { ...process.env, CRUZADA_PROD: PROD, CRUZADA_CONS: CONS, ...env } });
  const resumo = /--- (\d+) ok, (\d+) falha/.exec(r.stdout ?? '');
  const ok = r.status === 0 && !!resumo && resumo[2] === '0';
  resultados.push({ rotulo, ok });
  console.log(`${ok ? 'ok   ' : 'FALHA'} ${rotulo}${resumo ? ` (${resumo[1]} cenários)` : ''}`);
  if (!ok) console.log(`${r.stdout}\n${r.stderr}`.split('\n').filter((l) => !l.startsWith('ok ')).slice(0, 25).join('\n'));
}

const psql = (url, ...args) => execFileSync('psql', [url, '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-o', '/dev/null', ...args],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PGOPTIONS: '-c client_min_messages=error' } });
const MODELO = ['promo_acessos_modelo.sql', 'promo_eventos_modelo.sql', 'promo_tarefas_modelo.sql', 'promo_tarefas_regras_semente.sql'];
const aplicar = (url, pasta) => {
  for (const arquivo of MODELO) if (fs.existsSync(path.join(pasta, arquivo))) psql(url, '-f', path.join(pasta, arquivo));
};

try {
  const versoes = historico();
  const atual = fs.readFileSync(path.join(RAIZ, 'VERSION'), 'utf8').trim();

  // 1. código contra código
  const copias = [];
  for (const [versao, commit] of versoes) {
    if (versao === atual) continue;
    try {
      copias.push([`kit ${versao}`, extrair(RAIZ, commit, 'edge/_shared/promo-tarefas', path.join(TMP, `kit-${versao}`))]);
    } catch { /* versão anterior ao kit de eventos */ }
  }
  if (process.env.CRUZAR_PROJETOS) {
    for (const nome of fs.readdirSync(process.env.CRUZAR_PROJETOS).sort()) {
      const repo = path.join(process.env.CRUZAR_PROJETOS, nome);
      if (!fs.existsSync(path.join(repo, '.git')) || repo === RAIZ) continue;
      try {
        copias.push([nome, extrair(repo, 'origin/main', 'supabase/functions/_shared/promo-tarefas', path.join(TMP, `sis-${nome}`))]);
      } catch { /* sistema sem o kit */ }
    }
  }
  // Versões com o mesmo código de envio e entrada são uma combinação só (o registro de
  // contratos não entra na conta: ele só pesa em `exigir`, que esta prova não liga).
  const grupos = new Map();
  for (const [rotulo, pasta] of copias) {
    if (!fs.existsSync(path.join(pasta, 'eventos.ts'))) continue;
    const hash = createHash('sha256');
    for (const f of fs.readdirSync(pasta).sort()) {
      if (/\.ts$/.test(f) && !/\.test\.ts$/.test(f) && f !== 'contratos.gerado.ts') hash.update(f).update(fs.readFileSync(path.join(pasta, f)));
    }
    const chave = hash.digest('hex');
    grupos.set(chave, [...(grupos.get(chave) ?? []), [rotulo, pasta]]);
  }
  console.log(`${[...grupos.values()].flat().length} cópias (versões e sistemas), ${grupos.size} códigos diferentes`);
  for (const grupo of grupos.values()) {
    const rotulo = grupo.map(([r]) => r).join(' = ');
    const eventos = path.join(grupo[0][1], 'eventos.ts');
    cruzar(`${atual} envia -> ${rotulo} recebe`, { CRUZADA_RECEBEDOR: eventos });
    cruzar(`${rotulo} envia -> ${atual} recebe`, { CRUZADA_DESPACHANTE: eventos });
  }

  // 2 e 3. banco antigo com funções novas, e a subida
  for (const versao of MODELOS_EM_USO) {
    const commit = versoes.get(versao);
    if (!commit) { console.log(`FALHA modelo ${versao}: versão fora do histórico`); resultados.push({ rotulo: versao, ok: false }); continue; }
    const pasta = extrair(RAIZ, commit, 'sql', path.join(TMP, `sql-${versao}`));
    const urls = ['origem', 'destino'].map((lado) => {
      const nome = `antigo_${versao.replaceAll('.', '_')}_${lado}`;
      psql(PROD, '-c', `create database ${nome}`);
      const url = PROD.replace(/\/[^/]*$/, `/${nome}`);
      for (const stub of ['auth-stub.sql', 'storage-stub.sql']) psql(url, '-f', path.join(RAIZ, 'scripts/db', stub));
      aplicar(url, pasta);
      return url;
    });
    const env = { CRUZADA_PROD: urls[0], CRUZADA_CONS: urls[1] };
    cruzar(`banco na ${versao} com as funções da ${atual}`, env);
    try {
      for (const url of urls) { aplicar(url, path.join(RAIZ, 'sql')); aplicar(url, path.join(RAIZ, 'sql')); }
      cruzar(`banco da ${versao} atualizado para a ${atual} (modelo aplicado 2x)`, env);
    } catch (erro) {
      resultados.push({ rotulo: `subida ${versao}`, ok: false });
      console.log(`FALHA subida ${versao} -> ${atual}: ${String(erro.stderr ?? erro.message).split('\n').slice(0, 4).join(' ')}`);
    }
  }
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}

const falhas = resultados.filter((r) => !r.ok);
console.log(`--- cruzada: ${resultados.length - falhas.length} de ${resultados.length} combinações ok ---`);
for (const f of falhas) console.log(`FALHOU ${f.rotulo}`);
process.exit(falhas.length ? 1 : 0);
