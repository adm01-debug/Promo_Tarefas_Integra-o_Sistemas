#!/usr/bin/env node
/**
 * check-versao — reprova divergencia entre package.json e VERSION.
 *
 * `VERSION` e a fonte unica da versao do kit (o `gerar-manifesto` le so ela).
 * O `package.json` existia em 0.10.1 enquanto a VERSION ja estava em 0.20.1,
 * porque nada conferia: quem lesse o package.json (npm, ferramenta de versao,
 * relatorio) via uma versao quatro meses atrasada. Este check fecha essa
 * lacuna reprovando (saida 1) `versao_divergente <package> <VERSION>`.
 *
 *   node scripts/check-versao.mjs [raiz-do-kit]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const AQUI = path.dirname(fileURLToPath(import.meta.url));

export function conferir(raiz) {
  const versao = fs.readFileSync(path.join(raiz, 'VERSION'), 'utf8').trim();
  const pacote = JSON.parse(fs.readFileSync(path.join(raiz, 'package.json'), 'utf8')).version;
  if (pacote !== versao) return `versao_divergente ${pacote} ${versao}`;
  return null;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const raiz = path.resolve(process.argv[2] ?? path.join(AQUI, '..'));
  const erro = conferir(raiz);
  if (erro) {
    console.error(`\u274c ${erro}`);
    console.error('   Alinhe "version" do package.json com o VERSION.');
    process.exit(1);
  }
  console.log(`\u2705 package.json e VERSION em ${fs.readFileSync(path.join(raiz, 'VERSION'), 'utf8').trim()}`);
}
