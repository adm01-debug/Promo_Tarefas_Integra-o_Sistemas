import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(AQUI, '..');
const MANIFESTO = path.join(AQUI, 'gerar-manifesto.mjs');
const COPIA = path.join(AQUI, 'check-promo-tarefas.mjs');
const PR = path.join(AQUI, 'check-pr.mjs');
const sha = (t) => crypto.createHash('sha256').update(t, 'binary').digest('hex');

function rodar(script, args, cwd = RAIZ) {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', cwd });
  return { codigo: r.status, saida: `${r.stdout}${r.stderr}` };
}

function git(args, cwd) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** Kit de mentira: um repo git com VERSION, um arquivo copiavel e o manifesto. */
function kitFalso() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-'));
  fs.mkdirSync(path.join(base, 'src'));
  fs.writeFileSync(path.join(base, 'src', 'a.ts'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(base, 'VERSION'), '0.1.0\n');
  assert.equal(rodar(MANIFESTO, ['--raiz', base]).codigo, 0);
  git(['init', '-q', '-b', 'main'], base);
  git(['add', '-A'], base);
  git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'base'], base);
  return base;
}

function comitar(base, mensagem) {
  git(['add', '-A'], base);
  git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', mensagem], base);
}

test('manifesto da VERSION atual bate com o disco do proprio kit', () => {
  const r = rodar(MANIFESTO, ['--check']);
  assert.equal(r.codigo, 0, r.saida);
  assert.match(r.saida, /bate com o disco/);
});

test('arquivo copiavel editado sem regravar o manifesto reprova', () => {
  const base = kitFalso();
  fs.writeFileSync(path.join(base, 'src', 'a.ts'), 'export const a = 2;\n');
  const r = rodar(MANIFESTO, ['--check', '--raiz', base]);
  assert.equal(r.codigo, 1);
  assert.match(r.saida, /ERRO manifesto_divergente src\/a\.ts: editado/);
});

test('sem manifesto da VERSION declarada reprova', () => {
  const base = kitFalso();
  fs.rmSync(path.join(base, 'manifesto', '0.1.0.json'));
  const r = rodar(MANIFESTO, ['--check', '--raiz', base]);
  assert.equal(r.codigo, 1);
  assert.match(r.saida, /ERRO manifesto_ausente 0\.1\.0/);
});

test('mudar arquivo copiavel sem subir a VERSION reprova no CI', () => {
  const base = kitFalso();
  fs.writeFileSync(path.join(base, 'src', 'a.ts'), 'export const a = 2;\n');
  assert.equal(rodar(MANIFESTO, ['--raiz', base]).codigo, 0); // regrava o manifesto da MESMA versao
  comitar(base, 'mexe no copiavel sem subir versao');
  const r = rodar(MANIFESTO, ['--ci', '--base', 'main~1', '--raiz', base]);
  assert.equal(r.codigo, 1, r.saida);
  assert.match(r.saida, /ERRO versao_nao_subiu 0\.1\.0 com 1 arquivo\(s\) copiavel\(is\) mudado\(s\): src\/a\.ts/);
});

test('mudar arquivo copiavel subindo a VERSION e publicando o manifesto passa', () => {
  const base = kitFalso();
  fs.writeFileSync(path.join(base, 'src', 'a.ts'), 'export const a = 2;\n');
  fs.writeFileSync(path.join(base, 'VERSION'), '0.2.0\n');
  assert.equal(rodar(MANIFESTO, ['--raiz', base]).codigo, 0);
  comitar(base, 'sobe versao e publica manifesto');
  const r = rodar(MANIFESTO, ['--ci', '--base', 'main~1', '--raiz', base]);
  assert.equal(r.codigo, 0, r.saida);
});

test('alterar manifesto de versao ja publicada reprova no CI', () => {
  const base = kitFalso();
  const caminho = path.join(base, 'manifesto', '0.1.0.json');
  const m = JSON.parse(fs.readFileSync(caminho, 'utf8'));
  m.pastas.src.arquivos['src/a.ts'] = 'mentira';
  fs.writeFileSync(caminho, `${JSON.stringify(m, null, 2)}\n`);
  comitar(base, 'reescreve manifesto publicado');
  const r = rodar(MANIFESTO, ['--ci', '--base', 'main~1', '--raiz', base]);
  assert.equal(r.codigo, 1);
  assert.match(r.saida, /ERRO manifesto_imutavel manifesto\/0\.1\.0\.json/);
});

/** Consumidor de mentira: so o lock e a pasta de destino da copia. */
function consumidorFalso(versao, conteudo) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'consumidor-'));
  fs.mkdirSync(path.join(base, 'vendor', 'src'), { recursive: true });
  fs.writeFileSync(path.join(base, 'vendor', 'src', 'a.ts'), conteudo);
  fs.writeFileSync(path.join(base, '.promo-tarefas.lock'), JSON.stringify({
    versao, commit: 'abc', pastas: { src: { destino: 'vendor/src', hash: 'x', arquivos: { 'a.ts': sha(conteudo) } } },
  }, null, 2));
  return base;
}

/** Kit de mentira só com os manifestos, para a conferencia da copia. */
function kitComManifestos(versaoAtual, manifestos) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-man-'));
  fs.mkdirSync(path.join(base, 'manifesto'));
  fs.writeFileSync(path.join(base, 'VERSION'), `${versaoAtual}\n`);
  for (const [versao, conteudo] of Object.entries(manifestos)) {
    fs.writeFileSync(path.join(base, 'manifesto', `${versao}.json`), JSON.stringify({
      versao, pastas: { src: { destino: 'vendor/src', hash: 'x', arquivos: { 'a.ts': sha(conteudo) } } },
    }, null, 2));
  }
  return base;
}

test('copia igual ao manifesto da versao declarada passa', () => {
  const sistema = consumidorFalso('0.1.0', 'export const a = 1;\n');
  const kit = kitComManifestos('0.1.0', { '0.1.0': 'export const a = 1;\n' });
  const r = rodar(COPIA, [sistema, '--kit', kit]);
  assert.equal(r.codigo, 0, r.saida);
});

test('copia editada localmente sai 1 com hash_divergente nomeando o arquivo', () => {
  const sistema = consumidorFalso('0.1.0', 'export const a = 1; // editado\n');
  const kit = kitComManifestos('0.1.0', { '0.1.0': 'export const a = 1;\n' });
  const r = rodar(COPIA, [sistema, '--kit', kit]);
  assert.equal(r.codigo, 1);
  assert.match(r.saida, /ERRO hash_divergente src\/a\.ts/);
});

test('copia atrasada em relacao ao kit sai 1 com kit_atrasado e os arquivos', () => {
  const sistema = consumidorFalso('0.1.0', 'export const a = 1;\n');
  const kit = kitComManifestos('0.2.0', {
    '0.1.0': 'export const a = 1;\n',
    '0.2.0': 'export const a = 2;\n',
  });
  const r = rodar(COPIA, [sistema, '--kit', kit]);
  assert.equal(r.codigo, 1);
  assert.match(r.saida, /ERRO kit_atrasado 0\.1\.0 < 0\.2\.0: src\/a\.ts/);
});

/** Kit que publica `src` e `sql`; o consumidor de mentira só recebeu `src`. */
function kitComDuasPastas(versaoAtual, manifestos) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-man-'));
  fs.mkdirSync(path.join(base, 'manifesto'));
  fs.writeFileSync(path.join(base, 'VERSION'), `${versaoAtual}\n`);
  for (const [versao, { src, sql }] of Object.entries(manifestos)) {
    fs.writeFileSync(path.join(base, 'manifesto', `${versao}.json`), JSON.stringify({
      versao,
      pastas: {
        src: { destino: 'vendor/src', hash: 'x', arquivos: { 'a.ts': sha(src) } },
        sql: { destino: 'vendor/sql', hash: 'x', arquivos: { 'modelo.sql': sha(sql) } },
      },
    }, null, 2));
  }
  return base;
}

test('pasta do kit que o sistema nunca recebeu (fora do lock) nao e acusada', () => {
  const sistema = consumidorFalso('0.1.0', 'export const a = 1;\n');
  const kit = kitComDuasPastas('0.1.0', { '0.1.0': { src: 'export const a = 1;\n', sql: 'select 1;\n' } });
  const r = rodar(COPIA, [sistema, '--kit', kit]);
  assert.equal(r.codigo, 0, r.saida);
});

test('arquivo do escopo do lock editado ou apagado continua acusado, e so ele', () => {
  const kit = kitComDuasPastas('0.1.0', { '0.1.0': { src: 'export const a = 1;\n', sql: 'select 1;\n' } });
  const editado = rodar(COPIA, [consumidorFalso('0.1.0', 'export const a = 1; // editado\n'), '--kit', kit]);
  assert.equal(editado.codigo, 1);
  assert.match(editado.saida, /ERRO hash_divergente src\/a\.ts/);
  assert.doesNotMatch(editado.saida, /sql\//);

  const sistema = consumidorFalso('0.1.0', 'export const a = 1;\n');
  fs.rmSync(path.join(sistema, 'vendor', 'src', 'a.ts'));
  const apagado = rodar(COPIA, [sistema, '--kit', kit]);
  assert.equal(apagado.codigo, 1);
  assert.match(apagado.saida, /ERRO hash_divergente src\/a\.ts \(apagado na cópia\)/);
  assert.doesNotMatch(apagado.saida, /sql\//);
});

test('lock sem pastas (formato antigo) confere o manifesto inteiro, como antes', () => {
  const sistema = consumidorFalso('0.1.0', 'export const a = 1;\n');
  fs.writeFileSync(path.join(sistema, '.promo-tarefas.lock'), JSON.stringify({ versao: '0.1.0', commit: 'abc' }));
  const kit = kitComDuasPastas('0.1.0', { '0.1.0': { src: 'export const a = 1;\n', sql: 'select 1;\n' } });
  const r = rodar(COPIA, [sistema, '--kit', kit]);
  assert.equal(r.codigo, 1);
  assert.match(r.saida, /ERRO hash_divergente sql\/modelo\.sql \(apagado na cópia\)/);
  assert.doesNotMatch(r.saida, /src\/a\.ts/);
});

test('pasta que o lock declara e o manifesto nao publica reprova', () => {
  const sistema = consumidorFalso('0.1.0', 'export const a = 1;\n');
  const kit = kitComManifestos('0.1.0', { '0.1.0': 'export const a = 1;\n' });
  const lock = JSON.parse(fs.readFileSync(path.join(sistema, '.promo-tarefas.lock'), 'utf8'));
  lock.pastas.inventada = { destino: 'vendor/inventada', hash: 'x', arquivos: {} };
  fs.writeFileSync(path.join(sistema, '.promo-tarefas.lock'), JSON.stringify(lock));
  const r = rodar(COPIA, [sistema, '--kit', kit]);
  assert.equal(r.codigo, 1);
  assert.match(r.saida, /ERRO pasta_ausente_no_manifesto inventada/);
});

test('kit_atrasado lista so o que mudou no escopo e diz como atualizar a copia', () => {
  const sistema = consumidorFalso('0.1.0', 'export const a = 1;\n');
  const kit = kitComDuasPastas('0.2.0', {
    '0.1.0': { src: 'export const a = 1;\n', sql: 'select 1;\n' },
    '0.2.0': { src: 'export const a = 2;\n', sql: 'select 2;\n' },
  });
  const r = rodar(COPIA, [sistema, '--kit', kit]);
  assert.equal(r.codigo, 1);
  assert.match(r.saida, /ERRO kit_atrasado 0\.1\.0 < 0\.2\.0: src\/a\.ts\n/);
  assert.match(r.saida, /node scripts\/vendor-sync\.mjs .+ --pastas=src\n/);
});

test('--kit sem caminho sai 2 e mostra o uso', () => {
  const r = rodar(COPIA, [consumidorFalso('0.1.0', 'export const a = 1;\n'), '--kit']);
  assert.equal(r.codigo, 2);
  assert.match(r.saida, /uso: node scripts\/check-promo-tarefas\.mjs \[raiz-do-sistema\] --kit </);
});

test('o kit real gera uma copia que passa pela conferencia de manifesto', () => {
  const destino = fs.mkdtempSync(path.join(os.tmpdir(), 'vendor-'));
  assert.equal(rodar(path.join(AQUI, 'vendor-sync.mjs'), [destino]).codigo, 0);
  const r = rodar(COPIA, [destino, '--kit', RAIZ]);
  assert.equal(r.codigo, 0, r.saida);
});

/** Guarda de PR, sem rede: os dados vêm de um arquivo. */
function dadosPr(pr, abertas) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-'));
  const caminho = path.join(base, 'dados.json');
  fs.writeFileSync(caminho, JSON.stringify({ pr, abertas }));
  return caminho;
}

test('PR sem colisao e com uma linha Etapa passa', () => {
  const d = dadosPr(
    { number: 14, body: 'Etapa: E012\n\ncorpo', arquivos: ['scripts/a.mjs'] },
    [{ number: 13, body: 'Etapa: E011', arquivos: ['scripts/b.mjs'] }],
  );
  const r = rodar(PR, ['--dados', d]);
  assert.equal(r.codigo, 0, r.saida);
  assert.match(r.saida, /PR #14 ok \(E012/);
});

test('PR que toca arquivo de outra PR aberta reprova nomeando o numero', () => {
  const d = dadosPr(
    { number: 14, body: 'Etapa: E012', arquivos: ['scripts/a.mjs', 'README.md'] },
    [{ number: 13, body: 'Etapa: E011', arquivos: ['README.md'] }],
  );
  const r = rodar(PR, ['--dados', d]);
  assert.equal(r.codigo, 1);
  assert.match(r.saida, /ERRO arquivo_em_pr_aberta README\.md #13/);
});

test('PR sem a linha Etapa reprova com etapa_ausente', () => {
  const d = dadosPr({ number: 14, body: 'corpo sem etapa', arquivos: [] }, []);
  const r = rodar(PR, ['--dados', d]);
  assert.equal(r.codigo, 1);
  assert.match(r.saida, /ERRO etapa_ausente/);
});

test('PR com duas linhas Etapa tambem reprova com etapa_ausente', () => {
  const d = dadosPr({ number: 14, body: 'Etapa: E012\nEtapa: E013', arquivos: [] }, []);
  const r = rodar(PR, ['--dados', d]);
  assert.equal(r.codigo, 1);
  assert.match(r.saida, /ERRO etapa_ausente \(encontrei 2 linha/);
});

test('etapa ja declarada em outra PR aberta reprova com etapa_duplicada', () => {
  const d = dadosPr(
    { number: 14, body: 'Etapa: E012', arquivos: ['scripts/a.mjs'] },
    [{ number: 9, body: 'corpo\nEtapa: E012\nfim', arquivos: ['scripts/z.mjs'] }],
  );
  const r = rodar(PR, ['--dados', d]);
  assert.equal(r.codigo, 1);
  assert.match(r.saida, /ERRO etapa_duplicada #9 \(E012\)/);
});
