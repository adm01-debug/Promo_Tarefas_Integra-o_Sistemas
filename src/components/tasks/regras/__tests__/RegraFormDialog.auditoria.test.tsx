/**
 * FP-2 — a condição montada na tela grava o valor no tipo que o banco compara.
 *
 * `tarefas_avaliar_folha` só aceita jsonb `number` em gt/gte/lt/lte, exige
 * array em `in`, compara jsonb exato em `eq`/`neq` (1 ≠ "1") e só faz
 * `between` numérico quando os dois limites são números. O input só dá texto:
 * sem converter, a regra era salva, aparecia ativa e nunca disparava.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import React from 'react';

import { RegraFormDialog } from '../RegraFormDialog';
import type { FolhaCondicao, LinhaRegra, RascunhoRegra } from '../../../../adapters/supabaseRegrasTarefa';

const base: LinhaRegra = {
  id: 'r1',
  sistema: 'fin',
  nome: 'Pagar fornecedor',
  evento: 'pagamento.solicitado',
  condicao: [{ campo: 'valor', op: 'gt', valor: 100 }],
  tipo: 'pagar_fornecedor',
  titulo_modelo: 'Pagar {fornecedor}',
  descricao_modelo: null,
  time_id: 'fin',
  quadro_id: null,
  coluna_id: null,
  responsavel: { tipo: 'fila' },
  sla_horas_uteis: null,
  prazo_campo: null,
  checklist_modelo: [],
  chave_negocio: null,
  conclusao: 'manual',
  evento_conclusao: null,
  prioridade: 'medium',
  campos_travados: [],
  ativa: true,
  criado_em: '2026-12-20T00:00:00Z',
  atualizado_em: '2026-12-20T00:00:00Z',
};

function abrir(condicao: FolhaCondicao[]) {
  const onSalvar = vi.fn();
  render(
    <RegraFormDialog regra={{ ...base, condicao }} timeId="fin" aberto salvando={false} erro={null}
                     onSalvar={onSalvar} onFechar={() => {}} />,
  );
  return onSalvar;
}

function salvar(onSalvar: ReturnType<typeof vi.fn>): FolhaCondicao[] {
  fireEvent.click(screen.getByRole('button', { name: 'Salvar alterações' }));
  expect(onSalvar).toHaveBeenCalledTimes(1);
  return (onSalvar.mock.calls[0][0] as RascunhoRegra).condicao as FolhaCondicao[];
}

const mudar = (rotulo: RegExp, valor: string) =>
  fireEvent.change(screen.getByLabelText(rotulo), { target: { value: valor } });

afterEach(cleanup);

describe('RegraFormDialog — tipo do valor da condição (FP-2)', () => {
  it('"é maior que" grava número, inclusive com vírgula decimal', () => {
    const onSalvar = abrir([{ campo: 'valor', op: 'gt', valor: 100 }]);
    mudar(/^valor da condição 1$/i, '1000,5');
    expect(salvar(onSalvar)).toEqual([{ campo: 'valor', op: 'gt', valor: 1000.5 }]);
  });

  it('editar uma regra numérica feita por SQL não a converte para texto', () => {
    const onSalvar = abrir([{ campo: 'valor', op: 'gte', valor: 100 }]);
    mudar(/^valor da condição 1$/i, '250');
    const [folha] = salvar(onSalvar);
    expect(folha.valor).toBe(250);
    expect(typeof folha.valor).toBe('number');
  });

  it('bloqueia "é maior que" com texto que não é número', () => {
    const onSalvar = abrir([{ campo: 'valor', op: 'gt', valor: 100 }]);
    mudar(/^valor da condição 1$/i, '1.000.000');
    expect(screen.getByRole('alert').textContent).toMatch(/precisa de número/i);
    expect((screen.getByRole('button', { name: 'Salvar alterações' }) as HTMLButtonElement).disabled).toBe(true);
    expect(onSalvar).not.toHaveBeenCalled();
  });

  it.each(['1.000', '10.000', '-1.000'])('recusa ponto de milhar "%s" em vez de gravar decimal', (txt) => {
    const onSalvar = abrir([{ campo: 'valor', op: 'gt', valor: 100 }]);
    mudar(/^valor da condição 1$/i, txt);
    expect(screen.getByRole('alert').textContent).toMatch(/precisa de número/i);
    expect((screen.getByRole('button', { name: 'Salvar alterações' }) as HTMLButtonElement).disabled).toBe(true);
    expect(onSalvar).not.toHaveBeenCalled();
  });

  it('ponto decimal que não parece milhar continua aceito', () => {
    const onSalvar = abrir([{ campo: 'valor', op: 'gt', valor: 100 }]);
    mudar(/^valor da condição 1$/i, '1000.5');
    expect(salvar(onSalvar)).toEqual([{ campo: 'valor', op: 'gt', valor: 1000.5 }]);
  });

  it('"está na lista" sim ou não aceita "sim" e "não"', () => {
    const onSalvar = abrir([{ campo: 'urgente', op: 'in', valor: [true] }]);
    mudar(/^valor da condição 1$/i, 'sim, não');
    expect(salvar(onSalvar)).toEqual([{ campo: 'urgente', op: 'in', valor: [true, false] }]);
  });

  it('folha de SQL com valor fora do tipo não trava quem só muda o título', () => {
    const condicao: FolhaCondicao[] = [
      { campo: 'valor', op: 'gt', valor: 'abc' },
      { campo: 'uf', op: 'in', valor: [1, 'SP'] },
    ];
    const onSalvar = abrir(condicao);
    fireEvent.change(screen.getByDisplayValue(base.titulo_modelo), { target: { value: 'Pagar já {fornecedor}' } });
    expect(screen.queryByRole('alert')).toBeNull();
    // Folha não mexida vai exatamente como veio.
    expect(salvar(onSalvar)).toEqual(condicao);
  });

  it('"está na lista" grava array, não a string com vírgulas', () => {
    const onSalvar = abrir([{ campo: 'uf', op: 'eq', valor: 'SP' }]);
    mudar(/operador da condição 1/i, 'in');
    mudar(/^valor da condição 1$/i, 'SP, RJ ,MG');
    expect(salvar(onSalvar)).toEqual([{ campo: 'uf', op: 'in', valor: ['SP', 'RJ', 'MG'] }]);
  });

  it('"está na lista" de números grava array de números', () => {
    const onSalvar = abrir([{ campo: 'parcela', op: 'in', valor: [1, 2] }]);
    mudar(/^valor da condição 1$/i, '1, 2, 3');
    expect(salvar(onSalvar)).toEqual([{ campo: 'parcela', op: 'in', valor: [1, 2, 3] }]);
  });

  it('"é igual a" com tipo número grava número (1, não "1")', () => {
    const onSalvar = abrir([{ campo: 'parcela', op: 'eq', valor: 'x' }]);
    mudar(/tipo do valor da condição 1/i, 'numero');
    mudar(/^valor da condição 1$/i, '1');
    expect(salvar(onSalvar)).toEqual([{ campo: 'parcela', op: 'eq', valor: 1 }]);
  });

  it('"é igual a" numérico vindo do SQL abre como número e continua número', () => {
    const onSalvar = abrir([{ campo: 'parcela', op: 'eq', valor: 1 }]);
    expect((screen.getByLabelText(/tipo do valor da condição 1/i) as HTMLSelectElement).value).toBe('numero');
    mudar(/^valor da condição 1$/i, '2');
    expect(salvar(onSalvar)).toEqual([{ campo: 'parcela', op: 'eq', valor: 2 }]);
  });

  it('"é igual a" em texto continua texto, mesmo parecendo número', () => {
    const onSalvar = abrir([{ campo: 'cep', op: 'eq', valor: 'x' }]);
    mudar(/^valor da condição 1$/i, '01001000');
    expect(salvar(onSalvar)).toEqual([{ campo: 'cep', op: 'eq', valor: '01001000' }]);
  });

  it('"é igual a" sim ou não grava booleano', () => {
    const onSalvar = abrir([{ campo: 'urgente', op: 'eq', valor: 'x' }]);
    mudar(/tipo do valor da condição 1/i, 'booleano');
    mudar(/^valor da condição 1$/i, 'true');
    expect(salvar(onSalvar)).toEqual([{ campo: 'urgente', op: 'eq', valor: true }]);
  });

  it('"está entre" com dois números grava números', () => {
    const onSalvar = abrir([{ campo: 'valor', op: 'gt', valor: 1 }]);
    mudar(/operador da condição 1/i, 'entre');
    mudar(/primeiro valor da condição 1/i, '100');
    mudar(/segundo valor da condição 1/i, '500');
    expect(salvar(onSalvar)).toEqual([{ campo: 'valor', op: 'entre', valor: [100, 500] }]);
  });

  it('"está entre" com datas segue texto, que o banco lê como data', () => {
    const onSalvar = abrir([{ campo: 'vencimento', op: 'gt', valor: 1 }]);
    mudar(/operador da condição 1/i, 'entre');
    mudar(/primeiro valor da condição 1/i, '2026-01-01');
    mudar(/segundo valor da condição 1/i, '2026-01-31');
    expect(salvar(onSalvar)).toEqual([
      { campo: 'vencimento', op: 'entre', valor: ['2026-01-01', '2026-01-31'] },
    ]);
  });

  it('"está entre" com um lado vazio não libera salvar', () => {
    abrir([{ campo: 'valor', op: 'gt', valor: 1 }]);
    mudar(/operador da condição 1/i, 'entre');
    mudar(/primeiro valor da condição 1/i, '100');
    expect(screen.getByRole('alert').textContent).toMatch(/dois valores/i);
  });

  it('não grava o tipo da tela na folha', () => {
    const onSalvar = abrir([{ campo: 'parcela', op: 'eq', valor: 'x' }]);
    mudar(/tipo do valor da condição 1/i, 'numero');
    mudar(/^valor da condição 1$/i, '3');
    const [folha] = salvar(onSalvar);
    expect(Object.keys(folha).sort()).toEqual(['campo', 'op', 'valor']);
  });
});
