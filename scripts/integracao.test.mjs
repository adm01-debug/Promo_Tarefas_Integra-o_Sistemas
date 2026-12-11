import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(AQUI, '..');
const SCRIPT = path.join(AQUI, 'check-integracao.mjs');

/** Repo de mentira com um arquivo de edge. */
function sistema(arquivos, excecoes = null) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'integracao-'));
  for (const [rel, conteudo] of Object.entries(arquivos)) {
    const caminho = path.join(base, rel);
    fs.mkdirSync(path.dirname(caminho), { recursive: true });
    fs.writeFileSync(caminho, conteudo);
  }
  if (excecoes) {
    fs.mkdirSync(path.join(base, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(base, 'scripts', 'integracao-excecoes.json'), JSON.stringify({ excecoes }));
  }
  return base;
}

function rodar(raiz) {
  const r = spawnSync(process.execPath, [SCRIPT, '--raiz', raiz], { encoding: 'utf8' });
  return { codigo: r.status, saida: `${r.stdout}${r.stderr}` };
}

const PONTE = `const destino = "https://abcdefgh.supabase.co/functions/v1/receber-venda";
export async function avisar(corpo: unknown) {
  await fetch(destino, { method: "POST", body: JSON.stringify(corpo) });
}
`;

test('o proprio kit passa no gate', () => {
  const r = rodar(RAIZ);
  assert.equal(r.codigo, 0, r.saida);
  assert.match(r.saida, /check-integracao: ok/);
});

test('fetch direto para webhook de outro sistema reprova', () => {
  const r = rodar(sistema({ 'supabase/functions/avisar/index.ts': PONTE }));
  assert.equal(r.codigo, 1);
  assert.match(r.saida, /ERRO integracao_fora_do_kit supabase\/functions\/avisar\/index\.ts:1/);
  assert.match(r.saida, /integracao fora do kit/);
});

test('URL numa linha e o fetch tres linhas abaixo ainda reprova', () => {
  const codigo = `const url = "https://abcdefgh.supabase.co/functions/v1/receber";\n// comentario\n// outro\nawait fetch(url);\n`;
  const r = rodar(sistema({ 'src/pontes/avisar.ts': codigo }));
  assert.equal(r.codigo, 1);
  assert.match(r.saida, /integracao_fora_do_kit src\/pontes\/avisar\.ts:1/);
});

test('webhook de n8n e endereco do Bitrix tambem reprovam', () => {
  const r1 = rodar(sistema({ 'src/a.ts': 'await fetch("https://n8n.exemplo.com.br/webhook/abc");\n' }));
  assert.equal(r1.codigo, 1);
  assert.match(r1.saida, /integracao_fora_do_kit src\/a\.ts:1/);
  const r2 = rodar(sistema({ 'src/b.ts': 'await fetch("https://promo.bitrix24.com.br/rest/1/abc/crm.deal.add");\n' }));
  assert.equal(r2.codigo, 1);
  assert.match(r2.saida, /integracao_fora_do_kit src\/b\.ts:1/);
});

test('arquivo na lista de excecoes com motivo passa', () => {
  const base = sistema(
    { 'supabase/functions/eventos-despachante/index.ts': PONTE },
    [{ arquivo: 'supabase/functions/eventos-despachante/index.ts', motivo: 'é o despachante do kit' }],
  );
  assert.equal(rodar(base).codigo, 0);
});

test('excecao sem motivo nao vale', () => {
  const base = sistema(
    { 'supabase/functions/avisar/index.ts': PONTE },
    [{ arquivo: 'supabase/functions/avisar/index.ts' }],
  );
  const r = rodar(base);
  assert.equal(r.codigo, 1);
  assert.match(r.saida, /integracao_fora_do_kit/);
});

test('dentro do kit (_shared/promo-tarefas) a chamada de rede e o trabalho', () => {
  const base = sistema({ 'supabase/functions/_shared/promo-tarefas/api.ts': PONTE });
  assert.equal(rodar(base).codigo, 0);
});

test('a copia vendor do kit no front tambem fica fora do gate', () => {
  const base = sistema({ 'src/vendor/promo-tarefas/api.ts': PONTE });
  assert.equal(rodar(base).codigo, 0);
});

test('arquivo de teste nao e integracao de producao', () => {
  const base = sistema({ 'supabase/functions/avisar/index.test.ts': PONTE });
  assert.equal(rodar(base).codigo, 0);
});

test('URL citada em documentacao, sem chamada de rede, nao reprova', () => {
  const base = sistema({
    'src/doc.ts': '// o destino antigo era https://abcdefgh.supabase.co/functions/v1/receber\nexport const nada = 1;\n',
  });
  assert.equal(rodar(base).codigo, 0);
});
