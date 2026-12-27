/**
 * HK-9 — `ultimoErro` fala da AÇÃO MAIS RECENTE.
 *
 * Antes, `mutSalvar.data ?? mutLigar.data` dava precedência a um salvar antigo:
 * depois de salvar com sucesso, um ligar recusado (`{ok:false}`) não aparecia,
 * e o erro de um salvar falho ficava preso mesmo depois de ligar com sucesso.
 *
 * DI-4 — `useModelosAviso(sistema)` repassa o sistema à fonte.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, act, waitFor, cleanup } from '@testing-library/react';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { registrarAdaptadorTarefas } from '../../../adapter';
import { useModelosAviso, useRobosTarefa } from '../useRobosTarefa';
import {
  mensagemDoMotivoRobo,
  type FonteDeRobos,
  type ResultadoRobo,
} from '../../../adapters/supabaseRobosTarefa';

function montar(opcoes: {
  salvar: () => Promise<ResultadoRobo>;
  ligar: () => Promise<ResultadoRobo>;
}) {
  const fonte: FonteDeRobos = {
    listar: async () => [],
    salvar: vi.fn(opcoes.salvar),
    ligar: vi.fn(opcoes.ligar),
    execucoes: async () => [],
    passos: async () => [],
    modelosAviso: vi.fn(async () => []),
    podeConfigurar: async () => true,
  };
  registrarAdaptadorTarefas({ fonte: {} as never, useUsuarioId: () => 'u1', robos: fonte });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { fonte, wrapper };
}

afterEach(() => cleanup());

describe('useRobosTarefa — ultimoErro da ação mais recente (HK-9)', () => {
  it('salvar ok e depois ligar recusado: mostra a recusa do ligar', async () => {
    const { wrapper } = montar({
      salvar: async () => ({ ok: true, id: 'b1' }),
      ligar: async () => ({ ok: false, error: 'modelo_nao_aprovado' }),
    });
    const { result } = renderHook(() => useRobosTarefa('q1'), { wrapper });

    await act(async () => { await result.current.salvar({} as never); });
    expect(result.current.ultimoErro).toBeNull();

    await act(async () => { await result.current.ligar('b2', true); });
    await waitFor(() =>
      expect(result.current.ultimoErro).toBe(mensagemDoMotivoRobo('modelo_nao_aprovado')),
    );
  });

  it('salvar recusado e depois ligar ok: o erro antigo some', async () => {
    const { wrapper } = montar({
      salvar: async () => ({ ok: false, error: 'sem_permissao' }),
      ligar: async () => ({ ok: true, id: 'b2' }),
    });
    const { result } = renderHook(() => useRobosTarefa('q1'), { wrapper });

    await act(async () => { await result.current.salvar({} as never); });
    await waitFor(() => expect(result.current.ultimoErro).toBe(mensagemDoMotivoRobo('sem_permissao')));

    await act(async () => { await result.current.ligar('b2', false); });
    await waitFor(() => expect(result.current.ultimoErro).toBeNull());
  });

  it('erro de transporte no ligar vira a mensagem genérica', async () => {
    const { wrapper } = montar({
      salvar: async () => ({ ok: true, id: 'b1' }),
      ligar: async () => { throw new Error('rede'); },
    });
    const { result } = renderHook(() => useRobosTarefa('q1'), { wrapper });

    await act(async () => { await result.current.salvar({} as never); });
    await act(async () => { await result.current.ligar('b2', true).catch(() => undefined); });
    await waitFor(() => expect(result.current.ultimoErro).toBe(mensagemDoMotivoRobo(undefined)));
  });
});

describe('useModelosAviso — filtro por sistema (DI-4)', () => {
  it('repassa o sistema à fonte', async () => {
    const { fonte, wrapper } = montar({
      salvar: async () => ({ ok: true }),
      ligar: async () => ({ ok: true }),
    });
    renderHook(() => useModelosAviso('fin'), { wrapper });
    await waitFor(() => expect(fonte.modelosAviso).toHaveBeenCalledWith('fin'));
  });
});
