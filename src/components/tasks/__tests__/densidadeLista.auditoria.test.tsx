/**
 * UI-3 (auditoria): "Densidade da lista" no menu ⋮ precisa mudar a Lista. Antes
 * o rádio gravava `density` no TasksUiContext e nenhuma superfície lia — a
 * escolha "Compacta" não mudava nada na tela.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { TooltipProvider } from '@/components/ui/tooltip';
import { TasksHeaderMenu } from '../shared/TasksHeaderMenu';
import { TasksUiProvider } from '../shared/TasksUiContext';
import { TasksListMode } from '../list/TasksListMode';
import type { BucketsByDue } from '../../../hooks/tasks/workItemAggregates';
import type { WorkItem } from '../../../hooks/tasks/workItem.types';
import { makeTaskRow } from '../../../test/mocks/tarefas';

const vazio: WorkItem[] = [];
const byDue: BucketsByDue = {
  overdue: vazio,
  today: vazio,
  tomorrow: vazio,
  upcoming: vazio,
  noDue: [makeTaskRow({ id: 't1', title: 'Ligar para o cliente', due_date: null }) as unknown as WorkItem],
  done7d: vazio,
  doneOlder: vazio,
};

function renderTela(comProvedor = true) {
  const lista = (
    <TasksListMode
      byDue={byDue}
      isLoading={false}
      hasMounted={{ current: true }}
      onOpen={vi.fn()}
      onToggleDone={vi.fn()}
      onMoveTo={vi.fn()}
      onDelete={vi.fn()}
      onClearFilter={vi.fn()}
    />
  );
  return render(
    <TooltipProvider>
      {comProvedor ? (
        <TasksUiProvider>
          <TasksHeaderMenu />
          {lista}
        </TasksUiProvider>
      ) : lista}
    </TooltipProvider>,
  );
}

const abrirMenu = async () => {
  fireEvent.keyDown(screen.getByRole('button', { name: 'Mais opções do módulo' }), { key: 'Enter', code: 'Enter' });
  return screen.findByRole('menu');
};

beforeEach(() => {
  const proto = Element.prototype as unknown as Record<string, () => unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => undefined;
  proto.releasePointerCapture ??= () => undefined;
  proto.scrollIntoView ??= () => undefined;
});

afterEach(() => cleanup());

describe('UI-3 — "Densidade da lista" muda o card da Lista', () => {
  it('nasce confortável e "Compacta" encolhe o card', async () => {
    renderTela();
    const card = screen.getByTestId('work-item-card');
    expect(card.getAttribute('data-density')).toBe('comfortable');
    expect(card.className).toContain('min-h-[72px]');

    await abrirMenu();
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Compacta' }));

    const compacto = screen.getByTestId('work-item-card');
    expect(compacto.getAttribute('data-density')).toBe('compact');
    expect(compacto.className).toContain('min-h-[52px]');
    expect(compacto.className).not.toContain('min-h-[72px]');
  });

  it('fora do TasksUiProvider a Lista segue confortável (sem lançar)', () => {
    renderTela(false);
    expect(screen.getByTestId('work-item-card').getAttribute('data-density')).toBe('comfortable');
  });
});
