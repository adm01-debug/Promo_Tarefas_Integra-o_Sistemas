/**
 * Auditoria do Quadro (grupo E-quadro):
 *
 * QLA-1 — no quadro de time a coluna "Fazendo" e as colunas com teto próprio
 *   usavam a contagem de "Fazendo" do time inteiro contra o limite pessoal de 3.
 *   Agora: o teto próprio (`limite_cartoes`) conta os cartões DA coluna (inteira,
 *   sem o recorte do filtro) e o limite pessoal de 3 não vale no quadro de time.
 * QLA-5 — arrastar para uma transição que a máquina recusa (Concluído → Fazendo)
 *   voltava em silêncio; agora avisa (toast) e a coluna de destino leva o tranco.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act } from '@testing-library/react';
import type { ReactNode } from 'react';
import { TooltipProvider } from '@/components/ui/tooltip';
import { BoardColumn } from '../BoardColumn';
import { TasksBoardMode } from '../TasksBoardMode';
import { colunasPadraoTrilho } from '../boardInteracao';
import type { ColunaConfig } from '../../../../hooks/tasks/colunasPorTime';
import type { WorkItem, WorkItemStatus } from '../../../../hooks/tasks/workItem.types';

const h = vi.hoisted(() => ({
  onDragEnd: undefined as undefined | ((r: unknown) => void),
  dropDisabled: {} as Record<string, boolean | undefined>,
  toastError: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: h.toastError, info: vi.fn(), warning: vi.fn(), dismiss: vi.fn() } }));

vi.mock('@hello-pangea/dnd', () => ({
  DragDropContext: ({ onDragEnd, children }: { onDragEnd: (r: unknown) => void; children: ReactNode }) => {
    h.onDragEnd = onDragEnd;
    return children;
  },
  Droppable: ({ droppableId, isDropDisabled, children }: {
    droppableId: string;
    isDropDisabled?: boolean;
    children: (p: unknown, s: unknown) => ReactNode;
  }) => {
    h.dropDisabled[droppableId] = isDropDisabled;
    return children({ innerRef: () => undefined, droppableProps: {}, placeholder: null }, { isDraggingOver: false });
  },
  Draggable: ({ children }: { children: (p: unknown, s: unknown) => ReactNode }) =>
    children({ innerRef: () => undefined, draggableProps: {}, dragHandleProps: {} }, { isDragging: false }),
}));

// O cartão real não importa aqui: só o `doingCount` que a coluna repassa ao
// menu "Mover para" (MoveTargets trava "Fazendo" em doingCount >= 3).
vi.mock('../../shared/WorkItemCard', () => ({
  WorkItemCard: ({ item, doingCount }: { item: WorkItem; doingCount?: number }) => (
    <div data-testid="card-falso" data-item-id={item.id} data-doing={String(doingCount ?? 0)}>{item.title}</div>
  ),
}));

function item(over: Partial<WorkItem> = {}): WorkItem {
  return {
    id: 't1', title: 'Tarefa', description: null, status: 'todo', priority: 'medium', due_date: null,
    remind_at: null, notified_at: null, waiting_reason: null, position: 0, started_at: null,
    status_changed_at: '2026-12-20T10:00:00.000Z', completed_at: null, contact_id: null,
    created_by: 'u1', assigned_to: 'u1', contact: null,
    ...over,
  } as WorkItem;
}

const PADRAO = colunasPadraoTrilho();
const colunaPadrao = (s: WorkItemStatus) => PADRAO.find(c => c.status === s)!;
const REVISAO: ColunaConfig = {
  id: 'c-revisao', quadro_id: 'q1', nome: 'Revisão', status: 'doing', posicao: 3, limite_cartoes: 5, ativo: true,
};

const base = {
  isLoading: false,
  dragSourceColunaId: null as string | null,
  onOpen: vi.fn(),
  onMoveTo: vi.fn(),
  onDelete: vi.fn(),
};

const wrap = (ui: ReactNode) => render(<TooltipProvider>{ui}</TooltipProvider>);

beforeEach(() => {
  h.dropDisabled = {};
  h.toastError.mockClear();
});
afterEach(() => cleanup());

describe('QLA-1 — limites da coluna no quadro de time', () => {
  it('quadro de time: "Fazendo" sem teto próprio não trava pelo pessoal de 3 (3 pessoas fazendo)', () => {
    const fazendo = [item({ id: 'a', status: 'doing', assigned_to: 'ana' }), item({ id: 'b', status: 'doing', assigned_to: 'bia' }), item({ id: 'c', status: 'doing', assigned_to: 'caio' })];
    wrap(<BoardColumn {...base} coluna={colunaPadrao('doing')} items={fazendo} doingCount={3} quadroDeTime />);

    expect(h.dropDisabled.doing).toBe(false);
    expect(screen.queryByText('3/3')).toBeNull();
    expect(screen.queryByTestId('col-limit-bar-doing')).toBeNull();
    expect(screen.queryByText(/Seu limite é de 3/)).toBeNull();
    // o menu "Mover para" de cada cartão também não trava pelo pessoal de 3
    for (const c of screen.getAllByTestId('card-falso')) expect(c.getAttribute('data-doing')).toBe('0');
  });

  it('quadro pessoal: "Fazendo" 3/3 continua travando o que vem de fora (de sempre)', () => {
    const fazendo = [item({ id: 'a', status: 'doing' }), item({ id: 'b', status: 'doing' }), item({ id: 'c', status: 'doing' })];
    wrap(<BoardColumn {...base} coluna={colunaPadrao('doing')} items={fazendo} doingCount={3} />);

    expect(h.dropDisabled.doing).toBe(true);
    expect(screen.getByText('3/3')).toBeTruthy();
    expect(screen.getByText('Seu limite é de 3 tarefas em execução.')).toBeTruthy();
  });

  it('coluna com teto próprio vazia mostra 0/5 e aceita o drop, mesmo com 5 em "Fazendo" no time', () => {
    wrap(<BoardColumn {...base} coluna={REVISAO} items={[]} doingCount={5} quadroDeTime totalNaColuna={0} />);

    expect(screen.getByText('0/5')).toBeTruthy();
    expect(h.dropDisabled['c-revisao']).toBe(false);
    expect(screen.getByText('Esta coluna aceita até 5 cartões.')).toBeTruthy();
    expect(screen.queryByText(/Seu limite é de/)).toBeNull();
  });

  it('coluna com teto próprio cheia (contando a coluna inteira, não o recorte) recusa o drop', () => {
    const visiveis = [item({ id: 'r1', status: 'doing' })];
    wrap(<BoardColumn {...base} coluna={REVISAO} items={visiveis} doingCount={0} quadroDeTime totalNaColuna={5} />);

    expect(screen.getByText('5/5')).toBeTruthy();
    expect(h.dropDisabled['c-revisao']).toBe(true);
  });

  it('TasksBoardMode de time repassa a contagem completa da coluna e o modo de time', () => {
    const fazendo = [item({ id: 'a', status: 'doing', assigned_to: 'ana' }), item({ id: 'b', status: 'doing', assigned_to: 'bia' }), item({ id: 'c', status: 'doing', assigned_to: 'caio' })];
    const byStatus = { backlog: [], todo: [item({ id: 't1' })], doing: fazendo, waiting: [], done: [], cancelled: [] };
    wrap(
      <TasksBoardMode
        byStatus={byStatus}
        byStatusFull={byStatus}
        isLoading={false}
        limitePorPessoa={null}
        onMove={vi.fn()}
        onReorder={vi.fn()}
        onOpen={vi.fn()}
        onDelete={vi.fn()}
        onCreate={vi.fn(async () => {})}
      />,
    );
    expect(h.dropDisabled.doing).toBe(false);
    expect(screen.queryByTestId('col-limit-bar-doing')).toBeNull();
  });
});

describe('QLA-5 — transição inválida no arrasto avisa', () => {
  it('Concluído → Fazendo: toast explicativo, tranco no destino e nenhum movimento', () => {
    const onMove = vi.fn();
    const byStatus = {
      backlog: [], todo: [], doing: [], waiting: [], cancelled: [],
      done: [item({ id: 'd1', status: 'done', completed_at: new Date().toISOString() })],
    };
    wrap(
      <TasksBoardMode
        byStatus={byStatus}
        isLoading={false}
        doingCount={0}
        onMove={onMove}
        onReorder={vi.fn()}
        onOpen={vi.fn()}
        onDelete={vi.fn()}
        onCreate={vi.fn(async () => {})}
      />,
    );

    act(() => {
      h.onDragEnd?.({
        draggableId: 'd1',
        source: { droppableId: 'done', index: 0 },
        destination: { droppableId: 'doing', index: 0 },
        reason: 'DROP', mode: 'FLUID', type: 'DEFAULT', combine: null,
      });
    });

    expect(onMove).not.toHaveBeenCalled();
    expect(h.toastError).toHaveBeenCalledTimes(1);
    expect(String(h.toastError.mock.calls[0][0])).toMatch(/não permitido/i);
    expect(document.querySelector('[data-coluna-id="doing"]')?.className).toContain('border-destructive');
  });
});
