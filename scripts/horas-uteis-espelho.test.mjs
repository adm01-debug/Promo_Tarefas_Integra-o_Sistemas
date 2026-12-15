// node --test scripts/*.test.mjs — o cálculo de dias e horas úteis é UM só.
//
// A tela (`src/`) e as edges (`edge/_shared/promo-tarefas/`) são copiadas para
// pastas diferentes de cada sistema e uma não importa da outra; por isso o
// arquivo existe nos dois lugares. Este teste reprova se um mudar sem o outro:
// corrija em `src/hooks/tasks/horasUteis.ts` e copie por cima da cópia da edge.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TELA = 'src/hooks/tasks/horasUteis.ts';
const EDGE = 'edge/_shared/promo-tarefas/horasUteis.ts';
const ler = (rel) => fs.readFileSync(path.join(RAIZ, rel), 'utf8');

test('horasUteis.ts da tela e da edge têm o mesmo conteúdo, byte a byte', () => {
  assert.equal(ler(EDGE), ler(TELA), `${EDGE} divergiu de ${TELA}: copie um por cima do outro`);
});

test('horasUteis.ts não importa nada: a mesma cópia roda no navegador e no Deno', () => {
  assert.doesNotMatch(ler(TELA), /^\s*import\s/m);
});
