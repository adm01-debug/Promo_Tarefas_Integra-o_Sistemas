/**
 * Auditoria F-cartao — QLA-8 (memo do card) e QLA-10 (aria-expanded) na Lista.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { BucketsByDue } from '../../../../hooks/tasks/workItemAggregates';
import type { WorkItem } from '../../../../hooks/tasks/workItem.types';

/** Props que cada card recebeu, um registro por render efetivo do card. */
const renders = vi.hoisted(() => [] as Array<Record<string, unknown>>);

// O card de verdade é `React.memo` com comparação rasa; o dublê faz o mesmo e
// só registra quando o memo deixa renderizar.
vi.mock('../../shared/WorkItemCard', () => ({
  WorkItemCard: React.memo(function CardDublê(props: Record<string, unknown>) {
    renders.push(props);
    return <div data-testid="work-item-card" />;
  }),
}));

import { TasksListMode } from '../TasksListMode';

let seq = 0;
function item(over: Partial<WorkItem> = {}): WorkItem {
  seq += 1;
  return {
    id: `l${seq}`, title: `Tarefa ${seq}`, description: null, status: 'todo', priority: 'medium',
    due_date: null, remind_at: null, notified_at: null, waiting_reason: null, position: 0,
    started_at: null, status_changed_at: '2026-09-29T10:00:00.000Z', completed_at: null,
    contact_id: null, created_by: 'u1', assigned_to: 'u1',
    created_at: '2026-09-29T10:00:00.000Z', updated_at: '2026-09-29T10:00:00.000Z',
    ...over,
  } as WorkItem;
}

function buckets(over: Partial<BucketsByDue> = {}): BucketsByDue {
  return { overdue: [], today: [], tomorrow: [], upcoming: [], noDue: [], done7d: [], doneOlder: [], ...over };
}

const handlers = {
  onOpen: vi.fn(), onToggleDone: vi.fn(), onMoveTo: vi.fn(), onDelete: vi.fn(), onClearFilter: vi.fn(),
  onSnooze: vi.fn(), onComplete: vi.fn(), onOpenContact: vi.fn(),
};
const hasMounted = { current: true };

const lista = (byDue: BucketsByDue) => (
  <TooltipProvider>
    <TasksListMode byDue={byDue} isLoading={false} hasMounted={hasMounted} {...handlers} />
  </TooltipProvider>
);

beforeEach(() => { renders.length = 0; });
afterEach(() => cleanup());

describe('QLA-8: re-render da Lista não re-renderiza cards que não mudaram', () => {
  it('mesmos itens e handlers → o memo do card acerta; os callbacks seguem fechados no item', () => {
    const a = item();
    const b = item();
    const byDue = buckets({ today: [a, b] });
    const { rerender } = render(lista(byDue));
    expect(renders).toHaveLength(2);

    // O pai re-renderiza (ex.: tecla na busca) com os mesmos dados.
    rerender(lista({ ...byDue }));
    expect(renders).toHaveLength(2);

    const props = renders[0];
    (props.onOpen as () => void)();
    expect(handlers.onOpen).toHaveBeenCalledWith(a);
    (props.onSnooze as (m: number) => void)(15);
    expect(handlers.onSnooze).toHaveBeenCalledWith(a, 15);
    (props.onMoveTo as (to: string) => void)('doing');
    expect(handlers.onMoveTo).toHaveBeenCalledWith(a, 'doing');
    expect(props.onReopen).toBeUndefined();
  });

  it('item alterado (novo objeto) re-renderiza só aquele card', () => {
    const a = item();
    const b = item();
    const { rerender } = render(lista(buckets({ today: [a, b] })));
    renders.length = 0;
    const a2 = { ...a, title: 'Mudou' };
    rerender(lista(buckets({ today: [a2, b] })));
    expect(renders).toHaveLength(1);
    expect(renders[0].item).toBe(a2);
  });
});

describe('QLA-10: seções recolhíveis expõem aberto/fechado', () => {
  it('o cabeçalho tem aria-expanded e aria-controls; "ver mais (30 dias)" tem aria-expanded', () => {
    render(lista(buckets({ done7d: [item({ status: 'done' })], doneOlder: [item({ status: 'done' })] })));
    const cabecalho = screen.getByRole('button', { name: /Concluídas \(7 dias\)/ });
    expect(cabecalho.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(cabecalho);
    expect(cabecalho.getAttribute('aria-expanded')).toBe('true');
    const alvo = cabecalho.getAttribute('aria-controls');
    expect(alvo).toBeTruthy();
    expect(document.getElementById(alvo ?? '')).not.toBeNull();

    const verMais = screen.getByRole('button', { name: 'ver mais (30 dias)' });
    expect(verMais.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(verMais);
    expect(screen.getByRole('button', { name: 'ver menos' }).getAttribute('aria-expanded')).toBe('true');
  });
});
