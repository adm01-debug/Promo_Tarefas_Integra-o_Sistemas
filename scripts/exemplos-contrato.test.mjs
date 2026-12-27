/**
 * Exemplos dos contratos (0.23.0): `contratos/exemplos/<tipo>/v<n>.json` traz um
 * payload que TEM de passar e um que TEM de ser recusado, com o campo culpado.
 *
 * Usa o validador que as edges usam (contrato.ts, que o Node carrega direto), não
 * uma cópia da regra: exemplo que passa aqui passa no recebedor em `exigir`.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(RAIZ, 'contratos/exemplos');
const { validarContrato } = await import('../edge/_shared/promo-tarefas/contrato.ts');
const { conferirFormatoDeclarado, padraoDaChave } = await import('../edge/_shared/promo-tarefas/chaveNegocio.ts');
const registro = JSON.parse(fs.readFileSync(path.join(RAIZ, 'contratos/registro.json'), 'utf8'));

const exemplos = fs.readdirSync(DIR).filter((t) => t !== 'sem-exemplo.json').flatMap((tipo) =>
  fs.readdirSync(path.join(DIR, tipo)).map((arquivo) => ({
    chave: `${tipo}@${arquivo.slice(1, -5)}`,
    ...JSON.parse(fs.readFileSync(path.join(DIR, tipo, arquivo), 'utf8')),
  })));

test('há exemplo para os 33 contratos da 0.23.0', () => {
  assert.ok(exemplos.length >= 33, `só ${exemplos.length}`);
});

for (const e of exemplos) {
  test(`${e.chave}: o exemplo válido passa e o inválido é recusado pelo campo que ele diz`, () => {
    assert.equal(`${e.tipo}@${e.versao}`, e.chave);
    assert.deepEqual(validarContrato(e.tipo, e.versao, e.valido).erros, []);
    const r = validarContrato(e.tipo, e.versao, e.invalido);
    assert.equal(r.ok, false, 'o exemplo inválido passou');
    const campo = e.por_que_invalido.split(':')[0].trim();
    assert.deepEqual(r.falhas.map((f) => f.campo), [campo], 'recusou por outro motivo além do anunciado');
  });
}

// Só e-mail, telefone e nome de gente que o contrato precisa mesmo levar. Nome novo
// aqui é decisão, não descuido: o resto se busca no dono do dado (Singu, DP) pelo id.
const PESSOAIS = /^(nome|contato_.*|telefone.*|celular|whatsapp|email.*|cpf|rg|data_nascimento|motorista_.*nome|valor_novo)$/;
const PERMITIDOS = new Set([
  'lead.captado: dados.nome', 'lead.captado: dados.telefone', 'lead.captado: dados.email',
  'lead.dados.corrigidos: dados.valor_novo', // o telefone, e-mail ou nome corrigido (0.23.3)
  'pedido.decisao_solicitada: dados.valor_novo', // o que muda no pedido (prazo, quantidade), não dado de pessoa
  'fornecedor.cadastro.alterado: dados.nome', // nome da empresa ou do prestador que recebe
  'lead.consentimento.retirado: dados.email_sha256', // para quem tem conta e nunca virou lead; so ao Singu (0.23.4)
  'lead.atribuido: dados.vendedor_nome', 'lead.atribuido: dados.vendedor_email', // corporativo, para o site (0.23.4)
  'material.preparado: dados.arquivos[].nome', 'material.envio_solicitado: dados.arquivos[].nome', // nome do arquivo
  'interacao.registrada: dados.telefone', 'interacao.registrada: dados.email',
  'pedido.formalizado: dados.itens[].nome', 'pedido_portal.criado: dados.itens[].nome', // nome do produto
  'pedido.formalizado: dados.email_corporativo', // sim ou não
  'corrida.solicitada: dados.paradas[].contato_nome', 'corrida.solicitada: dados.paradas[].contato_telefone',
  'corrida.status: dados.motorista_primeiro_nome',
  'colaborador.cargo.alterado: dados.nome', 'colaborador.cargo.alterado: dados.nome_social',
  'colaborador.cargo.alterado: dados.email_corporativo', 'colaborador.cargo.alterado: dados.telefone',
]);

test('contrato novo não ganha dado pessoal sem constar da lista', () => {
  const achados = [];
  const andar = (esquema, caminho, tipo) => {
    for (const [nome, sub] of Object.entries(esquema.properties ?? {})) {
      const aqui = caminho ? `${caminho}.${nome}` : nome;
      if (PESSOAIS.test(nome) && !PERMITIDOS.has(`${tipo}: ${aqui}`)) achados.push(`${tipo}: ${aqui}`);
      andar(sub, aqui, tipo);
      if (sub.items) andar(sub.items, `${aqui}[]`, tipo);
    }
  };
  for (const e of exemplos) {
    andar(JSON.parse(fs.readFileSync(path.join(RAIZ, `contratos/eventos/${e.tipo}/v${e.versao}.json`), 'utf8')), '', e.tipo);
  }
  assert.deepEqual(achados, []);
});

test('pedido.formalizado v2 contém a v1: mesmo nome e mesmo tipo em cada campo, nada obrigatório some', () => {
  const ler = (v) => JSON.parse(fs.readFileSync(path.join(RAIZ, `contratos/eventos/pedido.formalizado/v${v}.json`), 'utf8')).properties;
  const [v1, v2] = [ler(1), ler(2)];
  for (const metade of ['ids', 'dados']) {
    for (const [nome, esquema] of Object.entries(v1[metade].properties)) {
      assert.equal(v2[metade].properties[nome]?.type, esquema.type, `${metade}.${nome}`);
      assert.deepEqual(v2[metade].properties[nome].enum, esquema.enum, `${metade}.${nome}`);
    }
    for (const nome of v1[metade].required) assert.ok(v2[metade].required.includes(nome), `${metade}.${nome} deixou de ser obrigatório`);
  }
});

test('o que sai de uso aponta para o pedido completo', () => {
  const saindo = registro.eventos.filter((e) => e.descontinuado).map((e) =>
    `${e.tipo}@${e.versao} -> ${e.descontinuado.substituto_tipo ?? e.tipo}@${e.descontinuado.substituto}`);
  assert.deepEqual(saindo.sort(), ['pedido.criado@1 -> pedido.formalizado@2', 'pedido.formalizado@1 -> pedido.formalizado@2']);
});

test('toda chave de negócio declarada é legível pelo kit', () => {
  for (const e of registro.eventos.filter((x) => x.chave_negocio)) {
    assert.equal(conferirFormatoDeclarado(e.chave_negocio), null, `${e.tipo}@${e.versao}`);
    padraoDaChave(e.chave_negocio);
  }
});
