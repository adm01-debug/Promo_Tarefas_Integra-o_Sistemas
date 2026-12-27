/**
 * FP-12 — os avisos de aprovação usam o token de texto de alerta.
 *
 * `text-amber-600` sobre branco dá ~3,2:1, abaixo do 4,5:1 da WCAG 1.4.3 para
 * texto de 14px. O resto do módulo usa `--warning-text`, que foi calibrado
 * para contraste AA nos dois temas.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { registrarAdaptadorTarefas } from '../../../../adapter';
import { ModelosAvisoDialog } from '../ModelosAvisoDialog';
import type { FonteDeAvisos, LinhaModeloAviso } from '../../../../adapters/supabaseModelosAviso';

const aprovado: LinhaModeloAviso = {
  id: 'm1',
  sistema: 'fin',
  nome: 'Chegou na conferência',
  canal: 'whatsapp',
  texto: 'A tarefa {titulo} chegou.',
  ativo: true,
  aprovado_por_id: 'dono',
  aprovado_em: '2026-12-01T00:00:00Z',
  criado_em: '2026-11-01T00:00:00Z',
};

function montar(salvar: FonteDeAvisos['salvar']) {
  const fonte: FonteDeAvisos = {
    listar: async () => [aprovado],
    salvar: vi.fn(salvar),
    aprovar: vi.fn(async () => ({ ok: true, aprovado: true })),
    ligar: vi.fn(async () => ({ ok: true, ativo: false })),
    podeConfigurar: async () => true,
    podeAprovar: async () => false,
  };
  registrarAdaptadorTarefas({ fonte: {} as never, useUsuarioId: () => 'u1', avisos: fonte });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(
    <QueryClientProvider client={qc}>
      <ModelosAvisoDialog sistema="fin" aberto onFechar={() => {}} />
    </QueryClientProvider>,
  );
  return fonte;
}

beforeEach(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});
afterEach(() => cleanup());

describe('ModelosAvisoDialog — contraste dos avisos (FP-12)', () => {
  it('"vai derrubar a aprovação" usa --warning-text, não amber-600', async () => {
    montar(async () => ({ ok: true, id: 'm1' }));
    fireEvent.click(await screen.findByRole('button', { name: /alterar/i }));
    await screen.findByTestId('modelo-aviso-form');
    fireEvent.change(screen.getByLabelText(/^texto$/i), { target: { value: 'Texto novo' } });

    const status = screen.getByRole('status');
    expect(status.className).toContain('text-[hsl(var(--warning-text))]');
    expect(status.className).not.toMatch(/text-amber-/);
  });

  it('"a aprovação caiu" usa --warning-text, não amber-600', async () => {
    const fonte = montar(async () => ({ ok: true, id: 'm1', aprovacao_caiu: true, aprovado: false }));
    fireEvent.click(await screen.findByRole('button', { name: /alterar/i }));
    await screen.findByTestId('modelo-aviso-form');
    fireEvent.change(screen.getByLabelText(/^texto$/i), { target: { value: 'Texto novo' } });
    fireEvent.click(screen.getByRole('button', { name: /salvar alterações/i }));
    await waitFor(() => expect(fonte.salvar).toHaveBeenCalledTimes(1));

    const aviso = (await screen.findByText(/a aprovação caiu/i)).closest('p')!;
    expect(aviso.className).toContain('text-[hsl(var(--warning-text))]');
    expect(aviso.className).not.toMatch(/text-amber-/);
  });
});
