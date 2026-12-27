/**
 * Auditoria do módulo (grupo E-quadro) — TasksModule:
 *
 * QLA-2  refetch que falha com a lista em cache não troca a tela pela de erro
 *        (o painel aberto e o rascunho continuam); aparece um aviso discreto.
 * QLA-3  "Atrasadas"/"Para hoje" andam com o relógio, sem depender de dado novo.
 * QLA-4  "Movida para…" só é anunciado depois que o servidor aceitou, e a
 *        recusa não vira promise rejeitada solta.
 * QLA-6  o painel move o cartão de quadro de time com o limite do quadro e a
 *        coluna do destino (não com o pessoal de 3).
 * QLA-7  as abas Regras/Robôs mostram o seletor do quadro em que agem.
 * QLA-12 storage bloqueado não derruba o módulo.
 * UI-4   no quadro de time o card "Fazendo" usa o `limite_por_pessoa` dele.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@/components/ui/tooltip';
import { registrarAdaptadorTarefas, type FonteDeTarefas, type LinhaTarefa } from '../../../adapter';
import type { ConfigQuadros } from '../../../hooks/tasks/colunasPorTime';
import type { FonteDeRegras } from '../../../adapters/supabaseRegrasTarefa';
import { TasksModule } from '../TasksModule';

const t = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: t.error, info: vi.fn(), warning: vi.fn(), dismiss: vi.fn() } }));

const linha = (over: Partial<LinhaTarefa>): LinhaTarefa => ({
  id: 'x', title: 'x', description: null, status: 'todo', priority: 'medium', due_date: null, remind_at: null,
  notified_at: null, waiting_reason: null, position: 0, started_at: null, status_changed_at: '2026-12-13T00:00:00Z',
  completed_at: null, contact_id: null, created_by: 'ana', assigned_to: 'ana', created_at: '2026-12-13T00:00:00Z',
  updated_at: '2026-12-13T00:00:00Z', ...over,
});

const CONFIG_TIME: ConfigQuadros = {
  quadros: [
    { id: 'q-time', sistema: 'finance', time_id: 'financeiro', nome: 'Faturamento', ativo: true, slug: 'faturamento', posicao: 0, limite_por_pessoa: 5 },
    { id: 'q-outro', sistema: 'finance', time_id: 'cobranca', nome: 'Cobrança', ativo: true, slug: 'cobranca', posicao: 1 },
  ],
  colunas: [
    { id: 'c-afazer', quadro_id: 'q-time', nome: 'Emitir', status: 'todo', posicao: 0, limite_cartoes: null, ativo: true },
    { id: 'c-fazendo', quadro_id: 'q-time', nome: 'Emitindo', status: 'doing', posicao: 1, limite_cartoes: null, ativo: true },
  ],
};

interface Registro {
  linhas: () => LinhaTarefa[];
  quadros?: ConfigQuadros;
  atualizar?: FonteDeTarefas['atualizar'];
  regras?: boolean;
}

function registrar({ linhas, quadros, atualizar, regras }: Registro) {
  const fonte: FonteDeTarefas = {
    listar: vi.fn(async () => linhas()),
    listarParaBadge: vi.fn(async () => []),
    inserir: vi.fn(async () => 'novo'),
    atualizar: atualizar ?? vi.fn(async () => {}),
    atualizarContando: vi.fn(async () => 1),
    gravarPosicoes: vi.fn(async () => {}),
    assinarMudancas: vi.fn(() => () => {}),
    ...(quadros ? { listarQuadros: vi.fn(async (): Promise<ConfigQuadros> => quadros) } : {}),
  };
  const fonteRegras: FonteDeRegras = {
    listar: vi.fn(async () => []),
    salvar: vi.fn(async () => ({ ok: true as const, id: 'r1' })),
    remover: vi.fn(async () => ({ ok: true as const, desligada: true })),
    podeConfigurar: vi.fn(async () => true),
  };
  registrarAdaptadorTarefas({ fonte, useUsuarioId: () => 'ana', ...(regras ? { regras: fonteRegras } : {}) });
  return fonte;
}

function renderModulo() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const r = render(
    <MemoryRouter>
      <TooltipProvider>
        <QueryClientProvider client={qc}>
          <TasksModule />
        </QueryClientProvider>
      </TooltipProvider>
    </MemoryRouter>,
  );
  return { ...r, qc };
}

const narrados = () => screen.getAllByTestId('kpi-live').map(e => e.textContent);
const regiaoViva = () => screen.getByTestId('tasks-live');

beforeEach(() => {
  // jsdom não tem as APIs que o Radix Select (Estado do painel) usa.
  if (!Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.setPointerCapture = () => {};
    Element.prototype.releasePointerCapture = () => {};
  }
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
  t.error.mockClear();
  window.history.replaceState(null, '', '/tarefas');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('QLA-12 — storage bloqueado', () => {
  it('ler e gravar o modo com localStorage lançando SecurityError não derruba o módulo', async () => {
    registrar({ linhas: () => [linha({ id: 't1', title: 'Ligar para o banco' })] });
    const bloqueado = {
      configurable: true,
      get() { throw new DOMException('O acesso ao storage foi negado', 'SecurityError'); },
    };
    const alvos = Array.from(new Set<object>([window, globalThis]));
    const originais = alvos.map(a => Object.getOwnPropertyDescriptor(a, 'localStorage'));
    alvos.forEach(a => Object.defineProperty(a, 'localStorage', bloqueado));
    try {
      renderModulo();
      expect(await screen.findByText('Ligar para o banco')).toBeTruthy();
      // gravar o modo (setItem) também não pode lançar dentro do handler
      fireEvent.click(screen.getByRole('button', { name: 'Quadro' }));
      await waitFor(() => expect(document.querySelector('[data-coluna-id="doing"]')).not.toBeNull());
    } finally {
      alvos.forEach((a, i) => { const d = originais[i]; if (d) Object.defineProperty(a, 'localStorage', d); });
    }
  });
});

describe('QLA-2 — refetch que falha com dado em cache', () => {
  it('mantém a tela e o painel aberto e mostra um aviso com "Tentar novamente"', async () => {
    let falhar = false;
    registrar({
      linhas: () => {
        if (falhar) throw new Error('500');
        return [linha({ id: 't1', title: 'Ligar para o banco' })];
      },
    });
    window.history.replaceState(null, '', '/tarefas?task=t1');
    const { qc } = renderModulo();
    expect(await screen.findByTestId('work-item-sheet')).toBeTruthy();

    falhar = true;
    await act(async () => { await qc.refetchQueries(); });

    expect(await screen.findByTestId('tasks-refetch-error')).toBeTruthy();
    expect(screen.queryByText('Não foi possível carregar suas tarefas')).toBeNull();
    expect(screen.getByTestId('work-item-sheet')).toBeTruthy();
    expect(screen.getAllByText('Ligar para o banco').length).toBeGreaterThan(0);
  });

  it('sem nada carregado, a tela cheia de erro continua (de sempre)', async () => {
    registrar({ linhas: () => { throw new Error('500'); } });
    renderModulo();
    expect(await screen.findByText('Não foi possível carregar suas tarefas')).toBeTruthy();
  });
});

describe('QLA-3 — o relógio dos baldes e KPIs anda', () => {
  it('prazo de hoje às 14h vira "Atrasadas" depois das 14h, sem dado novo', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 20, 10, 0, 0));
    const intervalos: Array<{ cb: () => void; ms: number | undefined }> = [];
    const original = window.setInterval.bind(window);
    vi.spyOn(window, 'setInterval').mockImplementation(((cb: () => void, ms?: number) => {
      intervalos.push({ cb, ms });
      return original(cb, ms);
    }) as typeof window.setInterval);

    registrar({ linhas: () => [linha({ id: 't1', title: 'Emitir nota', due_date: new Date(2026, 11, 20, 14, 0, 0).toISOString() })] });
    renderModulo();
    await screen.findByText('Emitir nota');
    await waitFor(() => expect(narrados()).toContain('Para hoje: 1'));
    expect(narrados()).toContain('Atrasadas: 0');

    vi.setSystemTime(new Date(2026, 11, 20, 15, 0, 0));
    act(() => { intervalos.filter(i => i.ms === 60_000).forEach(i => i.cb()); });

    await waitFor(() => expect(narrados()).toContain('Atrasadas: 1'));
    expect(narrados()).toContain('Para hoje: 0');
    expect(screen.getByText(/0 para hoje/)).toBeTruthy();
  });
});

describe('QLA-4 — "Movida para…" só depois do servidor', () => {
  const rejeicoesSoltas: unknown[] = [];
  const aoRejeitar = (r: unknown) => { rejeicoesSoltas.push(r); };
  beforeEach(() => {
    rejeicoesSoltas.length = 0;
    process.on('unhandledRejection', aoRejeitar);
    localStorage.setItem('tasks-mode', 'board');
  });
  afterEach(() => { process.off('unhandledRejection', aoRejeitar); });

  const moverComTeclado = async () => {
    await screen.findByText('Ligar para o banco');
    const card = document.querySelector<HTMLElement>('[data-item-id="t1"]')!;
    card.focus();
    fireEvent.keyDown(card, { key: 'ArrowRight', altKey: true });
  };

  it('recusa do servidor: nada é anunciado e a rejeição não fica solta', async () => {
    registrar({
      linhas: () => [linha({ id: 't1', title: 'Ligar para o banco', status: 'todo' })],
      atualizar: vi.fn(async () => { throw Object.assign(new Error('coluna cheia'), { hint: 'coluna_cheia' }); }),
    });
    renderModulo();
    await moverComTeclado();

    await waitFor(() => expect(t.error).toHaveBeenCalled());
    await new Promise(r => setTimeout(r, 30));
    expect(regiaoViva().textContent).not.toContain('Movida');
    expect(rejeicoesSoltas).toEqual([]);
  });

  it('aceito pelo servidor: anuncia "Movida para Fazendo (1 de 3)"', async () => {
    registrar({ linhas: () => [linha({ id: 't1', title: 'Ligar para o banco', status: 'todo' })] });
    renderModulo();
    await moverComTeclado();
    await waitFor(() => expect(regiaoViva().textContent).toContain('Movida para Fazendo (1 de 3)'));
  });
});

describe('QLA-6 / UI-4 — cartão de quadro de time', () => {
  const LINHAS = () => [
    linha({ id: 'p1', title: 'Pessoal 1', status: 'doing' }),
    linha({ id: 'p2', title: 'Pessoal 2', status: 'doing' }),
    linha({ id: 'p3', title: 'Pessoal 3', status: 'doing' }),
    linha({ id: 't-time', title: 'Emitir NF da ACME', status: 'todo', quadro_id: 'q-time', coluna_id: 'c-afazer' }),
  ];

  it('QLA-6: o painel move para "Fazendo" com o limite do quadro e grava a coluna do destino', async () => {
    const atualizar = vi.fn(async () => {});
    registrar({ linhas: LINHAS, quadros: CONFIG_TIME, atualizar });
    window.history.replaceState(null, '', '/tarefas?task=t-time');
    renderModulo();
    await screen.findByTestId('work-item-sheet');

    const trigger = screen.getByTestId('sheet-estado');
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown', code: 'ArrowDown' });
    // sem a correção a opção vinha desabilitada como "Fazendo está cheio (3/3)"
    fireEvent.click(await screen.findByRole('option', { name: 'Fazendo' }));
    fireEvent.click(screen.getByTestId('sheet-salvar'));

    await waitFor(() => expect(atualizar).toHaveBeenCalledWith(
      't-time',
      expect.objectContaining({ status: 'doing', coluna_id: 'c-fazendo' }),
    ));
    expect(t.error).not.toHaveBeenCalled();
  });

  it('UI-4: no quadro de time o card "Fazendo" conta os seus cartões nele contra o limite do quadro', async () => {
    localStorage.setItem('tasks-mode', 'board');
    window.history.replaceState(null, '', '/tarefas?quadro=faturamento');
    registrar({ linhas: LINHAS, quadros: CONFIG_TIME });
    renderModulo();
    await screen.findByText('Emitir NF da ACME');
    await waitFor(() => expect(narrados()).toContain('Fazendo: 0/5'));
  });
});

describe('QLA-7 — Regras mostram o quadro em que agem', () => {
  it('a aba Regras traz o seletor do quadro, e trocar grava ?quadro=', async () => {
    localStorage.setItem('tasks-mode', 'regras');
    registrar({ linhas: () => [], quadros: CONFIG_TIME, regras: true });
    renderModulo();
    const select = await screen.findByTestId('board-quadro-select');
    expect((select as HTMLSelectElement).value).toBe('faturamento');
    fireEvent.change(select, { target: { value: 'cobranca' } });
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('quadro')).toBe('cobranca'));
  });
});
