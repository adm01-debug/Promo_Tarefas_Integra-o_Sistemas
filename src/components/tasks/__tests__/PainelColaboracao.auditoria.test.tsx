/**
 * FP-8 (auditoria): o painel não grava duas vezes num clique duplo — Lançar,
 * Comentar, Adicionar e o checkbox do checklist ficam travados enquanto a
 * gravação não termina.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { registrarAdaptadorTarefas, type DadosDoPainel, type FonteDeTarefas, type FonteDoPainel } from '../../../adapter';
import { PainelColaboracao } from '../shared/sheet/PainelColaboracao';

const DADOS: DadosDoPainel = {
  checklist: [{ id: 'i1', item: 'Conferir NF', obrigatorio: false, feito: false, posicao: 0 }],
  comentarios: [],
  anexos: [],
  historico: [],
  resultado: null,
  estimativa_minutos: null,
  tempo_gasto_minutos: 0,
  cronometro_iniciado_em: null,
};

let painel: { [K in keyof FonteDoPainel]-?: ReturnType<typeof vi.fn> };
let liberar: () => void;

/** Gravação que só termina quando o teste manda. */
const gravacaoPendente = () => vi.fn(() => new Promise<void>((resolve) => { liberar = resolve; }));

beforeEach(() => {
  painel = {
    carregar: vi.fn(async () => DADOS),
    adicionarItem: gravacaoPendente(),
    marcarItem: gravacaoPendente(),
    comentar: gravacaoPendente(),
    anexar: vi.fn(async () => {}),
    salvarResultado: vi.fn(async () => {}),
    salvarEstimativa: vi.fn(async () => {}),
    cronometro: gravacaoPendente(),
    listarColegas: vi.fn(async () => []),
  };
  registrarAdaptadorTarefas({ fonte: { painel } as unknown as FonteDeTarefas, useUsuarioId: () => 'ana' });
});
afterEach(cleanup);

async function renderPainel() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(<QueryClientProvider client={qc}><PainelColaboracao tarefaId="t1" fechada={false} /></QueryClientProvider>);
  await screen.findByTestId('painel-colaboracao');
}

describe('FP-8 — painel trava durante a gravação', () => {
  it('clique duplo em Lançar soma o tempo uma vez só', async () => {
    await renderPainel();
    fireEvent.change(screen.getByTestId('painel-lancar-minutos'), { target: { value: '30' } });
    const lancar = screen.getByTestId('painel-lancar');
    fireEvent.click(lancar);
    fireEvent.click(lancar);
    await waitFor(() => expect(painel.cronometro).toHaveBeenCalledTimes(1));
    await waitFor(() => expect((lancar as HTMLButtonElement).disabled).toBe(true));
    fireEvent.click(lancar);
    expect(painel.cronometro).toHaveBeenCalledTimes(1);

    liberar();
    await waitFor(() => expect((screen.getByTestId('painel-lancar-minutos') as HTMLInputElement).value).toBe(''));
  });

  it('clique duplo em Comentar grava um comentário', async () => {
    await renderPainel();
    fireEvent.change(screen.getByTestId('painel-comentario'), { target: { value: 'Pode pagar?' } });
    const comentar = screen.getByTestId('painel-comentar');
    fireEvent.click(comentar);
    fireEvent.click(comentar);
    await waitFor(() => expect(painel.comentar).toHaveBeenCalledTimes(1));
    await waitFor(() => expect((comentar as HTMLButtonElement).disabled).toBe(true));
  });

  it('Adicionar duas vezes seguidas cria um item só', async () => {
    await renderPainel();
    fireEvent.change(screen.getByTestId('painel-novo-item'), { target: { value: 'Ligar' } });
    const adicionar = screen.getByRole('button', { name: 'Adicionar' });
    fireEvent.click(adicionar);
    fireEvent.click(adicionar);
    await waitFor(() => expect(painel.adicionarItem).toHaveBeenCalledTimes(1));
  });

  it('checkbox do checklist não envia duas vezes e fica travado até gravar', async () => {
    await renderPainel();
    const caixa = screen.getByRole('checkbox') as HTMLInputElement;
    fireEvent.click(caixa);
    fireEvent.click(caixa);
    await waitFor(() => expect(painel.marcarItem).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(caixa.disabled).toBe(true));
    liberar();
    await waitFor(() => expect(caixa.disabled).toBe(false));
  });
});
