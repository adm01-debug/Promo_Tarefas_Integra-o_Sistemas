import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(AQUI, 'check-migrations.mjs');
const RAIZ = path.resolve(AQUI, '..');
const DDL = 'create table if not exists public.t (id uuid primary key);\n';
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');

/** Monta um repo de mentira com ledger + migrations e devolve os caminhos. */
function cenario(arquivos, ledger = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'check-migrations-'));
  fs.mkdirSync(path.join(base, 'migrations'));
  for (const [nome, sql] of Object.entries(arquivos)) {
    fs.writeFileSync(path.join(base, 'migrations', nome), sql);
  }
  fs.writeFileSync(path.join(base, 'config.toml'), 'project_id = "ref_de_teste"\n');
  const caminho = path.join(base, 'ledger.json');
  fs.writeFileSync(caminho, JSON.stringify({
    confirm_project_ref: 'ref_de_teste',
    migrations_dir: 'migrations',
    config_toml: 'config.toml',
    migrations: [],
    ...ledger,
  }, null, 2));
  return { base, caminho };
}

function rodar(caminhoLedger, extra = []) {
  const r = spawnSync(process.execPath, [
    SCRIPT, '--ledger', caminhoLedger, '--data-commit', '2026-12-11T00:00:00Z', ...extra,
  ], { encoding: 'utf8' });
  return { codigo: r.status, saida: `${r.stdout}${r.stderr}` };
}

test('ledger coerente: sai 0', () => {
  const { caminho } = cenario({ '20261201000000_ok.sql': DDL }, {
    migrations: [{ arquivo: '20261201000000_ok.sql', aplicada_em: null, sha256: sha(DDL) }],
  });
  const r = rodar(caminho);
  assert.equal(r.codigo, 0, r.saida);
  assert.match(r.saida, /1 migration\(s\) conferida\(s\)/);
});

test('arquivo que ninguem registrou reprova (lista fechada)', () => {
  const { caminho } = cenario({ '20261201000000_ok.sql': DDL });
  const r = rodar(caminho);
  assert.equal(r.codigo, 1);
  assert.match(r.saida, /ERRO migration_fora_do_ledger 20261201000000_ok\.sql/);
});

test('dia 32 reprova com data_invalida', () => {
  const { caminho } = cenario({ '20270132000000_dia32.sql': DDL }, {
    migrations: [{ arquivo: '20270132000000_dia32.sql', aplicada_em: null, sha256: sha(DDL) }],
  });
  const r = rodar(caminho);
  assert.equal(r.codigo, 1);
  assert.match(r.saida, /ERRO data_invalida 20270132000000_dia32\.sql data_inexistente/);
});

test('data posterior a do commit reprova', () => {
  const { caminho } = cenario({ '20270101000000_futura.sql': DDL }, {
    migrations: [{ arquivo: '20270101000000_futura.sql', aplicada_em: null, sha256: sha(DDL) }],
  });
  const r = rodar(caminho);
  assert.equal(r.codigo, 1);
  assert.match(r.saida, /ERRO data_invalida 20270101000000_futura\.sql futura_em_relacao_ao_commit/);
});

test('nome sem carimbo de data reprova', () => {
  const { caminho } = cenario({ 'cron.sql': DDL }, {
    migrations: [{ arquivo: 'cron.sql', aplicada_em: null, sha256: sha(DDL) }],
  });
  const r = rodar(caminho);
  assert.equal(r.codigo, 1);
  assert.match(r.saida, /ERRO data_invalida cron\.sql nome_sem_carimbo/);
});

test('corpo so com comentario reprova com migration_vazia', () => {
  const sql = '-- nada aqui\n/* nem aqui */\n';
  const { caminho } = cenario({ '20261201000000_vazia.sql': sql }, {
    migrations: [{ arquivo: '20261201000000_vazia.sql', aplicada_em: null, sha256: sha(sql) }],
  });
  const r = rodar(caminho);
  assert.equal(r.codigo, 1);
  assert.match(r.saida, /ERRO migration_vazia 20261201000000_vazia\.sql/);
});

test('corpo so com select 1 reprova com migration_vazia', () => {
  const sql = '-- placeholder\nSELECT 1;\n';
  const { caminho } = cenario({ '20261201000000_select1.sql': sql }, {
    migrations: [{ arquivo: '20261201000000_select1.sql', aplicada_em: null, sha256: sha(sql) }],
  });
  const r = rodar(caminho);
  assert.equal(r.codigo, 1);
  assert.match(r.saida, /ERRO migration_vazia 20261201000000_select1\.sql/);
});

test('project_ref do ledger diferente do config.toml reprova', () => {
  const { caminho } = cenario({ '20261201000000_ok.sql': DDL }, {
    confirm_project_ref: 'outro_projeto',
    migrations: [{ arquivo: '20261201000000_ok.sql', aplicada_em: null, sha256: sha(DDL) }],
  });
  const r = rodar(caminho);
  assert.equal(r.codigo, 1);
  assert.match(r.saida, /ERRO project_ref_divergente esperado=ref_de_teste obtido=outro_projeto/);
});

test('migration marcada como aplicada nao pode mudar de conteudo', () => {
  const { base, caminho } = cenario({ '20261201000000_aplicada.sql': DDL }, {
    migrations: [{ arquivo: '20261201000000_aplicada.sql', aplicada_em: '2026-12-01T00:00:00Z', sha256: sha(DDL) }],
  });
  assert.equal(rodar(caminho).codigo, 0);
  const alvo = path.join(base, 'migrations', '20261201000000_aplicada.sql');
  fs.writeFileSync(alvo, DDL.replace('public.t', 'public.u')); // 1 byte
  const r = rodar(caminho);
  assert.equal(r.codigo, 1);
  assert.match(r.saida, new RegExp(`ERRO migration_imutavel 20261201000000_aplicada\\.sql sha esperado=${sha(DDL)} obtido=[0-9a-f]{64}`));
});

test('apagar uma linha de DDL de migration aplicada tambem reprova', () => {
  const sql = `${DDL}alter table public.t add column nome text;\n`;
  const { base, caminho } = cenario({ '20261201000000_aplicada.sql': sql }, {
    migrations: [{ arquivo: '20261201000000_aplicada.sql', aplicada_em: '2026-12-01T00:00:00Z', sha256: sha(sql) }],
  });
  fs.writeFileSync(path.join(base, 'migrations', '20261201000000_aplicada.sql'), DDL);
  const r = rodar(caminho);
  assert.equal(r.codigo, 1);
  assert.match(r.saida, /ERRO migration_imutavel 20261201000000_aplicada\.sql/);
});

test('--registrar grava o sha da nova e nunca reescreve o da aplicada', () => {
  const { base, caminho } = cenario({
    '20261201000000_aplicada.sql': DDL,
    '20261202000000_nova.sql': `${DDL}-- nova\n`,
  }, {
    migrations: [{ arquivo: '20261201000000_aplicada.sql', aplicada_em: '2026-12-01T00:00:00Z', sha256: sha(DDL) }],
  });
  fs.writeFileSync(path.join(base, 'migrations', '20261201000000_aplicada.sql'), `${DDL}-- mexido\n`);
  const r = rodar(caminho, ['--registrar']);
  assert.equal(r.codigo, 1, r.saida); // a aplicada mudou: continua reprovando
  const depois = JSON.parse(fs.readFileSync(caminho, 'utf8')).migrations;
  assert.equal(depois.length, 2);
  assert.equal(depois.find((m) => m.arquivo === '20261201000000_aplicada.sql').sha256, sha(DDL));
  assert.equal(
    depois.find((m) => m.arquivo === '20261202000000_nova.sql').sha256,
    sha(`${DDL}-- nova\n`),
  );
});

test('fixtures do repo: data_invalida e migration_vazia aparecem juntas', () => {
  const r = spawnSync(process.execPath, [
    SCRIPT, '--ledger', 'scripts/fixtures/ledger.json', '--data-commit', '2027-12-31T00:00:00Z',
  ], { encoding: 'utf8', cwd: RAIZ });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /ERRO data_invalida 20270132000000_dia_invalido\.sql/);
  assert.match(r.stderr, /ERRO migration_vazia 20261231000000_vazia\.sql/);
});
