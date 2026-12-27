/**
 * Auditoria DI-7, DI-8 e DI-11 da tela de exemplo.
 * Relógio: sexta 04/12/2026, 16:00 em São Paulo.
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, render, screen, within, fireEvent } from '@testing-library/react';
import { TarefasExemplo } from '../TarefasExemplo';
import { colunasDeExemplo } from '../dadosDeExemplo';
import type { WorkItemEquipe } from '../../../../hooks/tasks/workItemExtra.types';

const agora = new Date('2026-12-04T16:00:00-03:00');

function item(over: Partial<WorkItemEquipe>): WorkItemEquipe {
  const t = agora.toISOString();
  return {
    id: 'x', title: 'Tarefa', description: null, status: 'todo', priority: 'medium', due_date: null, remind_at: null,
    notified_at: null, waiting_reason: null, position: 0, started_at: null, status_changed_at: t, completed_at: null,
    contact_id: null, created_by: 'ana', assigned_to: 'ana', created_at: t, updated_at: t, ...over,
  };
}

afterEach(() => { vi.useRealTimers(); });

describe('DI-7: itens que chegam depois da montagem', () => {
  it('troca a demonstração pelos dados reais quando a prop chega', () => {
    const colunas = colunasDeExemplo();
    const { rerender } = render(<TarefasExemplo agora={agora} colunas={colunas} />);
    expect(screen.queryByText('Tarefa real')).not.toBeInTheDocument();
    rerender(<TarefasExemplo agora={agora} colunas={colunas} itens={[item({ id: 'r1', title: 'Tarefa real' })]} />);
    expect(screen.getByText('Tarefa real')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });

  it('mostra a tarefa nova do refetch e mantém a alteração feita pelo lote', () => {
    const colunas = colunasDeExemplo();
    const um = [item({ id: 'a', title: 'Cotar canetas' })];
    const { rerender } = render(<TarefasExemplo agora={agora} colunas={colunas} itens={um} />);
    fireEvent.click(screen.getByLabelText('Selecionar Cotar canetas'));
    fireEvent.click(screen.getByRole('button', { name: /Mover para Fazendo/ }));
    expect(within(screen.getByRole('region', { name: 'Cotando' })).getByText('Cotar canetas')).toBeInTheDocument();

    rerender(<TarefasExemplo agora={agora} colunas={colunas} itens={[...um, item({ id: 'b', title: 'Layout sacola' })]} />);
    expect(screen.getByText('Layout sacola')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Cotando' })).getByText('Cotar canetas')).toBeInTheDocument();
  });
});

describe('DI-8: relógio sem prop avança', () => {
  it('a tarefa que vence com a tela aberta passa para Crítico sem recarregar', () => {
    vi.useFakeTimers();
    vi.setSystemTime(agora);
    const itens = [item({ id: 'a', title: 'Vence às 17h', due_date: '2026-12-04T17:00:00-03:00' })];
    render(<TarefasExemplo colunas={colunasDeExemplo()} itens={itens} />);
    expect(screen.getByTestId('cartao-a')).not.toHaveAttribute('data-sla', 'critical');
    act(() => { vi.advanceTimersByTime(90 * 60_000); });
    expect(screen.getByTestId('cartao-a')).toHaveAttribute('data-sla', 'critical');
  });

  it('com relógio por prop, não muda sozinho', () => {
    vi.useFakeTimers();
    vi.setSystemTime(agora);
    const itens = [item({ id: 'a', title: 'Vence às 17h', due_date: '2026-12-04T17:00:00-03:00' })];
    render(<TarefasExemplo agora={agora} colunas={colunasDeExemplo()} itens={itens} />);
    act(() => { vi.advanceTimersByTime(90 * 60_000); });
    expect(screen.getByTestId('cartao-a')).not.toHaveAttribute('data-sla', 'critical');
  });
});

describe('DI-11: quadro no celular', () => {
  it('colunas têm largura mínima e o quadro rola na horizontal', () => {
    render(<TarefasExemplo agora={agora} colunas={colunasDeExemplo()} itens={[item({ id: 'a' })]} />);
    const grade = screen.getByRole('region', { name: 'Pedidos novos' }).parentElement as HTMLElement;
    expect(grade.style.gridTemplateColumns).toContain('minmax(16rem, 1fr)');
    expect(grade.parentElement).toHaveClass('overflow-x-auto');
  });
});
