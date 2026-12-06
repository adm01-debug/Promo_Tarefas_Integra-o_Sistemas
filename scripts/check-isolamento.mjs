#!/usr/bin/env node
/**
 * check-isolamento — o pacote não fala com o banco nem com o app hospedeiro por fora do contrato.
 *
 * Reprova (saída 1) quando um arquivo de produção de `src/` (fora de `src/adapters/`):
 *   - importa qualquer coisa de Supabase (`@supabase/*`, `integrations/supabase`, ...)
 *     que não seja o próprio adaptador de `src/adapters/`;
 *   - importa `@/...` que não seja o contrato do hospedeiro: `@/components/ui/*` e `@/lib/utils`.
 * Testes e o harness (`__tests__`, `*.test.*`, `src/test/`) podem montar o adaptador de
 * referência, mas também não importam `@/` fora do contrato.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CONTRATO = /^@\/(components\/ui\/[\w-]+|lib\/utils)$/;

export function verificar(raizSrc) {
  const problemas = [];
  const andar = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { andar(p); continue; }
      if (!/\.(ts|tsx|mts|js|mjs)$/.test(e.name)) continue;
      const rel = path.relative(raizSrc, p).split(path.sep).join('/');
      const ehAdaptador = rel.startsWith('adapters/');
      const ehTeste = rel.startsWith('test/') || rel.includes('__tests__/') || /\.test\.[jt]sx?$/.test(rel);
      const texto = fs.readFileSync(p, 'utf8');
      const specs = [...texto.matchAll(/(?:from\s+|import\s*\(\s*|import\s+|vi\.mock\(\s*)['"]([^'"]+)['"]/g)].map((m) => m[1]);
      for (const spec of specs) {
        if (spec.startsWith('@/') && !CONTRATO.test(spec)) problemas.push(`${rel}: importa ${spec} (fora do contrato do hospedeiro)`);
        // Import relativo que cai dentro de src/adapters/ é o próprio adaptador (permitido).
        const alvo = spec.startsWith('.') ? path.relative(raizSrc, path.resolve(path.dirname(p), spec)).split(path.sep).join('/') : null;
        const apontaParaAdaptador = alvo !== null && alvo.startsWith('adapters/');
        if (!ehAdaptador && !ehTeste && !apontaParaAdaptador && /supabase/i.test(spec)) {
          problemas.push(`${rel}: importa ${spec} (Supabase só em src/adapters/)`);
        }
      }
    }
  };
  andar(raizSrc);
  return problemas;
}

const executadoDireto = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (executadoDireto) {
  const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
  const problemas = verificar(raiz);
  if (problemas.length) {
    console.error('check-isolamento: falhou');
    for (const p of problemas) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log('check-isolamento: ok (Supabase só em src/adapters/; @/ só no contrato do hospedeiro)');
}
