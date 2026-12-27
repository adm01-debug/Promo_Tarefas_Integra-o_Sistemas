/**
 * Auditoria F-cartao — UI-2, UI-5, UI-6 e UI-11 no `WorkItemCard`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

// Importa o harness ANTES do módulo sob teste (registra os `vi.mock`).
import { makeTaskRow } from '../../../../test/mocks/tarefas';
import { WorkItemCard } from '../WorkItemCard';
import type { WorkItem } from '../../../../hooks/tasks/workItem.types';

const item = (over: Partial<WorkItem> = {}): WorkItem =>
  makeTaskRow(over as Record<string, unknown>) as unknown as WorkItem;

const card  = () => screen.getByTestId('work-item-card');
const kebab = () => screen.getByRole('button', { name: 'Mais opções' });

/** ISO de hoje na hora local pedida. */
const hojeAs = (h: number, m = 0): string => {
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d.toISOString();
};

beforeEach(() => {
  const proto = Element.prototype as unknown as Record<string, () => unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => undefined;
  proto.releasePointerCapture ??= () => undefined;
  proto.scrollIntoView ??= () => undefined;
});

afterEach(() => cleanup());

describe('UI-2: clique nos SubTriggers do kebab não abre o painel do card', () => {
  it.each(['Mover para', 'Lembrar-me'])('clicar em "%s" não chama onOpen', async (nome) => {
    const onOpen = vi.fn();
    render(<WorkItemCard item={item()} mode="list" onOpen={onOpen} />);
    fireEvent.keyDown(kebab(), { key: 'Enter', code: 'Enter' });
    await screen.findByRole('menu');

    fireEvent.click(screen.getByRole('menuitem', { name: nome }));
    expect(onOpen).not.toHaveBeenCalled();
  });
});

describe('UI-5: nome acessível do card em PT-BR', () => {
  it('estado do quadro, prazo no fuso local, prioridade, contato e alarme', () => {
    render(
      <WorkItemCard
        item={item({ status: 'doing', priority: 'high', due_date: hojeAs(12), remind_at: hojeAs(9, 30) })}
        mode="list"
        contactName="Maria"
      />,
    );
    expect(card().getAttribute('aria-label')).toBe(
      'Ligar para o cliente, Fazendo, prazo Hoje, 12:00, prioridade Alta, contato Maria, alarme Hoje, 09:30',
    );
  });

  it('cancelada e sem prazo: nada de status cru nem ISO', () => {
    render(<WorkItemCard item={item({ status: 'cancelled' })} mode="board" />);
    const rotulo = card().getAttribute('aria-label') ?? '';
    expect(rotulo).toBe('Ligar para o cliente, Cancelada, prioridade Média');
    expect(rotulo).not.toMatch(/cancelled|T\d\d:/);
  });
});

describe('UI-6: kebab alcançável em aparelho de toque', () => {
  it('fora da Agenda fica visível sem hover e ganha alvo de 40 px sob ponteiro grosso', () => {
    render(<WorkItemCard item={item()} mode="board" />);
    const cls = kebab().className;
    expect(cls).toContain('opacity-0');
    expect(cls).toContain('[@media(hover:none)]:opacity-100');
    expect(cls).toContain('[@media(pointer:coarse)]:h-10');
    expect(cls).toContain('[@media(pointer:coarse)]:w-10');
  });
});

describe('UI-11: o checkbox do card é o TaskCheckbox acessível', () => {
  it('role="checkbox" com aria-checked e alvo de 40 px; clique não abre o card', () => {
    const onOpen = vi.fn();
    const onToggleDone = vi.fn();
    const { rerender } = render(
      <WorkItemCard item={item()} mode="list" onOpen={onOpen} onToggleDone={onToggleDone} />,
    );
    const cb = screen.getByRole('checkbox', { name: 'Concluir tarefa' });
    expect(cb.getAttribute('aria-checked')).toBe('false');
    expect(cb.className).toContain('h-10');
    expect(cb.className).toContain('w-10');
    fireEvent.click(cb);
    expect(onToggleDone).toHaveBeenCalledTimes(1);
    expect(onOpen).not.toHaveBeenCalled();

    rerender(<WorkItemCard item={item({ status: 'done' })} mode="agenda" onToggleDone={onToggleDone} />);
    expect(screen.getByRole('checkbox', { name: 'Reabrir tarefa' }).getAttribute('aria-checked')).toBe('true');
  });
});
