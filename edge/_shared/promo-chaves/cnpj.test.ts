/**
 * CNPJ alfanumérico (E039): a letra sobrevive à normalização e o DV fecha com
 * o exemplo oficial da Receita (12.ABC.345/01DE-35).
 *
 *   deno test --node-modules-dir=none edge/_shared/promo-chaves/cnpj.test.ts
 */
import { assert, assertEquals, assertThrows } from 'jsr:@std/assert@1';
import {
  TAMANHO_CNPJ,
  digitosVerificadores,
  ehCnpjAlfanumerico,
  formataCnpj,
  normalizaCnpj,
  validaCnpj,
} from './cnpj.ts';

Deno.test('normaliza sem apagar letra', () => {
  const normalizado = normalizaCnpj('12ABC34501DE35');
  assertEquals(normalizado, '12ABC34501DE35');
  assertEquals(normalizado.length, TAMANHO_CNPJ);
  assert(/[A-Z]/.test(normalizado));
});

Deno.test('normaliza tira só a formatação', () => {
  assertEquals(normalizaCnpj('12.ABC.345/01DE-35'), '12ABC34501DE35');
  assertEquals(normalizaCnpj(' 11.222.333/0001-81 '), '11222333000181');
  assertEquals(normalizaCnpj('12abc34501de35'), '12ABC34501DE35');
  assertEquals(normalizaCnpj(null), '');
  assertEquals(normalizaCnpj(undefined), '');
});

Deno.test('o que o replace(/\\D/g) fazia: 9 caracteres e chave perdida', () => {
  assertEquals('12ABC34501DE35'.replace(/\D/g, ''), '123450135');
  assertEquals(normalizaCnpj('12ABC34501DE35').length, 14);
});

Deno.test('DV do exemplo oficial da Receita', () => {
  assertEquals(digitosVerificadores('12ABC34501DE'), '35');
  assert(validaCnpj('12.ABC.345/01DE-35'));
  assert(validaCnpj('12ABC34501DE35'));
});

Deno.test('CNPJ só numérico continua valendo', () => {
  assertEquals(digitosVerificadores('112223330001'), '81');
  assert(validaCnpj('11.222.333/0001-81'));
  assertEquals(validaCnpj('11222333000182'), false);
});

Deno.test('recusa formato errado', () => {
  assertEquals(validaCnpj('12ABC34501DE3'), false, '13 posições');
  assertEquals(validaCnpj('12ABC34501DE355'), false, '15 posições');
  assertEquals(validaCnpj('12ABC34501DEA5'), false, 'letra no DV');
  assertEquals(validaCnpj('12-ABC@34501DE35'), false, 'caractere fora do conjunto');
  assertEquals(validaCnpj(''), false);
  assertEquals(validaCnpj(null), false);
});

Deno.test('recusa caractere repetido 14 vezes', () => {
  assertEquals(validaCnpj('00000000000000'), false);
  assertEquals(validaCnpj('11111111111111'), false);
});

Deno.test('ehCnpjAlfanumerico separa os dois mundos', () => {
  assertEquals(ehCnpjAlfanumerico('12ABC34501DE35'), true);
  assertEquals(ehCnpjAlfanumerico('11222333000181'), false);
  assertEquals(ehCnpjAlfanumerico('abc'), false);
});

Deno.test('formata é só máscara de exibição', () => {
  assertEquals(formataCnpj('12ABC34501DE35'), '12.ABC.345/01DE-35');
  assertEquals(formataCnpj('11222333000181'), '11.222.333/0001-81');
  assertEquals(formataCnpj('abc'), 'ABC', 'o que não é CNPJ volta normalizado, sem máscara');
});

Deno.test('digitosVerificadores recusa base de tamanho errado', () => {
  assertThrows(() => digitosVerificadores('12ABC34501D'), Error, '12 posições');
});
