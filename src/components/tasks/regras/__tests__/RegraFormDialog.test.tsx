/**
 * FP-1 — alterar uma regra não apaga o que o formulário não edita.
 *
 * `tarefas_regra_salvar` regrava checklist, quadro, coluna, prazo_campo e
 * campos travados com o que vier no rascunho. O formulário não mostra esses
 * campos, então o rascunho precisa levá-los da regra gravada.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import React from 'react';

import { RegraFormDialog } from '../RegraFormDialog';
import type { LinhaRegra, RascunhoRegra } from '../../../../adapters/supabaseRegrasTarefa';

const gravada: LinhaRegra = {
  id: 'r1',
  sistema: 'fin',
  nome: 'Pagar fornecedor',
  evento: 'pagamento.solicitado',
  condicao: [{ campo: 'valor', op: 'gt', valor: 100 }],
  tipo: 'pagar_fornecedor',
  titulo_modelo: 'Pagar {fornecedor}',
  descricao_modelo: null,
  time_id: 'fin',
  quadro_id: '11111111-1111-4111-8111-111111111111',
  coluna_id: '22222222-2222-4222-8222-222222222222',
  responsavel: { tipo: 'fila', criterio: 'menor_carga' },
  sla_horas_uteis: 24,
  prazo_campo: 'vencimento',
  checklist_modelo: [{ titulo: 'Conferir nota' }],
  chave_negocio: null,
  conclusao: 'manual',
  evento_conclusao: null,
  prioridade: 'medium',
  campos_travados: ['titulo'],
  ativa: true,
  criado_em: '2026-12-20T00:00:00Z',
  atualizado_em: '2026-12-20T00:00:00Z',
};

function salvarCom(regra: LinhaRegra | null, mexer?: () => void): RascunhoRegra {
  const onSalvar = vi.fn();
  render(
    <RegraFormDialog regra={regra} timeId="fin" aberto salvando={false} erro={null}
                     onSalvar={onSalvar} onFechar={() => {}} />,
  );
  mexer?.();
  fireEvent.click(screen.getByRole('button', { name: regra ? 'Salvar alterações' : 'Criar regra' }));
  expect(onSalvar).toHaveBeenCalledTimes(1);
  return onSalvar.mock.calls[0][0] as RascunhoRegra;
}

afterEach(cleanup);

describe('RegraFormDialog — salvar preserva o que a tela não edita (FP-1)', () => {
  it('mantém checklist, quadro, coluna, prazo_campo, campos travados e criterio', () => {
    const r = salvarCom(gravada, () => {
      fireEvent.change(screen.getByLabelText('Nome da regra'), { target: { value: 'Pagar fornecedor X' } });
    });
    expect(r.id).toBe('r1');
    expect(r.nome).toBe('Pagar fornecedor X');
    expect(r.checklist_modelo).toEqual([{ titulo: 'Conferir nota' }]);
    expect(r.quadro_id).toBe(gravada.quadro_id);
    expect(r.coluna_id).toBe(gravada.coluna_id);
    expect(r.prazo_campo).toBe('vencimento');
    expect(r.campos_travados).toEqual(['titulo']);
    expect(r.responsavel).toEqual({ tipo: 'fila', criterio: 'menor_carga' });
    expect(r).not.toHaveProperty('criado_em');
    expect(r).not.toHaveProperty('atualizado_em');
  });

  it('regra nova não herda nada', () => {
    const onSalvar = vi.fn();
    render(
      <RegraFormDialog regra={null} timeId="fin" aberto salvando={false} erro={null}
                       onSalvar={onSalvar} onFechar={() => {}} />,
    );
    for (const [rotulo, valor] of [
      ['Sistema de origem', 'fin'], ['Nome da regra', 'N'], ['Evento que dispara', 'e.x'], ['Tipo da tarefa', 't'],
    ] as const) {
      fireEvent.change(screen.getByLabelText(rotulo), { target: { value: valor } });
    }
    fireEvent.change(screen.getByLabelText(/Título/), { target: { value: 'T' } });
    fireEvent.click(screen.getByRole('button', { name: 'Criar regra' }));
    const r = onSalvar.mock.calls[0][0] as RascunhoRegra;
    expect(r).not.toHaveProperty('id');
    expect(r).not.toHaveProperty('checklist_modelo');
    expect(r.time_id).toBe('fin');
    expect(r.responsavel).toEqual({ tipo: 'fila' });
  });
});
