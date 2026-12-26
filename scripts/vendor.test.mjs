// node --test scripts/*.test.mjs — vendor-sync + check-promo-tarefas + check-isolamento.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { sincronizar, PASTAS } from './vendor-sync.mjs';
import { conferir, NOME_DO_LOCK } from './check-promo-tarefas.mjs';
import { verificar } from './check-isolamento.mjs';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENDOR = 'src/vendor/promo-tarefas';

function sistemaDeTeste() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promo-tarefas-host-'));
  sincronizar({ raizDestino: dir, permitirSujo: true });
  return dir;
}

test('cópia recém-sincronizada passa na checagem e o lock registra versão e arquivos', () => {
  const dir = sistemaDeTeste();
  assert.deepEqual(conferir(dir), []);
  const lock = JSON.parse(fs.readFileSync(path.join(dir, NOME_DO_LOCK), 'utf8'));
  assert.equal(lock.versao, fs.readFileSync(path.join(RAIZ, 'VERSION'), 'utf8').trim());
  assert.ok(lock.pastas.src.arquivos['adapter.ts']);
  assert.ok(fs.existsSync(path.join(dir, 'scripts', 'check-promo-tarefas.mjs')));
  // edges e migration-modelo também vão, sem os testes de banco
  assert.ok(fs.existsSync(path.join(dir, 'supabase/functions/tarefas-inbox/index.ts')));
  assert.ok(fs.existsSync(path.join(dir, 'supabase/functions/_shared/promo-tarefas/assinatura.ts')));
  assert.ok(fs.existsSync(path.join(dir, 'supabase/promo-tarefas/promo_tarefas_modelo.sql')));
  assert.ok(fs.existsSync(path.join(dir, 'supabase/promo-tarefas/promo_eventos_modelo.sql')));
  assert.ok(fs.existsSync(path.join(dir, 'supabase/functions/eventos-despachante/index.ts')));
  assert.ok(fs.existsSync(path.join(dir, 'supabase/functions/eventos-inbox/index.ts')));
  assert.ok(!fs.existsSync(path.join(dir, 'supabase/functions/testes')));
});

test('check-migrations.mjs próprio do sistema é mantido; a cópia antiga do kit é trocada', () => {
  const dir = sistemaDeTeste();
  const alvo = path.join(dir, 'scripts', 'check-migrations.mjs');
  const doKit = fs.readFileSync(path.join(RAIZ, 'scripts/check-migrations.mjs'), 'utf8');
  assert.equal(fs.readFileSync(alvo, 'utf8'), doKit);

  fs.writeFileSync(alvo, '// verificação do próprio sistema\n');
  sincronizar({ raizDestino: dir, permitirSujo: true });
  assert.equal(fs.readFileSync(alvo, 'utf8'), '// verificação do próprio sistema\n');

  const versoes = execFileSync('git', ['log', '--format=%H', '--', 'scripts/check-migrations.mjs'], { cwd: RAIZ, encoding: 'utf8' }).trim().split('\n');
  const antiga = execFileSync('git', ['show', `${versoes.at(-1)}:scripts/check-migrations.mjs`], { cwd: RAIZ, encoding: 'utf8' });
  fs.writeFileSync(alvo, antiga);
  sincronizar({ raizDestino: dir, permitirSujo: true });
  assert.equal(fs.readFileSync(alvo, 'utf8'), doKit);
});

test('--pastas=src copia só a tela: nada de edge nem migration no sistema', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promo-tarefas-host-'));
  const lock = sincronizar({ raizDestino: dir, permitirSujo: true, pastas: ['src'] });
  assert.deepEqual(Object.keys(lock.pastas), ['src']);
  assert.ok(!fs.existsSync(path.join(dir, 'supabase')));
  assert.deepEqual(conferir(dir), []);
  assert.throws(() => sincronizar({ raizDestino: dir, permitirSujo: true, pastas: ['nada'] }), /pastas desconhecidas/);
});

test('editar a edge copiada também reprova', () => {
  const dir = sistemaDeTeste();
  fs.appendFileSync(path.join(dir, 'supabase/functions/_shared/promo-tarefas/assinatura.ts'), '// x\n');
  assert.deepEqual(conferir(dir), ['supabase/functions/_shared/promo-tarefas/assinatura.ts: editado']);
});

test('editar um arquivo da cópia reprova e diz qual', () => {
  const dir = sistemaDeTeste();
  fs.appendFileSync(path.join(dir, VENDOR, 'hooks/tasks/workItemMachine.ts'), '\n// edição local\n');
  assert.deepEqual(conferir(dir), [`${VENDOR}/hooks/tasks/workItemMachine.ts: editado`]);
});

test('criar ou apagar arquivo na cópia reprova', () => {
  const dir = sistemaDeTeste();
  fs.writeFileSync(path.join(dir, VENDOR, 'extra.ts'), 'export {};\n');
  fs.rmSync(path.join(dir, VENDOR, 'adapter.ts'));
  const problemas = conferir(dir);
  assert.ok(problemas.includes(`${VENDOR}/adapter.ts: apagado`));
  assert.ok(problemas.includes(`${VENDOR}/extra.ts: criado fora do promo-tarefas`));
});

test('CRLF do Windows não conta como edição', () => {
  const dir = sistemaDeTeste();
  const arq = path.join(dir, VENDOR, 'adapter.ts');
  fs.writeFileSync(arq, fs.readFileSync(arq, 'utf8').replace(/\n/g, '\r\n'));
  assert.deepEqual(conferir(dir), []);
});

test('a checagem copiada roda sozinha no sistema e sai 1 quando a cópia foi editada', () => {
  const dir = sistemaDeTeste();
  const script = path.join(dir, 'scripts', 'check-promo-tarefas.mjs');
  assert.equal(spawnSync(process.execPath, [script], { cwd: dir }).status, 0);
  fs.appendFileSync(path.join(dir, VENDOR, 'adapter.ts'), '// x\n');
  const r = spawnSync(process.execPath, [script], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /adapter\.ts: editado/);
});

test('sem lock a checagem reprova', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promo-tarefas-vazio-'));
  assert.equal(conferir(dir).length, 1);
});

test('vendor-sync recusa árvore suja sem --permitir-sujo', () => {
  // Mesmas pastas que `sincronizar` vigia: a checagem tem de olhar o que o
  // código olha, senão uma árvore suja só em `edge/testes` reprova este teste.
  const sujo = execFileSync('git', ['status', '--porcelain', '--', ...Object.keys(PASTAS), 'VERSION'], { cwd: RAIZ, encoding: 'utf8' }).trim();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promo-tarefas-host-'));
  if (sujo) assert.throws(() => sincronizar({ raizDestino: dir }), /não commitadas/);
  else assert.doesNotThrow(() => sincronizar({ raizDestino: dir }));
});

test('isolamento: nenhum arquivo de produção fora de src/adapters importa Supabase', () => {
  assert.deepEqual(verificar(path.join(RAIZ, 'src')), []);
});

test('isolamento: a checagem pega import de Supabase e @/ fora do contrato', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promo-tarefas-iso-'));
  fs.mkdirSync(path.join(dir, 'hooks'));
  fs.writeFileSync(path.join(dir, 'hooks', 'x.ts'), "import { supabase } from '@/integrations/supabase/client';\nimport { cn } from '@/lib/utils';\n");
  const problemas = verificar(dir);
  assert.equal(problemas.length, 2);
  assert.ok(problemas.some((p) => p.includes('Supabase só em src/adapters/')));
  assert.ok(problemas.some((p) => p.includes('fora do contrato do hospedeiro')));
});
