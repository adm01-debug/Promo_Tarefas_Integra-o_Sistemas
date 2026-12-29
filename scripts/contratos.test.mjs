// node --test scripts/*.test.mjs — check-contratos (registro central de contratos de evento).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { verificar } from './check-contratos.mjs';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Cópia descartável de `contratos/` + da trava, para mexer sem sujar o repo. */
function copia() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promo-contratos-'));
  fs.cpSync(path.join(RAIZ, 'contratos'), path.join(dir, 'contratos'), { recursive: true });
  return dir;
}

function lerRegistro(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'contratos/registro.json'), 'utf8'));
}
function gravarRegistro(dir, registro) {
  fs.writeFileSync(path.join(dir, 'contratos/registro.json'), JSON.stringify(registro, null, 2) + '\n');
}
function caminhoSchema(dir, tipo) {
  return path.join(dir, `contratos/eventos/${tipo}/v1.json`);
}

test('o repo está coerente: nenhum problema e 117 contratos (64 até a 0.22.0, 33 da 0.23.0, 1 da 0.23.1, 1 da 0.23.2, 5 da 0.23.3 e 13 da 0.23.4, cada um com exemplo)', () => {
  const r = verificar(RAIZ);
  assert.deepEqual(r.problemas, []);
  assert.equal(r.tipos, 117);
});

test('ponte de tarefas: 4 contratos novos para o Task Gifts e o Zapp, com chave; v1 intocada', () => {
  const registro = lerRegistro(RAIZ);
  const achar = (tipo, versao) => registro.eventos.find((e) => e.tipo === tipo && e.versao === versao);
  const esperados = [
    ['tarefa.concluida', 2, 'tarefa:{id}:v{versao}'],
    ['tarefa.cancelada', 2, 'tarefa:{id}:v{versao}'],
    ['tarefa.reaberta', 1, 'tarefa:{id}:v{versao}'],
    ['tarefa.atrasada', 1, 'tarefa:{id}:atraso:{dia}'],
  ];
  for (const [tipo, versao, chave] of esperados) {
    const e = achar(tipo, versao);
    assert.ok(e, `${tipo} v${versao} nao registrado`);
    assert.equal(e.evento_matriz, 46);
    assert.deepEqual(e.destinos, ['Task_Gifts_V2', 'Zapp_Web_V2', 'Promo_360']);
    assert.equal(e.chave_negocio, chave);
  }
  // A v1 segue registrada como era (Zapp + Promo_360) e a trava ainda a protege.
  assert.deepEqual(achar('tarefa.concluida', 1).destinos, ['Zapp_Web_V2', 'Promo_360']);
  const lock = JSON.parse(fs.readFileSync(path.join(RAIZ, 'contratos/compat.lock.json'), 'utf8'));
  assert.ok(lock['tarefa.concluida@1'] && lock['tarefa.concluida@2'] && lock['tarefa.atrasada@1']);
  assert.ok(!lock['tarefa.concluida@1'].obrigatorios.includes('tarefa.concluida.dados.concluida_em'));
});

test('ponte de tarefas: tirar um campo da v2 depois de travada e incompativel', () => {
  const dir = copia();
  const alvo = path.join(dir, 'contratos/eventos/tarefa.atrasada/v1.json');
  const schema = JSON.parse(fs.readFileSync(alvo, 'utf8'));
  delete schema.properties.dados.properties.dias_uteis_atraso;
  schema.properties.dados.required = schema.properties.dados.required.filter((c) => c !== 'dias_uteis_atraso');
  fs.writeFileSync(alvo, JSON.stringify(schema, null, 2));
  const r = verificar(dir);
  assert.ok(
    r.problemas.some((p) => p.includes('incompativel tarefa.atrasada@1') && p.includes('dias_uteis_atraso')),
    r.problemas.join(' | '),
  );
});

test('o pacote da edge está em dia com contratos/ (a edge não lê disco)', () => {
  const r = verificar(RAIZ);
  const atual = fs.readFileSync(path.join(RAIZ, 'edge/_shared/promo-tarefas/contratos.gerado.ts'), 'utf8');
  assert.equal(atual, r.pacote, 'rode: node scripts/check-contratos.mjs --gravar');
});

test('tipo no registro sem schema no disco: tipo_sem_schema <tipo>', () => {
  const dir = copia();
  fs.rmSync(path.join(dir, 'contratos/eventos/pedido.cancelado'), { recursive: true });
  const r = verificar(dir);
  assert.ok(r.problemas.includes('tipo_sem_schema pedido.cancelado'), r.problemas.join(' | '));
});

test('schema no disco que ninguém registrou: schema_sem_registro', () => {
  const dir = copia();
  const registro = lerRegistro(dir);
  registro.eventos = registro.eventos.filter((e) => e.tipo !== 'triagem.ok');
  gravarRegistro(dir, registro);
  const r = verificar(dir);
  assert.ok(r.problemas.includes('schema_sem_registro triagem.ok v1'), r.problemas.join(' | '));
});

test('required de campo que não está em properties é reprovado com o tipo no erro', () => {
  const dir = copia();
  const alvo = caminhoSchema(dir, 'nf.autorizada');
  const schema = JSON.parse(fs.readFileSync(alvo, 'utf8'));
  delete schema.properties.dados.properties.chave;          // some a propriedade, fica o required
  fs.writeFileSync(alvo, JSON.stringify(schema, null, 2));
  const r = verificar(dir);
  assert.ok(
    r.problemas.some((p) => p.startsWith('nf.autorizada') && p.includes("required 'chave'")),
    r.problemas.join(' | '),
  );
});

test('palavra de JSON Schema fora do subconjunto do validador é reprovada', () => {
  const dir = copia();
  const alvo = caminhoSchema(dir, 'triagem.ok');
  const schema = JSON.parse(fs.readFileSync(alvo, 'utf8'));
  schema.properties.dados.properties.quantidade_aprovada.exclusiveMinimum = 0;
  fs.writeFileSync(alvo, JSON.stringify(schema, null, 2));
  const r = verificar(dir);
  assert.ok(
    r.problemas.some((p) => p.includes('keyword_nao_suportada exclusiveMinimum')),
    r.problemas.join(' | '),
  );
});

test('evento sem id obrigatório é reprovado (não casa com documento nenhum)', () => {
  const dir = copia();
  const alvo = caminhoSchema(dir, 'champions.pedido.status');
  const schema = JSON.parse(fs.readFileSync(alvo, 'utf8'));
  schema.properties.ids.required = [];
  fs.writeFileSync(alvo, JSON.stringify(schema, null, 2));
  const r = verificar(dir);
  assert.ok(r.problemas.some((p) => p.includes('nenhum id obrigatorio')), r.problemas.join(' | '));
});

test('id que não termina em _id é reprovado em ids', () => {
  const dir = copia();
  const alvo = caminhoSchema(dir, 'os.aberta');
  const schema = JSON.parse(fs.readFileSync(alvo, 'utf8'));
  schema.properties.ids.properties.pedido = { type: 'string', minLength: 1 };
  fs.writeFileSync(alvo, JSON.stringify(schema, null, 2));
  const r = verificar(dir);
  assert.ok(r.problemas.some((p) => p.includes("id 'pedido' nao termina em _id")), r.problemas.join(' | '));
});

// --- compatibilidade dentro da mesma versão ---
test('campo obrigatório novo na mesma versão é incompatível', () => {
  const dir = copia();
  const alvo = caminhoSchema(dir, 'compra.emitida');
  const schema = JSON.parse(fs.readFileSync(alvo, 'utf8'));
  schema.properties.dados.properties.moeda = { type: 'string', minLength: 1 };
  schema.properties.dados.required.push('moeda');
  fs.writeFileSync(alvo, JSON.stringify(schema, null, 2));
  const r = verificar(dir);
  assert.ok(
    r.problemas.some((p) => p.includes('incompativel compra.emitida@1') && p.includes('moeda')),
    r.problemas.join(' | '),
  );
});

test('obrigatório dentro de lista nova: passa se a lista é opcional, reprova se ela é obrigatória', () => {
  const dir = copia();
  const alvo = caminhoSchema(dir, 'compra.emitida');
  const schema = JSON.parse(fs.readFileSync(alvo, 'utf8'));
  schema.properties.dados.properties.volumes = {
    type: 'array',
    items: { type: 'object', required: ['peso'], properties: { peso: { type: 'number' } }, additionalProperties: false },
  };
  fs.writeFileSync(alvo, JSON.stringify(schema, null, 2));
  assert.deepEqual(verificar(dir).problemas.filter((p) => p.startsWith('incompativel')), []);

  schema.properties.dados.required.push('volumes');
  fs.writeFileSync(alvo, JSON.stringify(schema, null, 2));
  assert.ok(verificar(dir).problemas.some((p) => p.startsWith('incompativel compra.emitida@1') && p.includes('volumes')));
});

test('propriedade que desaparece na mesma versão é incompatível', () => {
  const dir = copia();
  const alvo = caminhoSchema(dir, 'pedido.entregue');
  const schema = JSON.parse(fs.readFileSync(alvo, 'utf8'));
  delete schema.properties.dados.properties.comprovante_url;
  fs.writeFileSync(alvo, JSON.stringify(schema, null, 2));
  const r = verificar(dir);
  assert.ok(
    r.problemas.some((p) => p.includes('incompativel pedido.entregue@1') && p.includes('comprovante_url')),
    r.problemas.join(' | '),
  );
});

test('valor de enum que desaparece na mesma versão é incompatível', () => {
  const dir = copia();
  const alvo = caminhoSchema(dir, 'pedido.cancelado');
  const schema = JSON.parse(fs.readFileSync(alvo, 'utf8'));
  const enumAtual = schema.properties.dados.properties.destino_do_sinal.enum;
  schema.properties.dados.properties.destino_do_sinal.enum = enumAtual.filter((v) => v !== 'retido');
  fs.writeFileSync(alvo, JSON.stringify(schema, null, 2));
  const r = verificar(dir);
  assert.ok(
    r.problemas.some((p) => p.includes('incompativel pedido.cancelado@1') && p.includes('retido')),
    r.problemas.join(' | '),
  );
});

test("format 'date' é conferido pelo validador; formato que ele não confere é reprovado", () => {
  const dir = copia();
  const alvo = caminhoSchema(dir, 'pedido.prazo_iniciado');
  const schema = JSON.parse(fs.readFileSync(alvo, 'utf8'));
  assert.equal(schema.properties.dados.properties.entrega_prometida_ate.format, 'date');
  assert.deepEqual(verificar(dir).problemas, []);
  schema.properties.dados.properties.entrega_prometida_ate.format = 'time';
  fs.writeFileSync(alvo, JSON.stringify(schema, null, 2));
  const r = verificar(dir);
  assert.ok(r.problemas.some((p) => p.includes("format nao conferido 'time'")), r.problemas.join(' | '));
});

test('propriedade opcional nova na mesma versão é compatível', () => {
  const dir = copia();
  const alvo = caminhoSchema(dir, 'compra.emitida');
  const schema = JSON.parse(fs.readFileSync(alvo, 'utf8'));
  schema.properties.dados.properties.incoterm = { type: 'string', minLength: 1 };
  fs.writeFileSync(alvo, JSON.stringify(schema, null, 2));
  const r = verificar(dir);
  assert.deepEqual(r.problemas, []);
});

// --- a saída de processo que o aceite da etapa cobra ---
test('o script sai 0 no repo e 1 com o tipo no stderr quando falta o schema', () => {
  const ok = spawnSync(process.execPath, ['scripts/check-contratos.mjs'], { cwd: RAIZ, encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /117 contrato\(s\) conferido\(s\)/);

  const dir = copia();
  fs.cpSync(path.join(RAIZ, 'scripts'), path.join(dir, 'scripts'), { recursive: true });
  fs.cpSync(path.join(RAIZ, 'edge'), path.join(dir, 'edge'), { recursive: true });
  fs.rmSync(path.join(dir, 'contratos/eventos/pedido.cancelado'), { recursive: true });
  const ruim = spawnSync(process.execPath, ['scripts/check-contratos.mjs'], { cwd: dir, encoding: 'utf8' });
  assert.equal(ruim.status, 1);
  assert.match(ruim.stderr, /tipo_sem_schema pedido\.cancelado/);
});

// Versionamento: versao descontinuada (continua aceita; os receptores avisam).
function marcar(dir, tipo, versao, descontinuado) {
  const registro = lerRegistro(dir);
  registro.eventos.find((e) => e.tipo === tipo && e.versao === versao).descontinuado = descontinuado;
  gravarRegistro(dir, registro);
}

test('descontinuado valido: sem problema, e o pacote gerado da edge carrega a marca', () => {
  const dir = copia();
  const marca = { desde: '2026-12-01', remover_apos: '2027-06-30', substituto: 2 };
  marcar(dir, 'tarefa.concluida', 1, marca);
  const r = verificar(dir);
  // So o pacote fica velho (a copia nao regrava a edge); nenhum problema da marca.
  assert.deepEqual(r.problemas.filter((p) => !p.startsWith('pacote_velho')), []);
  assert.ok(r.pacote.includes('"descontinuado": {'), 'marca fora do pacote');
  assert.ok(r.pacote.includes('descontinuado?: Descontinuacao;'), 'tipo da marca fora do pacote');
  // A versao segue na trava: descontinuar nao e remover.
  assert.ok(r.digitais['tarefa.concluida@1']);
});

test('descontinuado invalido: data, ordem, substituto e campos sao conferidos', () => {
  const casos = [
    [null, 'tem de ser objeto'],
    [{ desde: '2026-12-01', remover_apos: '2027-06-30', substituto: 2, motivo: 'x' }, "campo desconhecido 'motivo'"],
    [{ desde: '01/12/2026', remover_apos: '2027-06-30', substituto: 2 }, "'desde' tem de ser data"],
    [{ desde: '2026-12-01', remover_apos: '2027-02-30', substituto: 2 }, "'remover_apos' tem de ser data"],
    [{ desde: '2027-06-30', remover_apos: '2027-06-30', substituto: 2 }, "'remover_apos' tem de ser depois"],
    [{ desde: '2026-12-01', remover_apos: '2027-06-30', substituto: 1 }, "'substituto' tem de ser versao maior"],
    [{ desde: '2026-12-01', remover_apos: '2027-06-30', substituto: 3 }, 'substituto v3 nao esta registrado'],
  ];
  for (const [marca, trecho] of casos) {
    const dir = copia();
    marcar(dir, 'tarefa.concluida', 1, marca);
    const r = verificar(dir);
    assert.ok(
      r.problemas.some((p) => p.startsWith('descontinuado_invalido tarefa.concluida@1') && p.includes(trecho)),
      `${JSON.stringify(marca)}: ${r.problemas.join(' | ')}`,
    );
  }
});

test('a versao mais nova de um tipo nao pode ser descontinuada sem substituta registrada', () => {
  const dir = copia();
  marcar(dir, 'tarefa.concluida', 2, { desde: '2026-12-01', remover_apos: '2027-06-30', substituto: 3 });
  const r = verificar(dir);
  assert.ok(r.problemas.some((p) => p.includes('descontinuado_invalido tarefa.concluida@2')), r.problemas.join(' | '));
});

test('substituto de outro tipo: aceito quando registrado, recusado quando nao existe ou e o proprio tipo', () => {
  const marca = (substituto_tipo, substituto) => ({ desde: '2026-12-01', remover_apos: '2027-06-30', substituto, substituto_tipo });
  const problemas = (m) => {
    const dir = copia();
    marcar(dir, 'os.aberta', 1, m);
    return verificar(dir).problemas.filter((p) => p.startsWith('descontinuado_invalido'));
  };
  assert.deepEqual(problemas(marca('pedido.formalizado', 2)), []);
  assert.match(problemas(marca('pedido.formalizado', 9))[0], /substituto pedido\.formalizado v9 nao esta registrado/);
  assert.match(problemas(marca('os.aberta', 1))[0], /'substituto_tipo' tem de ser outro tipo/);
});

test('contrato sem exemplo e reprovado, e a lista de quem falta so encolhe', () => {
  const dir = copia();
  fs.rmSync(path.join(dir, 'contratos/exemplos/lead.criado'), { recursive: true });
  assert.ok(verificar(dir).problemas.some((p) => p.startsWith('sem_exemplo lead.criado@1')));
  const lista = path.join(dir, 'contratos/exemplos/sem-exemplo.json');
  const atual = JSON.parse(fs.readFileSync(lista, 'utf8'));
  fs.writeFileSync(lista, JSON.stringify({ ...atual, contratos: [...atual.contratos, 'lead.atribuido@1'] }));
  assert.ok(verificar(dir).problemas.some((p) => p.startsWith('exemplo_ja_existe lead.atribuido@1')));
});

test('aviso de publicador único com dois donos no registro é reprovado', () => {
  const dir = copia();
  const registro = lerRegistro(dir);
  registro.eventos.find((e) => e.tipo === 'lead.atribuido').dono = 'Singu_V2 e Promo_Champions_V2.1';
  gravarRegistro(dir, registro);
  assert.ok(verificar(dir).problemas.some((p) => p.startsWith('publicador_unico_divergente lead.atribuido')));
});
