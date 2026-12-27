/**
 * Auditoria de front-end, grupo G-shell (UI-1, UI-7, FP-9, FP-10).
 *
 * O jsdom não faz layout nem pinta: para o UI-1 o que dá para provar é que o
 * contêiner cria o próprio contexto de empilhamento (`isolate`), condição para
 * a pílula `-z-10` ficar acima do `bg-card` e não atrás dele.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

vi.mock('../ContactCombobox', () => ({
  ContactCombobox: ({ testId }: { testId?: string }) => (
    <button type="button" data-testid={testId} aria-expanded="false" />
  ),
}));

import { ModeSwitcher } from '../ModeSwitcher';
import { TasksFilterBar } from '../TasksFilterBar';
import { QuickAdd } from '../QuickAdd';
import { TasksUiProvider } from '../TasksUiContext';
import { esquecerRascunhoDaCaptura, lerRascunhoDaCaptura } from '../new-task/rascunhoDaCaptura';
import { TooltipProvider } from '@/components/ui/tooltip';

beforeEach(() => {
  esquecerRascunhoDaCaptura();
});
afterEach(() => cleanup());

describe('UI-1 — ModeSwitcher: a pílula do modo ativo fica visível', () => {
  it('o contêiner isola o empilhamento, então a pílula -z-10 pinta acima do bg-card', () => {
    render(<ModeSwitcher mode="list" onChange={() => {}} />);
    const contêiner = screen.getByTestId('tasks-mode');
    expect(contêiner.className.split(/\s+/)).toContain('isolate');
    expect(contêiner.className).toContain('bg-card');
  });
});

describe('UI-7 — TasksFilterBar: o nome acessível traz o valor filtrado', () => {
  const comuns = {
    searchText: '',
    onSearch: vi.fn(),
    onPrio: vi.fn(),
    onContact: vi.fn(),
    onToggleAlarm: vi.fn(),
    onToggleDone: vi.fn(),
    onClear: vi.fn(),
  };

  it('o gatilho de Contato anuncia o contato escolhido', () => {
    render(
      <TooltipProvider>
        <TasksFilterBar
          {...comuns}
          filters={{ q: '', prio: 'all', contact: 'c1', alarm: false, done: true }}
          contactOptions={[{ id: 'c1', name: 'Maria Silva' }]}
          isActive
        />
      </TooltipProvider>,
    );
    expect(screen.getByRole('button', { name: 'Contato Maria Silva' })).toBeTruthy();
  });

  it('o gatilho de Prioridade anuncia a prioridade escolhida', () => {
    render(
      <TooltipProvider>
        <TasksFilterBar
          {...comuns}
          filters={{ q: '', prio: 'high', contact: null, alarm: false, done: true }}
          contactOptions={[]}
          isActive
        />
      </TooltipProvider>,
    );
    expect(screen.getByRole('combobox', { name: 'Prioridade Alta' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Contato Todos os contatos' })).toBeTruthy();
  });
});

describe('FP-9 — QuickAdd: os chips anunciam o valor escolhido', () => {
  it('Data, Lembrete e Prioridade trazem o valor no nome acessível', () => {
    render(<QuickAdd onAdd={vi.fn().mockResolvedValue(undefined)} />);

    expect(screen.getByTestId('quick-add-chip-date').getAttribute('aria-label')).toBe('Data');
    expect(screen.getByTestId('quick-add-chip-remind').getAttribute('aria-label')).toBe('Lembrete');
    expect(screen.getByTestId('quick-add-chip-priority').getAttribute('aria-label')).toBe('Prioridade: Média');

    fireEvent.click(screen.getByTestId('quick-add-chip-today'));
    const data = screen.getByTestId('quick-add-chip-date');
    const rotuloData = (data.textContent ?? '').trim();
    expect(rotuloData).not.toBe('Data');
    expect(data.getAttribute('aria-label')).toBe(`Data: ${rotuloData}`);

    fireEvent.click(screen.getByTestId('quick-add-chip-remind'));
    fireEvent.click(screen.getByText('Em 1 h'));
    const lembrete = screen.getByTestId('quick-add-chip-remind');
    const rotuloLembrete = (lembrete.textContent ?? '').trim();
    expect(rotuloLembrete).toMatch(/^\d{2}\/\d{2} \d{2}:\d{2}$/);
    expect(lembrete.getAttribute('aria-label')).toBe(`Lembrete: ${rotuloLembrete}`);

    fireEvent.click(screen.getByTestId('quick-add-chip-priority'));
    fireEvent.click(screen.getByTestId('quick-add-priority-high'));
    expect(screen.getByTestId('quick-add-chip-priority').getAttribute('aria-label')).toBe('Prioridade: Alta');
  });
});

describe('FP-10 — QuickAdd: "Mais opções…" esvazia a captura', () => {
  it('depois de levar o rascunho ao modal, o campo fica vazio e um Enter não cria de novo', () => {
    const onAdd = vi.fn().mockResolvedValue(undefined);
    render(
      <TasksUiProvider>
        <QuickAdd onAdd={onAdd} compact />
      </TasksUiProvider>,
    );
    const input = screen.getByTestId('quick-add-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Ligar fornecedor' } });

    fireEvent.click(screen.getByTestId('quick-add-more'));

    expect(lerRascunhoDaCaptura()?.title).toBe('Ligar fornecedor');
    expect(input.value).toBe('');

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onAdd).not.toHaveBeenCalled();
  });
});
