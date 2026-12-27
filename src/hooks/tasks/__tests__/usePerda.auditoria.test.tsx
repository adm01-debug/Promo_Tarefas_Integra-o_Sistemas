/**
 * Auditoria (grupo C-hooks) — HK-11: a coluna "Perdido / Cancelado" não pode
 * dizer "nada perdido" enquanto a leitura não respondeu ou falhou.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, renderHook, screen, waitFor, act, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@/components/ui/tooltip';
import { registrarAdaptadorTarefas, type FonteDeTarefas, type LinhaTarefa } from '../../../adapter';
import { usePerdidos } from '../usePerda';
import { TasksModule } from '../../../components/tasks/TasksModule';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(), dismiss: vi.fn() } }));
vi.mock('../../../lib/undoToast', () => ({ undoToast: vi.fn() }));

const linha = (over: Partial<LinhaTarefa>): LinhaTarefa => ({
  id: 'x', title: 'x', description: null, status: 'todo', priority: 'medium', due_date: null, remind_at: null,
  notified_at: null, waiting_reason: null, position: 0, started_at: null, status_changed_at: '2026-12-13T00:00:00Z',
  completed_at: null, contact_id: null, created_by: 'ana', assigned_to: 'ana', created_at: '2026-12-13T00:00:00Z',
  updated_at: '2026-12-13T00:00:00Z', ...over,
});

let rejeitar: (e: Error) => void = () => {};
let resolver: (l: LinhaTarefa[]) => void = () => {};

function registrar() {
  const fonte: FonteDeTarefas = {
    listar: vi.fn(async () => [linha({ id: 't1', title: 'Orçar brindes ACME' })]),
    listarParaBadge: vi.fn(async () => []),
    inserir: vi.fn(async () => 'novo'),
    atualizar: vi.fn(async () => {}),
    atualizarContando: vi.fn(async () => 1),
    gravarPosicoes: vi.fn(async () => {}),
    assinarMudancas: vi.fn(() => () => {}),
    motivosCancelamento: vi.fn(async () => ['Valor']),
    listarCanceladas: vi.fn(() => new Promise<LinhaTarefa[]>((res, rej) => { resolver = res; rejeitar = rej; })),
  };
  registrarAdaptadorTarefas({ fonte, useUsuarioId: () => 'ana' });
}

const novoQc = () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });

beforeEach(() => {
  registrar();
  localStorage.setItem('tasks-mode', 'board');
  window.history.replaceState(null, '', '/tarefas');
});
afterEach(() => { cleanup(); localStorage.clear(); });

describe('HK-11 — usePerdidos só devolve lista depois de a fonte responder', () => {
  it('carregando e erro viram null (não "lista vazia")', async () => {
    const qc = novoQc();
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => ({ lista: usePerdidos(), qc }), { wrapper });
    expect(result.current.lista).toBeNull();
    await act(async () => { rejeitar(new Error('rls')); });
    await waitFor(() => expect(qc.getQueryState(['tarefas-perdidos', 'ana'])?.status).toBe('error'));
    expect(result.current.lista).toBeNull();
  });

  it('resposta vazia da fonte vira []', async () => {
    const qc = novoQc();
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => usePerdidos(), { wrapper });
    await act(async () => { resolver([]); });
    await waitFor(() => expect(result.current).toEqual([]));
  });
});

describe('HK-11 — quadro: a coluna Perdido não afirma "nada perdido" sem ter lido', () => {
  function renderModulo() {
    return render(
      <MemoryRouter>
        <TooltipProvider>
          <QueryClientProvider client={novoQc()}>
            <TasksModule />
          </QueryClientProvider>
        </TooltipProvider>
      </MemoryRouter>,
    );
  }

  it('durante o carregamento e após o erro não mostra "(0)" nem "Nada perdido"', async () => {
    renderModulo();
    await screen.findByText('Orçar brindes ACME');
    expect(screen.queryByTestId('board-perdidos')).toBeNull();
    await act(async () => { rejeitar(new Error('rls')); });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('board-perdidos')).toBeNull();
    expect(screen.queryByText('Nada perdido nos últimos 30 dias.')).toBeNull();
  });

  it('com a resposta vazia, a coluna aparece com (0)', async () => {
    renderModulo();
    await screen.findByText('Orçar brindes ACME');
    await act(async () => { resolver([]); });
    const toggle = await screen.findByTestId('board-perdidos-toggle');
    expect(toggle.textContent).toContain('(0)');
  });
});
