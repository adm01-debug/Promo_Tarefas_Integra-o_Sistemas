/**
 * DI-4 — a tela pede à fonte só os modelos de aviso do sistema do quadro.
 *
 * Sem o filtro, num banco compartilhado entre sistemas, o select da ação
 * `avisar` ofereceria modelos aprovados pelo dono de outro sistema.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup, waitFor } from '@testing-library/react';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { registrarAdaptadorTarefas } from '../../../../adapter';
import { RobosTarefaView } from '../RobosTarefaView';
import type { FonteDeRobos } from '../../../../adapters/supabaseRobosTarefa';

afterEach(() => cleanup());

describe('RobosTarefaView — modelos de aviso por sistema (DI-4)', () => {
  it('repassa o sistema do quadro a modelosAviso', async () => {
    const modelosAviso = vi.fn<FonteDeRobos['modelosAviso']>(async () => []);
    const fonte: FonteDeRobos = {
      listar: async () => [],
      salvar: vi.fn(async () => ({ ok: true, id: 'b1' })),
      ligar: vi.fn(async () => ({ ok: true, ativo: false })),
      execucoes: async () => [],
      passos: async () => [],
      modelosAviso,
      podeConfigurar: async () => true,
    };
    registrarAdaptadorTarefas({ fonte: {} as never, useUsuarioId: () => 'u1', robos: fonte });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    render(
      <QueryClientProvider client={qc}>
        <RobosTarefaView quadroId="q1" timeId="t1" sistema="supply" colunas={[]} regras={[]} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(modelosAviso).toHaveBeenCalled());
    expect(modelosAviso).toHaveBeenCalledWith('supply');
    expect(modelosAviso).not.toHaveBeenCalledWith(undefined);
  });
});
