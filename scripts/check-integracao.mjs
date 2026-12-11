#!/usr/bin/env node
/**
 * check-integracao — integracao com outro sistema so pelo kit de eventos.
 *
 * Depois de 25/11 sistemas novos continuaram criando ponte propria (fetch
 * direto para webhook de outro sistema, n8n ou Bitrix) em vez de publicar na
 * outbox. Este gate reprova a PR que faz isso.
 *
 * Reprova (saida 1):
 *   - `integracao_fora_do_kit <arquivo>:<linha> <trecho>` — chamada de rede
 *     para webhook de outro sistema fora de `_shared/promo-tarefas/`, e fora da
 *     lista de excecoes versionada.
 *
 * Uso:
 *   node scripts/check-integracao.mjs
 *   node scripts/check-integracao.mjs --dirs supabase/functions,src --raiz .
 *   node scripts/check-integracao.mjs --excecoes scripts/integracao-excecoes.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ_PADRAO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIRS_PADRAO = ['supabase/functions', 'edge', 'src'];
const EXTENSOES = new Set(['.ts', '.tsx', '.js', '.mjs']);

/** Pastas do kit: aqui a chamada de rede e justamente o trabalho. */
const DO_KIT = /(_shared\/promo-tarefas|vendor\/promo-tarefas)\//;
/** Arquivo de teste nao e integracao de producao. */
const DE_TESTE = /(\.test\.[tj]sx?$|\/testes?\/|__tests__\/)/;

/** Sinais de ponte propria: destino de outro sistema numa chamada de rede. */
const SINAIS = [
  { nome: 'webhook_supabase', re: /https?:\/\/[a-z0-9-]+\.supabase\.(co|in)\/functions\/v1\// },
  { nome: 'webhook_supabase_proprio', re: /https?:\/\/supabase\.[a-z0-9.-]+\/functions\/v1\// },
  { nome: 'webhook_n8n', re: /https?:\/\/[^\s'"`]*n8n[^\s'"`]*\/webhook/i },
  { nome: 'bitrix', re: /https?:\/\/[^\s'"`]*bitrix[^\s'"`]*/i },
  { nome: 'webhook_generico', re: /https?:\/\/[^\s'"`]+\/(webhook|webhooks|disparo-webhooks)(\/|\?|['"`]|$)/i },
];
const CHAMADA_DE_REDE = /\b(fetch|axios|got|request)\s*(\.|\()|\.post\s*\(/;

function argumento(nome, padrao = null) {
  const i = process.argv.indexOf(`--${nome}`);
  return i === -1 ? padrao : process.argv[i + 1] ?? padrao;
}

function arquivosDe(dir) {
  const saida = [];
  const andar = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules') andar(p); }
      else if (e.isFile() && EXTENSOES.has(path.extname(e.name))) saida.push(p);
    }
  };
  if (fs.existsSync(dir)) andar(dir);
  return saida.sort();
}

/** Procura ponte propria nos arquivos dos diretorios dados. */
export function conferirIntegracao(raiz, dirs, excetuados = new Set()) {
  const problemas = [];
  for (const dir of dirs) {
    for (const caminho of arquivosDe(path.join(raiz, dir))) {
      const rel = path.relative(raiz, caminho).split(path.sep).join('/');
      if (DO_KIT.test(rel) || DE_TESTE.test(rel) || excetuados.has(rel)) continue;
      const linhas = fs.readFileSync(caminho, 'utf8').split('\n');
      linhas.forEach((linha, i) => {
        const sinal = SINAIS.find((s) => s.re.test(linha));
        if (!sinal) return;
        // A URL pode estar numa const e o fetch duas linhas abaixo: olha a vizinhanca.
        const vizinhanca = linhas.slice(Math.max(0, i - 3), i + 4).join('\n');
        if (!CHAMADA_DE_REDE.test(vizinhanca)) return;
        problemas.push(`integracao_fora_do_kit ${rel}:${i + 1} ${linha.trim().slice(0, 120)}`);
      });
    }
  }
  return problemas;
}

const executadoDireto = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (executadoDireto) {
  const raiz = path.resolve(argumento('raiz', RAIZ_PADRAO));
  const dirs = (argumento('dirs') ?? DIRS_PADRAO.join(',')).split(',').map((d) => d.trim()).filter(Boolean);
  const caminhoExcecoes = path.resolve(raiz, argumento('excecoes', 'scripts/integracao-excecoes.json'));
  const excetuados = new Set(
    fs.existsSync(caminhoExcecoes)
      ? (JSON.parse(fs.readFileSync(caminhoExcecoes, 'utf8')).excecoes ?? [])
        .filter((e) => e.arquivo && e.motivo)
        .map((e) => e.arquivo)
      : [],
  );
  const problemas = conferirIntegracao(raiz, dirs, excetuados);
  for (const p of problemas) console.error(`ERRO ${p}`);
  if (problemas.length) {
    console.error(`check-integracao: integracao fora do kit em ${problemas.length} lugar(es). Publique na outbox (eventos_publicar) em vez de chamar o outro sistema direto.`);
    process.exit(1);
  }
  console.log(`check-integracao: ok (${dirs.join(', ')}; ${excetuados.size} excecao(oes) declarada(s))`);
}
