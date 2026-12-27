/**
 * HK-12 — a tela grava e mostra prazo/lembrete no fuso do MÓDULO
 * (America/Sao_Paulo, o da SLA), mesmo com o aparelho em outro fuso.
 *
 * O processo roda em Tóquio (UTC+9) durante este arquivo: segunda 19/10/2026
 * 15:00 em São Paulo é terça 20/10 03:00 lá. Antes, o chip "Hoje" gravava o
 * 23:59 de Tóquio (11:59 de SP), "Amanhã 9h" o 9h de Tóquio e a Agenda abria no
 * dia 20, com o alarme das 09:00 de SP sumido da faixa.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@/components/ui/tooltip';

vi.mock('../shared/ContactCombobox', () => ({
  ContactCombobox: ({ testId }: { testId?: string }) => (
    <button type="button" data-testid={testId} aria-expanded="false" />
  ),
}));

import { QuickAdd } from '../shared/QuickAdd';
import { TasksAgendaMode } from '../agenda/TasksAgendaMode';
import type { WorkItem } from '../../../hooks/tasks/workItem.types';
import type { WorkItemInput } from '../../../hooks/tasks/useMyWorkItems';

/** Segunda, 19/10/2026, 15:00 em São Paulo. */
const AGORA = new Date('2026-10-19T18:00:00.000Z');
/** 19/10 23:59 em São Paulo — o "dia inteiro" de hoje. */
const HOJE_DIA_INTEIRO = '2026-10-20T02:59:00.000Z';

let tzAnterior: string | undefined;
beforeAll(() => {
  tzAnterior = process.env.TZ;
  process.env.TZ = 'Asia/Tokyo';
});
afterAll(() => {
  if (tzAnterior === undefined) delete process.env.TZ;
  else process.env.TZ = tzAnterior;
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(AGORA);
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

function item(over: Partial<WorkItem>): WorkItem {
  return {
    id: 'a1',
    title: 'Ligar para o cliente',
    description: null,
    status: 'todo',
    priority: 'medium',
    due_date: null,
    remind_at: null,
    notified_at: null,
    waiting_reason: null,
    position: 0,
    started_at: null,
    status_changed_at: AGORA.toISOString(),
    completed_at: null,
    contact_id: null,
    created_by: 'p1',
    assigned_to: 'p1',
    created_at: AGORA.toISOString(),
    updated_at: AGORA.toISOString(),
    ...over,
  } as WorkItem;
}

describe('HK-12 — QuickAdd com o aparelho fora do fuso de SP', () => {
  it('o processo deste arquivo está mesmo em Tóquio', () => {
    expect(AGORA.getDate()).toBe(20);
    expect(AGORA.getHours()).toBe(3);
  });

  it('chip "Hoje" grava 23:59 de São Paulo', async () => {
    const onAdd = vi.fn().mockResolvedValue(undefined);
    render(<QuickAdd onAdd={onAdd} />);
    const input = screen.getByTestId('quick-add-input');
    fireEvent.change(input, { target: { value: 'Com prazo' } });
    fireEvent.click(screen.getByTestId('quick-add-chip-today'));
    expect(screen.getByTestId('quick-add-chip-date').textContent).toContain('19/10');
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(onAdd).toHaveBeenCalledTimes(1));
    expect((onAdd.mock.calls[0][0] as WorkItemInput).dueDate).toBe(HOJE_DIA_INTEIRO);
  });

  it('lembrete "Amanhã 9h" é 9h de São Paulo', async () => {
    const onAdd = vi.fn().mockResolvedValue(undefined);
    render(<QuickAdd onAdd={onAdd} />);
    const input = screen.getByTestId('quick-add-input');
    fireEvent.change(input, { target: { value: 'Com lembrete' } });
    fireEvent.click(screen.getByTestId('quick-add-chip-remind'));
    fireEvent.click(screen.getByText('Amanhã 9h'));
    expect(screen.getByTestId('quick-add-chip-remind').textContent).toContain('20/10 09:00');
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(onAdd).toHaveBeenCalledTimes(1));
    expect((onAdd.mock.calls[0][0] as WorkItemInput).remindAt).toBe('2026-10-20T12:00:00.000Z');
  });

  it('dia clicado no calendário vira 23:59 de SP daquele dia', async () => {
    const onAdd = vi.fn().mockResolvedValue(undefined);
    render(<QuickAdd onAdd={onAdd} />);
    const input = screen.getByTestId('quick-add-input');
    fireEvent.change(input, { target: { value: 'Pelo calendário' } });
    fireEvent.click(screen.getByTestId('quick-add-chip-date'));
    const grade = await screen.findByRole('grid');
    fireEvent.click(within(grade).getByText('22'));
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(onAdd).toHaveBeenCalledTimes(1));
    expect((onAdd.mock.calls[0][0] as WorkItemInput).dueDate).toBe('2026-10-23T02:59:00.000Z');
  });
});

describe('HK-12 — Agenda com o aparelho fora do fuso de SP', () => {
  function renderAgenda(items: WorkItem[]) {
    const onCreate = vi.fn().mockResolvedValue(undefined);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    render(
      <QueryClientProvider client={qc}>
        <TooltipProvider>
          <TasksAgendaMode
            items={items}
            overdue={[]}
            isLoading={false}
            onCreate={onCreate}
            onOpen={vi.fn()}
            onToggleDone={vi.fn()}
            onMoveTo={vi.fn()}
            onDelete={vi.fn()}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    return onCreate;
  }

  it('a faixa abre no dia de SP e o alarme mostra a hora de SP', () => {
    renderAgenda([item({ id: 'al', title: 'Alarme das nove', remind_at: '2026-10-19T12:00:00.000Z' })]);

    const dias = screen.getAllByRole('button', { name: /\d+ de /i });
    expect(dias[0].getAttribute('aria-label')).toMatch(/^19 de outubro/);

    const alarmes = screen.getByRole('region', { name: 'Alarmes' });
    expect(within(alarmes).getByText('09:00')).toBeTruthy();
    expect(within(alarmes).getByText('Alarme das nove')).toBeTruthy();
  });

  it('o QuickAdd da Agenda cria no 23:59 de SP do dia selecionado', async () => {
    const onCreate = renderAgenda([]);
    const input = screen.getByTestId('quick-add-input');
    fireEvent.change(input, { target: { value: 'No dia' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
    expect((onCreate.mock.calls[0][0] as WorkItemInput).dueDate).toBe(HOJE_DIA_INTEIRO);
  });
});
