#!/usr/bin/env node
/**
 * check-publicador — aviso com um publicador só tem mesmo um publicador só (0.23.3).
 *
 * Dois sistemas publicando o mesmo fato geram duas tarefas para a mesma pessoa: cada um cria
 * o seu id, então a trava de repetido não pega. O registro marca esses tipos com
 * `publicador_unico`; aqui se confere, no código da `main` de cada sistema, quem publica.
 *
 * Reprova (saída 1):
 *   - `dois_publicadores <tipo>: <sistemas>` — mais de um sistema publica;
 *   - `publicador_errado <tipo>: <sistema> (o dono é <dono>)` — publica quem não é o dono.
 * Ninguém publicando ainda não é erro: o contrato nasce antes do código.
 *
 * Uso:
 *   node scripts/check-publicador.mjs --projetos ~/projetos                 # a origin/main de todos os clones
 *   node scripts/check-publicador.mjs --sistema Promo_Champions_V2.1 --raiz .   # um sistema, na pasta dele
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PASTAS = ['supabase/migrations', 'supabase/functions'];
/** A cópia do kit cita todos os tipos, e teste não publica nada. */
const FORA = /(promo-tarefas\/|\.test\.[tj]sx?$|\/testes?\/|__tests__\/)/;
const PUBLICA = /eventos_publicar\w*\s*\(|publicarEvento\w*\s*\(|into\s+(public\.)?(outbox|contratos_produzidos)\b/i;

/** Este arquivo publica o tipo? Olha comando por comando, sem os comentários. */
export function publica(texto, tipo) {
  const limpo = texto.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*(--|\/\/).*$/gm, ' ').replace(/\s--\s.*$/gm, ' ');
  return limpo.split(';').some((c) => (c.includes(`'${tipo}'`) || c.includes(`"${tipo}"`)) && PUBLICA.test(c));
}

/** `sistemas`: { nome: [{ caminho, texto }] }. Devolve a lista de problemas (vazia = bom). */
export function conferir(registro, sistemas) {
  const problemas = [];
  for (const e of registro.eventos.filter((x) => x.publicador_unico)) {
    const quem = Object.entries(sistemas)
      .filter(([, arquivos]) => arquivos.some((a) => !FORA.test(a.caminho) && publica(a.texto, e.tipo)))
      .map(([nome]) => nome).sort();
    if (quem.length > 1) problemas.push(`dois_publicadores ${e.tipo}: ${quem.join(', ')}`);
    for (const nome of quem) {
      if (nome !== e.publicador_unico) problemas.push(`publicador_errado ${e.tipo}: ${nome} (o dono é ${e.publicador_unico})`);
    }
  }
  return problemas;
}

const git = (repo, ...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });

/** Só os arquivos da `ref` que citam algum dos tipos. */
function daRef(repo, ref, tipos) {
  let nomes;
  try {
    nomes = git(repo, 'grep', '-lE', tipos.map((t) => t.replaceAll('.', '\\.')).join('|'), ref, '--', ...PASTAS).split('\n').filter(Boolean);
  } catch (erro) {
    if (erro.status === 1) return [];        // git grep: 1 = nada encontrado
    throw erro;
  }
  return nomes.map((n) => ({ caminho: n.slice(ref.length + 1), texto: git(repo, 'show', n) }));
}
function daPasta(raiz) {
  const saida = [];
  const andar = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules') andar(p); }
      else if (/\.(sql|ts|js|mjs)$/.test(e.name)) saida.push({ caminho: path.relative(raiz, p), texto: fs.readFileSync(p, 'utf8') });
    }
  };
  for (const p of PASTAS) if (fs.existsSync(path.join(raiz, p))) andar(path.join(raiz, p));
  return saida;
}

const arg = (nome) => { const i = process.argv.indexOf(`--${nome}`); return i === -1 ? null : process.argv[i + 1] ?? null; };

function principal() {
  const registro = JSON.parse(fs.readFileSync(path.join(RAIZ, 'contratos/registro.json'), 'utf8'));
  const tipos = registro.eventos.filter((e) => e.publicador_unico).map((e) => e.tipo);
  const sistemas = {};
  if (arg('sistema')) {
    sistemas[arg('sistema')] = daPasta(path.resolve(arg('raiz') ?? '.'));
  } else if (arg('projetos')) {
    const base = path.resolve(arg('projetos'));
    for (const e of fs.readdirSync(base, { withFileTypes: true })) {
      const repo = path.join(base, e.name);
      if (!e.isDirectory() || !fs.existsSync(path.join(repo, '.git'))) continue;
      try { git(repo, 'rev-parse', '--verify', '-q', 'origin/main'); } catch { continue; }
      sistemas[e.name] = daRef(repo, 'origin/main', tipos);
    }
  } else {
    console.error('uso: node scripts/check-publicador.mjs --projetos <pasta dos clones> | --sistema <nome> --raiz <pasta>');
    return 2;
  }
  const problemas = conferir(registro, sistemas);
  for (const p of problemas) console.error(p);
  if (!problemas.length) console.log(`check-publicador: ${tipos.length} aviso(s) de publicador único em ${Object.keys(sistemas).length} sistema(s), nenhum problema`);
  return problemas.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(principal());
