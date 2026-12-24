import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { conferir } from './check-versao.mjs';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(AQUI, 'check-versao.mjs');

function kitFalso(versao, pacote) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'versao-'));
  fs.writeFileSync(path.join(base, 'VERSION'), `${versao}\n`);
  fs.writeFileSync(path.join(base, 'package.json'), JSON.stringify({ name: 'x', version: pacote }));
  return base;
}

test('aceita quando package.json e VERSION batem', () => {
  assert.equal(conferir(kitFalso('0.20.1', '0.20.1')), null);
});

test('reprova quando o package.json ficou atrasado, como estava em 0.10.1', () => {
  assert.equal(conferir(kitFalso('0.20.1', '0.10.1')), 'versao_divergente 0.10.1 0.20.1');
});

test('saida 1 e a divergencia nomeada', () => {
  const r = spawnSync(process.execPath, [SCRIPT, kitFalso('0.20.1', '0.10.1')], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /versao_divergente 0\.10\.1 0\.20\.1/);
});
