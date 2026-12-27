/**
 * FP-11 — cada ação mostra o PRÓPRIO desfecho.
 *
 * O `ultimoErro` do hook é `mutSalvar.data ?? mutRemover.data`: depois de um
 * salvar ok, a falha de um desligar sumia (e o `void desligar` descartava o
 * retorno). E o erro de um salvar falho vazava para o formulário da próxima
 * regra aberta.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { registrarAdaptadorTarefas } from '../../../../adapter';
import { RegrasTarefaView } from '../RegrasTarefaView';
import {
  mensagemDoMotivo,
  type FonteDeRegras,
  type LinhaRegra,
} from '../../../../adapters/supabaseRegrasTarefa';

const regra: LinhaRegra = {
  id: 'r1',
  sistema: 'fin',
  nome: 'Pagar fornecedor',
  evento: 'pagamento.solicitado',
  condicao: [],
  tipo: 'pagar_fornecedor',
  titulo_modelo: 'Pagar {fornecedor}',
  descricao_modelo: null,
  time_id: 'fin',
  quadro_id: null,
  coluna_id: null,
  responsavel: { tipo: 'fila' },
  sla_horas_uteis: null,
  prazo_campo: null,
  checklist_modelo: [],
  chave_negocio: null,
  conclusao: 'manual',
  evento_conclusao: null,
  prioridade: 'medium',
  campos_travados: [],
  ativa: true,
  criado_em: '2026-12-20T00:00:00Z',
  atualizado_em: '2026-12-20T00:00:00Z',
};
const outra: LinhaRegra = { ...regra, id: 'r2', nome: 'Conferir nota' };

function montar(opcoes: { salvar: FonteDeRegras['salvar']; remover: FonteDeRegras['remover'] }) {
  const fonte: FonteDeRegras = {
    listar: async () => [regra, outra],
    salvar: vi.fn(opcoes.salvar),
    remover: vi.fn(opcoes.remover),
    podeConfigurar: async () => true,
  };
  registrarAdaptadorTarefas({ fonte: {} as never, useUsuarioId: () => 'u1', regras: fonte });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(
    <QueryClientProvider client={qc}>
      <RegrasTarefaView timeId="fin" />
    </QueryClientProvider>,
  );
  return fonte;
}

const textosDeAlerta = () => screen.queryAllByRole('alert').map((n) => n.textContent ?? '');

beforeEach(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});
afterEach(() => cleanup());

describe('RegrasTarefaView — desfecho de cada ação (FP-11)', () => {
  it('desligar recusado aparece mesmo depois de um salvar bem-sucedido', async () => {
    const fonte = montar({
      salvar: async () => ({ ok: true, id: 'r1' }),
      remover: async () => ({ ok: false, error: 'sem_permissao' }),
    });

    fireEvent.click((await screen.findAllByRole('button', { name: /alterar/i }))[0]);
    fireEvent.click(await screen.findByRole('button', { name: /salvar alterações/i }));
    await waitFor(() => expect(fonte.salvar).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('button', { name: /salvar alterações/i })).toBeNull());

    fireEvent.click(screen.getAllByRole('button', { name: /desligar/i })[1]);
    await waitFor(() => expect(fonte.remover).toHaveBeenCalledWith('r2', false));
    await waitFor(() =>
      expect(textosDeAlerta()).toContain(mensagemDoMotivo('sem_permissao')),
    );
  });

  it('erro de transporte no desligar também aparece', async () => {
    montar({
      salvar: async () => ({ ok: true, id: 'r1' }),
      remover: async () => { throw new Error('rede'); },
    });
    fireEvent.click((await screen.findAllByRole('button', { name: /desligar/i }))[0]);
    await waitFor(() =>
      expect(textosDeAlerta().some((t) => /não foi possível desligar a regra/i.test(t))).toBe(true),
    );
  });

  it('erro de transporte no apagar aparece no diálogo', async () => {
    const fonte = montar({
      salvar: async () => ({ ok: true, id: 'r1' }),
      remover: async () => { throw new Error('rede'); },
    });
    fireEvent.click((await screen.findAllByRole('button', { name: /^apagar$/i }))[0]);
    fireEvent.click(await screen.findByRole('button', { name: /^apagar$/i, hidden: false }));
    await waitFor(() => expect(fonte.remover).toHaveBeenCalledWith('r1', true));
    await waitFor(() =>
      expect(textosDeAlerta().some((t) => /não foi possível apagar a regra/i.test(t))).toBe(true),
    );
  });

  it('o erro de um salvar falho não vaza para o formulário da próxima regra', async () => {
    const fonte = montar({
      salvar: async () => ({ ok: false, error: 'regra_nao_encontrada' }),
      remover: async () => ({ ok: true, desligada: true }),
    });
    const esperado = mensagemDoMotivo('regra_nao_encontrada');

    fireEvent.click((await screen.findAllByRole('button', { name: /alterar/i }))[0]);
    fireEvent.click(await screen.findByRole('button', { name: /salvar alterações/i }));
    await waitFor(() => expect(fonte.salvar).toHaveBeenCalledTimes(1));
    // O erro aparece no formulário que falhou…
    await waitFor(() => expect(textosDeAlerta()).toContain(esperado));

    fireEvent.click(screen.getByRole('button', { name: /cancelar/i }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /salvar alterações/i })).toBeNull());

    // …e não no formulário de outra regra aberto depois.
    fireEvent.click(screen.getAllByRole('button', { name: /alterar/i })[1]);
    await screen.findByRole('button', { name: /salvar alterações/i });
    expect(textosDeAlerta()).not.toContain(esperado);
  });
});
