/**
 * Auditoria (grupo C-hooks) — HK-2, HK-4, HK-5, HK-6, HK-7, HK-10, HK-11 e HK-3.
 *
 * Usa uma fonte falsa com `vi.fn` em vez do cliente Supabase do harness: os
 * casos precisam de escritas que falham numa etapa e passam na outra, e de
 * promessas que ficam pendentes enquanto outra mutation roda.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const m = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(), dismiss: vi.fn() },
  undoToast: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: m.toast }));
vi.mock('../../../lib/undoToast', () => ({ undoToast: m.undoToast }));

import { registrarAdaptadorTarefas, type FonteDeTarefas, type LinhaTarefa, type LinhaBadge } from '../../../adapter';
import { useMyWorkItems, useMyWorkItemsBadgeInfo, workItemsKey } from '../useMyWorkItems';
import { usePerdidosEstado, perdidosKey } from '../usePerda';
import { useWorkItemNotifications } from '../useWorkItemNotifications';
import type { Notification } from '../../../hospedeiro/useNotifications';
import type { WorkItem } from '../workItem.types';

function linha(over: Partial<LinhaTarefa> = {}): LinhaTarefa {
  return {
    id: 't1',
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
    status_changed_at: '2026-09-29T10:00:00.000Z',
    completed_at: null,
    contact_id: null,
    created_by: 'u1',
    assigned_to: 'u1',
    created_at: '2026-09-29T10:00:00.000Z',
    updated_at: '2026-09-29T10:00:00.000Z',
    contact: null,
    ...over,
  };
}

let linhas: LinhaTarefa[] = [];
let badge: LinhaBadge[] = [];
let aoMudar: (() => void) | null = null;

const fonte = {
  listar: vi.fn(async (): Promise<LinhaTarefa[]> => linhas),
  listarParaBadge: vi.fn(async (): Promise<LinhaBadge[]> => badge),
  inserir: vi.fn(async (): Promise<string | null> => 'novo'),
  atualizar: vi.fn<FonteDeTarefas['atualizar']>(async () => {}),
  atualizarContando: vi.fn<FonteDeTarefas['atualizarContando']>(async () => 1),
  gravarPosicoes: vi.fn<FonteDeTarefas['gravarPosicoes']>(async () => {}),
  assinarMudancas: vi.fn((_u: string, cb: () => void) => { aoMudar = cb; return () => {}; }),
  listarCanceladas: vi.fn(async (): Promise<LinhaTarefa[]> => []),
} satisfies FonteDeTarefas;

const notificacoes = { marcarComoLida: vi.fn(async () => {}) };

registrarAdaptadorTarefas({ fonte, notificacoes, useUsuarioId: () => 'u1' });

function makeQc() {
  return new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } } });
}
function wrapperDe(qc: QueryClient) {
  return ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client: qc }, children);
}

async function montar(rows: LinhaTarefa[]) {
  linhas = rows;
  const qc = makeQc();
  const view = renderHook(() => useMyWorkItems(), { wrapper: wrapperDe(qc) });
  await waitFor(() => expect(view.result.current.items).toHaveLength(rows.length));
  return { ...view, qc };
}

const itemPorId = (items: WorkItem[], id: string) => items.find((i) => i.id === id)!;

beforeEach(() => {
  vi.clearAllMocks();
  linhas = [];
  badge = [];
  aoMudar = null;
  fonte.atualizar.mockImplementation(async () => {});
  fonte.atualizarContando.mockImplementation(async () => 1);
  fonte.gravarPosicoes.mockImplementation(async () => {});
  fonte.listarCanceladas.mockImplementation(async () => []);
});

afterEach(() => { vi.useRealTimers(); });

describe('HK-2 — desfazer a conclusão de tarefa em Aguardando repõe o motivo', () => {
  it('o undo grava waiting_reason junto com status/completed_at/alarme', async () => {
    const { result } = await montar([linha({ id: 'w', status: 'waiting', waiting_reason: 'Cliente enviar arte' })]);

    await act(async () => { await result.current.complete(itemPorId(result.current.items, 'w')); });
    // a conclusão zera o motivo (fora de waiting)
    expect(fonte.atualizar.mock.calls[0][1]).toMatchObject({ status: 'done', waiting_reason: null });

    const { onUndo } = m.undoToast.mock.calls[0][0] as { onUndo: () => Promise<void> };
    await act(async () => { await onUndo(); });

    expect(fonte.atualizarContando).toHaveBeenCalledWith('w', expect.objectContaining({
      status: 'waiting',
      waiting_reason: 'Cliente enviar arte',
    }));
  });
});

describe('HK-11 — undo do cancelamento tira a tarefa da coluna Perdido', () => {
  it('restoreSnapshot invalida a query de perdidos', async () => {
    const { result, qc } = await montar([linha({ id: 'c' })]);
    await act(async () => { await result.current.cancel(itemPorId(result.current.items, 'c')); });

    const spy = vi.spyOn(qc, 'invalidateQueries');
    const { onUndo } = m.undoToast.mock.calls[0][0] as { onUndo: () => Promise<void> };
    await act(async () => { await onUndo(); });

    expect(spy).toHaveBeenCalledWith({ queryKey: perdidosKey('u1') });
  });

  it('usePerdidosEstado distingue carregando e erro de "nenhuma perda"', async () => {
    let falhar: (e: Error) => void = () => {};
    fonte.listarCanceladas.mockImplementation(() => new Promise<LinhaTarefa[]>((_r, rej) => { falhar = rej; }));
    const qc = makeQc();
    const { result } = renderHook(() => usePerdidosEstado(), { wrapper: wrapperDe(qc) });

    expect(result.current).toMatchObject({ itens: [], carregando: true, erro: false });
    await act(async () => { falhar(new Error('rls')); });
    await waitFor(() => expect(result.current).toMatchObject({ itens: [], carregando: false, erro: true }));
  });
});

describe('HK-4 — falha só na gravação da ordem não desfaz o movimento', () => {
  it('status gravado + gravarPosicoes falha: aviso de ordem, sem "Erro ao mover" e sem rollback', async () => {
    fonte.gravarPosicoes.mockImplementation(async () => { throw new Error('rede'); });
    const { result } = await montar([
      linha({ id: 'a', status: 'todo', position: 0 }),
      linha({ id: 'c', status: 'doing', position: 0 }),
    ]);

    await act(async () => {
      await result.current.move(itemPorId(result.current.items, 'a'), 'doing', { index: 0 });
    });

    expect(fonte.atualizar).toHaveBeenCalledWith('a', expect.objectContaining({ status: 'doing' }));
    expect(m.toast.warning).toHaveBeenCalledWith('Tarefa movida, mas a nova ordem não foi salva.');
    expect(m.toast.error).not.toHaveBeenCalledWith('Erro ao mover tarefa');
  });
});

describe('HK-5 — quadro de time: colunas com o mesmo status', () => {
  const rowsTime = () => [
    linha({ id: 'p1', status: 'doing', position: 0, coluna_id: 'producao' }),
    linha({ id: 'p2', status: 'doing', position: 1, coluna_id: 'producao' }),
    linha({ id: 'r1', status: 'doing', position: 0, coluna_id: 'revisao' }),
    linha({ id: 'r2', status: 'doing', position: 1, coluna_id: 'revisao' }),
  ];

  it('mover entre colunas do mesmo status persiste a ordem', async () => {
    const { result } = await montar(rowsTime());
    await act(async () => {
      await result.current.move(itemPorId(result.current.items, 'p2'), 'doing', {
        index: 1, coluna_id: 'revisao', limitePorPessoa: null,
      });
    });
    expect(fonte.gravarPosicoes).toHaveBeenCalledTimes(1);
  });

  it('a ordem é calculada pela coluna, não pelo balde do status', async () => {
    const { result } = await montar(rowsTime());
    await act(async () => {
      await result.current.move(itemPorId(result.current.items, 'p2'), 'doing', {
        index: 1, coluna_id: 'revisao', limitePorPessoa: null,
      });
    });
    const gravadas = fonte.gravarPosicoes.mock.calls[0][0];
    // destino (revisao): r1, p2, r2 — origem (producao): p1
    expect(gravadas.map((g) => [g.id, g.position])).toEqual([
      ['r1', 0], ['p2', 1], ['r2', 2], ['p1', 0],
    ]);
  });
});

describe('HK-6 — Atrasadas/Hoje/KPIs andam com o relógio', () => {
  it('a tarefa que vence às 15:00 passa de "Hoje" para "Atrasadas" sem refetch', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date(2026, 9, 3, 14, 59, 0, 0));
    linhas = [linha({ id: 'v', due_date: new Date(2026, 9, 3, 15, 0).toISOString() })];
    const qc = makeQc();
    const { result } = renderHook(() => useMyWorkItems(), { wrapper: wrapperDe(qc) });
    // waitFor faz polling com setInterval (falsificado aqui): espera com setTimeout real.
    for (let i = 0; i < 50 && result.current.items.length === 0; i += 1) {
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    }
    expect(result.current.byDue.today.map((i) => i.id)).toEqual(['v']);
    expect(result.current.kpis.overdue).toBe(0);

    await act(async () => { vi.advanceTimersByTime(2 * 60_000); });

    expect(result.current.byDue.overdue.map((i) => i.id)).toEqual(['v']);
    expect(result.current.kpis.overdue).toBe(1);
  });
});

describe('HK-7 — badge conta cada tarefa uma vez', () => {
  it('atrasada e com alarme disparado conta 1, não 2', async () => {
    const agora = Date.now();
    badge = [{
      id: 'x',
      due_date: new Date(agora - 86_400_000).toISOString(),
      remind_at: new Date(agora - 86_400_000).toISOString(),
      notified_at: new Date(agora - 86_000_000).toISOString(),
      status: 'todo',
    }];
    const qc = makeQc();
    const { result } = renderHook(() => useMyWorkItemsBadgeInfo(), { wrapper: wrapperDe(qc) });
    await waitFor(() => expect(result.current.hasOverdue).toBe(true));
    expect(result.current.count).toBe(1);
  });
});

describe('HK-10 — rollback não apaga o otimismo de outra mutation', () => {
  it('o move de A falha enquanto o update de B está em voo: o título novo de B fica', async () => {
    const { result, qc } = await montar([
      linha({ id: 'a', status: 'todo' }),
      linha({ id: 'b', status: 'todo', title: 'Antigo' }),
    ]);

    let falharMove: (e: Error) => void = () => {};
    fonte.atualizar.mockImplementationOnce(() => new Promise<void>((_r, rej) => { falharMove = rej; }));
    fonte.atualizar.mockImplementationOnce(() => new Promise<void>(() => {})); // update de B nunca resolve

    let movendo: Promise<void> = Promise.resolve();
    await act(async () => {
      movendo = result.current.move(itemPorId(result.current.items, 'a'), 'doing').catch(() => {});
      await new Promise((r) => setTimeout(r, 0));
    });
    await act(async () => {
      void result.current.update('b', { title: 'Novo' }).catch(() => {});
      await new Promise((r) => setTimeout(r, 0));
    });
    await waitFor(() => expect(itemPorId(qc.getQueryData<WorkItem[]>(workItemsKey('u1'))!, 'b').title).toBe('Novo'));

    await act(async () => { falharMove(new Error('rls')); await movendo; });

    const cache = qc.getQueryData<WorkItem[]>(workItemsKey('u1'))!;
    expect(itemPorId(cache, 'a').status).toBe('todo');   // A voltou
    expect(itemPorId(cache, 'b').title).toBe('Novo');    // B não foi apagado
  });

  it('o realtime não invalida a lista com mutation otimista em voo', async () => {
    const { result, qc } = await montar([linha({ id: 'a' })]);
    fonte.atualizar.mockImplementationOnce(() => new Promise<void>(() => {}));
    await act(async () => {
      void result.current.update('a', { title: 'X' });
      await new Promise((r) => setTimeout(r, 0));
    });
    const spy = vi.spyOn(qc, 'invalidateQueries');
    act(() => { aoMudar?.(); });
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('HK-3 — ações da notificação não reabrem tarefa encerrada', () => {
  const notificacao = { id: 'n1', is_read: false, metadata: { task_id: 't9' } } satisfies Notification;

  it('"Concluir" de tarefa cancelada não grava e avisa', async () => {
    badge = []; // t9 não está entre as abertas
    const qc = makeQc();
    const { result } = renderHook(() => useWorkItemNotifications(notificacao), { wrapper: wrapperDe(qc) });
    await act(async () => { await result.current.complete(); });
    expect(fonte.atualizar).not.toHaveBeenCalled();
    expect(m.toast.error).toHaveBeenCalledWith('Esta tarefa já foi encerrada');
  });

  it('"Adiar" de tarefa encerrada não rearma o alarme', async () => {
    badge = [];
    const qc = makeQc();
    const { result } = renderHook(() => useWorkItemNotifications(notificacao), { wrapper: wrapperDe(qc) });
    await act(async () => { await result.current.snooze(15); });
    expect(fonte.atualizar).not.toHaveBeenCalled();
    expect(m.toast.error).toHaveBeenCalledWith('Esta tarefa já foi encerrada');
  });

  it('tarefa aberta segue concluindo normalmente', async () => {
    badge = [{ id: 't9', due_date: null, remind_at: null, notified_at: null, status: 'todo' }];
    const qc = makeQc();
    const { result } = renderHook(() => useWorkItemNotifications(notificacao), { wrapper: wrapperDe(qc) });
    await act(async () => { await result.current.complete(); });
    expect(fonte.atualizar).toHaveBeenCalledWith('t9', expect.objectContaining({ status: 'done' }));
    expect(m.toast.success).toHaveBeenCalledWith('Tarefa concluída');
  });
});
