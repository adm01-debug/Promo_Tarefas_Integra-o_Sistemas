/**
 * HK-8 (auditoria): menção com fronteira de palavra e trecho consumido.
 */
import { describe, it, expect } from 'vitest';
import { extrairMencoes } from '../colaboracao';

const colegas = [
  { id: 'ana', nome: 'Ana' },
  { id: 'ana-paula', nome: 'Ana Paula' },
  { id: 'joao', nome: 'João' },
  { id: 'joaozinho', nome: 'Joãozinho' },
];

describe('HK-8 — extrairMencoes', () => {
  it('"@Ana Paula" menciona só Ana Paula, não Ana', () => {
    expect(extrairMencoes('ok @Ana Paula, revisa', colegas)).toEqual(['ana-paula']);
  });

  it('"@joaozinho" não menciona João', () => {
    expect(extrairMencoes('valeu @Joãozinho!', colegas)).toEqual(['joaozinho']);
  });

  it('as duas pessoas citadas no mesmo texto entram', () => {
    expect(extrairMencoes('@Ana e @Ana Paula, vejam', colegas).sort()).toEqual(['ana', 'ana-paula']);
  });

  it('nome no fim do texto e com pontuação logo depois casa', () => {
    expect(extrairMencoes('fala com @joão.', colegas)).toEqual(['joao']);
    expect(extrairMencoes('cc @ana', colegas)).toEqual(['ana']);
  });

  it('nome com caractere especial de regex não quebra', () => {
    expect(extrairMencoes('@C++ dev', [{ id: 'x', nome: 'C++' }])).toEqual(['x']);
  });
});
