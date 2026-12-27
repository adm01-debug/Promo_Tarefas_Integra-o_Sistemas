/**
 * Auditoria F-cartao — QLA-8 (memo do card), QLA-9 (faixa de dias) e QLA-11
 * (colapso das Atrasadas decidido depois do carregamento) na Agenda.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { WorkItem } from '../../../../hooks/tasks/workItem.types';

const renders = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock('../../shared/WorkItemCard', () => ({
  WorkItemCard: React.memo(function CardDublê(props: Record<string, unknown>) {
    renders.push(props);
    return <div data-testid="work-item-card" />;
  }),
}));

import { TasksAgendaMode } from '../TasksAgendaMode';

/** 01/10/2026 10:00 local — quinta-feira. */
const AGORA = new Date(2026, 9, 1, 10, 0, 0);
const dia = (offset: number, h = 0, m = 0): string => {
  const d = new Date(AGORA);
  d.setDate(d.getDate() + offset);
  d.setHours(h, m, 0, 0);
  return d.toISOString();
};

let seq = 0;
function item(over: Partial<WorkItem> = {}): WorkItem {
  seq += 1;
  return {
    id: `g${seq}`, title: `Tarefa ${seq}`, description: null, status: 'todo', priority: 'medium',
    due_date: null, remind_at: null, notified_at: null, waiting_reason: null, position: 0,
    started_at: null, status_changed_at: AGORA.toISOString(), completed_at: null,
    contact_id: null, created_by: 'p1', assigned_to: 'p1',
    created_at: AGORA.toISOString(), updated_at: AGORA.toISOString(),
    ...over,
  } as WorkItem;
}

const handlers = {
  onOpen: vi.fn(), onToggleDone: vi.fn(), onMoveTo: vi.fn(), onDelete: vi.fn(),
  onCreate: vi.fn().mockResolvedValue(undefined),
};
const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });

const agenda = (items: WorkItem[], overdue: WorkItem[], isLoading = false) => (
  <QueryClientProvider client={qc}>
    <TooltipProvider>
      <TasksAgendaMode items={items} overdue={overdue} isLoading={isLoading} {...handlers} />
    </TooltipProvider>
  </QueryClientProvider>
);

const botaoDoDia = (n: number) => screen.getByRole('button', { name: new RegExp(`^${n} de outubro`) });

beforeEach(() => {
  renders.length = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(AGORA);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('QLA-8: re-render da Agenda não re-renderiza cards que não mudaram', () => {
  it('mesmos itens e handlers → o memo do card acerta', () => {
    const a = item({ due_date: dia(0, 15) });
    const { rerender } = render(agenda([a], []));
    const antes = renders.length;
    expect(antes).toBeGreaterThan(0);
    rerender(agenda([a], []));
    expect(renders.length).toBe(antes);
    (renders[0].onOpen as () => void)();
    expect(handlers.onOpen).toHaveBeenCalledWith(a);
  });
});

describe('QLA-9: faixa de dias com contagem no nome e seleção por aria-pressed', () => {
  it('o nome do dia diz o que os pontos indicam; hoje é aria-current, a seleção é aria-pressed', () => {
    render(agenda(
      [item({ due_date: dia(0, 15) }), item({ due_date: dia(0, 16) }), item({ remind_at: dia(0, 11) })],
      [item({ due_date: dia(-2, 9) })],
    ));
    const hoje = botaoDoDia(1);
    expect(hoje.getAttribute('aria-label')).toBe('1 de outubro: 2 prazos, 1 alarme, 1 em atraso');
    expect(botaoDoDia(2).getAttribute('aria-label')).toBe('2 de outubro');
    expect(hoje.getAttribute('aria-pressed')).toBe('true');
    expect(hoje.getAttribute('aria-current')).toBe('date');
    expect(botaoDoDia(2).getAttribute('aria-pressed')).toBe('false');
    expect(botaoDoDia(2).getAttribute('aria-current')).toBeNull();
  });
});

describe('QLA-11: "Atrasadas" decide o colapso quando os dados chegam', () => {
  const atrasadas = () => Array.from({ length: 5 }, (_, i) => item({ due_date: dia(-1 - i, 9) }));

  it('montada carregando (F5 no modo Agenda), nasce colapsada com mais de 3 atrasadas', () => {
    const { rerender } = render(agenda([], [], true));
    rerender(agenda([], atrasadas(), false));
    const bloco = screen.getByRole('button', { name: /5 atrasadas/ });
    expect(bloco.getAttribute('aria-expanded')).toBe('false');
  });

  it('montada carregando com até 3 atrasadas, nasce aberta', () => {
    const { rerender } = render(agenda([], [], true));
    rerender(agenda([], atrasadas().slice(0, 2), false));
    expect(screen.getByRole('button', { name: /2 atrasadas/ }).getAttribute('aria-expanded')).toBe('true');
  });
});
