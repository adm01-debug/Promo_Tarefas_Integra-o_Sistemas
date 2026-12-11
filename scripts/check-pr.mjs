#!/usr/bin/env node
/**
 * check-pr — guarda de PR: duas sessoes de agente param de trabalhar no mesmo
 * arquivo e na mesma etapa sem saber.
 *
 * Reprova (saida 1):
 *   - `etapa_ausente`              — o corpo da PR nao tem exatamente uma linha
 *                                    `Etapa: E0xx`;
 *   - `etapa_duplicada #<numero>`  — outra PR aberta ja declarou a mesma etapa;
 *   - `arquivo_em_pr_aberta <arquivo> #<numero>` — outra PR aberta toca o mesmo
 *                                    arquivo.
 *
 * Uso:
 *   node scripts/check-pr.mjs                      # le o PR do evento do Actions
 *   node scripts/check-pr.mjs --repo o/r --pr 14
 *   node scripts/check-pr.mjs --dados <arquivo.json>   # sem rede (testes)
 *
 * O formato de `--dados`:
 *   { "pr": { "number": 14, "body": "Etapa: E012", "arquivos": ["a.ts"] },
 *     "abertas": [ { "number": 13, "body": "Etapa: E011", "arquivos": ["b.ts"] } ] }
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LINHA_ETAPA = /^Etapa:[ \t]*(E\d{3})[ \t]*$/gm;

function argumento(nome, padrao = null) {
  const i = process.argv.indexOf(`--${nome}`);
  return i === -1 ? padrao : process.argv[i + 1] ?? padrao;
}

/** As etapas declaradas no corpo da PR, uma por linha `Etapa: E0xx`. */
export function etapasDeclaradas(corpo) {
  return [...String(corpo ?? '').matchAll(LINHA_ETAPA)].map((m) => m[1]);
}

/** Decide sobre a PR olhando as outras abertas. Devolve a lista de problemas. */
export function avaliar(pr, abertas) {
  const problemas = [];
  const outras = (abertas ?? []).filter((o) => o.number !== pr.number);
  const etapas = etapasDeclaradas(pr.body);
  if (etapas.length !== 1) {
    problemas.push(`etapa_ausente (encontrei ${etapas.length} linha(s) \`Etapa: E0xx\`)`);
  } else {
    for (const outra of outras) {
      if (etapasDeclaradas(outra.body).includes(etapas[0])) {
        problemas.push(`etapa_duplicada #${outra.number} (${etapas[0]})`);
      }
    }
  }
  const meus = new Set(pr.arquivos ?? []);
  for (const outra of outras) {
    for (const arquivo of outra.arquivos ?? []) {
      if (meus.has(arquivo)) problemas.push(`arquivo_em_pr_aberta ${arquivo} #${outra.number}`);
    }
  }
  return problemas;
}

async function gh(caminho) {
  const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  if (!token) throw new Error('GITHUB_TOKEN ausente: o guarda precisa ler as PRs abertas.');
  const r = await fetch(`https://api.github.com${caminho}`, {
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'user-agent': 'promo-tarefas-check-pr',
    },
  });
  if (!r.ok) throw new Error(`GitHub ${r.status} em ${caminho}`);
  return r.json();
}

async function daRede(repo, numero) {
  const abertas = await gh(`/repos/${repo}/pulls?state=open&per_page=100`);
  const comArquivos = [];
  for (const p of abertas) {
    const arquivos = await gh(`/repos/${repo}/pulls/${p.number}/files?per_page=100`);
    comArquivos.push({ number: p.number, body: p.body, arquivos: arquivos.map((a) => a.filename) });
  }
  const pr = comArquivos.find((p) => p.number === Number(numero));
  if (!pr) throw new Error(`PR #${numero} não está entre as abertas de ${repo}.`);
  return { pr, abertas: comArquivos };
}

/** Numero da PR a partir do evento do Actions, quando nao vem por argumento. */
function numeroDoEvento() {
  const caminho = process.env.GITHUB_EVENT_PATH;
  if (!caminho || !fs.existsSync(caminho)) return null;
  return JSON.parse(fs.readFileSync(caminho, 'utf8'))?.pull_request?.number ?? null;
}

const executadoDireto = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (executadoDireto) {
  const dados = argumento('dados');
  const { pr, abertas } = dados
    ? JSON.parse(fs.readFileSync(dados, 'utf8'))
    : await daRede(
      argumento('repo', process.env.GITHUB_REPOSITORY),
      argumento('pr', numeroDoEvento()),
    );
  const problemas = avaliar(pr, abertas);
  for (const p of problemas) console.error(`ERRO ${p}`);
  if (problemas.length) {
    console.error(`check-pr: PR #${pr.number} reprovada com ${problemas.length} problema(s).`);
    process.exit(1);
  }
  console.log(`check-pr: PR #${pr.number} ok (${etapasDeclaradas(pr.body)[0]}, ${(pr.arquivos ?? []).length} arquivo(s))`);
}
