/**
 * Auditoria do painel "Detalhes da tarefa":
 *  - FP-3 lembrete com segundos não acusa alteração nem reenvia o horário vencido;
 *  - FP-4 trocar de cartão no painel não modal guarda o rascunho da tarefa;
 *  - FP-5 "Adiar"/"Remover" gravam na hora e o formulário não fica "não salvo";
 *  - FP-6 a pergunta "Descartar alterações?" recebe o foco, bloqueia o resto e
 *         responde ao Esc;
 *  - FP-7 os botões de prazo e de lembrete são nomeados pelo rótulo.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';

vi.mock('../../../hospedeiro/useSendProduct', () => ({ openContactChat: vi.fn() }));

import { WorkItemSheet } from '../shared/WorkItemSheet';
import type { WorkItem } from '../../../hooks/tasks/workItem.types';

const matchMediaOriginal = window.matchMedia;

function telaDe(narrow: boolean) {
  const mq = ((query: string) => ({
    matches: narrow && query.includes('max-width: 767px'),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  Object.defineProperty(window, 'matchMedia', { writable: true, configurable: true, value: mq });
}

beforeEach(() => {
  if (!Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.setPointerCapture = () => {};
    Element.prototype.releasePointerCapture = () => {};
  }
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
  localStorage.clear();
  telaDe(false);
});

afterEach(() => {
  window.matchMedia = matchMediaOriginal;
  cleanup();
});

const base: WorkItem = {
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
  status_changed_at: '2026-10-01T10:00:00.000Z',
  completed_at: null,
  contact_id: null,
  created_by: 'u1',
  assigned_to: 'u1',
  created_at: '2026-10-01T10:00:00.000Z',
  updated_at: '2026-10-01T10:00:00.000Z',
  contact: null,
};

function props(over: Record<string, unknown> = {}) {
  return {
    item: base,
    open: true,
    onOpenChange: vi.fn(),
    onSave: vi.fn(),
    onMove: vi.fn(),
    onSnooze: vi.fn(),
    onSetReminder: vi.fn(),
    onCancel: vi.fn(),
    contactOptions: [],
    doingCount: 0,
    ...over,
  };
}

const salvar = () => screen.getByTestId('sheet-salvar') as HTMLButtonElement;

/** Um instante com segundos e milissegundos, como o preset "Em 1h" e o Adiar gravam. */
function comSegundos(deslocamentoMs: number): string {
  const d = new Date(Date.now() + deslocamentoMs);
  d.setSeconds(47, 123);
  return d.toISOString();
}

describe('FP-3 — lembrete com segundos', () => {
  it('abrir a tarefa não acusa alteração', () => {
    render(<WorkItemSheet {...props({ item: { ...base, remind_at: comSegundos(3_600_000) } })} />);
    expect(salvar().disabled).toBe(true);
  });

  it('com o lembrete já vencido, mudar só o título não reenvia o lembrete', async () => {
    const p = props({ item: { ...base, remind_at: comSegundos(-3_600_000), notified_at: comSegundos(-3_600_000) } });
    render(<WorkItemSheet {...p} />);
    fireEvent.change(screen.getByTestId('sheet-titulo'), { target: { value: 'Novo título' } });
    fireEvent.click(salvar());
    await waitFor(() => expect(p.onSave).toHaveBeenCalledTimes(1));
    expect(p.onSave.mock.calls[0][1]).toEqual({ title: 'Novo título' });
  });
});

describe('FP-5 — Adiar e Remover gravam na hora', () => {
  it('Remover não deixa o formulário como "Alterações não salvas" nem regrava ao salvar', async () => {
    const p = props({ item: { ...base, remind_at: comSegundos(86_400_000) } });
    render(<WorkItemSheet {...p} />);
    fireEvent.click(screen.getByTestId('sheet-remover-alarme'));
    expect(p.onSetReminder).toHaveBeenCalledTimes(1);
    expect(salvar().disabled).toBe(true);

    fireEvent.change(screen.getByTestId('sheet-titulo'), { target: { value: 'Outro' } });
    fireEvent.click(salvar());
    await waitFor(() => expect(p.onSave).toHaveBeenCalledTimes(1));
    expect(p.onSave.mock.calls[0][1]).toEqual({ title: 'Outro' });
  });

  it('Adiar não deixa o formulário como "Alterações não salvas"', async () => {
    const p = props({ item: { ...base, remind_at: comSegundos(86_400_000) } });
    render(<WorkItemSheet {...p} />);
    fireEvent.pointerDown(screen.getByTestId('sheet-adiar'), { button: 0 });
    await screen.findByRole('menu');
    fireEvent.click(screen.getByTestId('sheet-adiar-60'));
    expect(p.onSnooze).toHaveBeenCalledWith(p.item, 60);
    expect(salvar().disabled).toBe(true);

    fireEvent.keyDown(screen.getByTestId('work-item-sheet'), { key: 'Escape' });
    expect(screen.queryByTestId('sheet-descartar')).toBeNull();
  });
});

describe('FP-4 — trocar de cartão guarda o rascunho', () => {
  function Cenario({ onSave }: { onSave: (...a: unknown[]) => void }) {
    const [id, setId] = React.useState('t1');
    const item = id === 't1' ? base : { ...base, id: 't2', title: 'Segunda tarefa' };
    return (
      <>
        <button type="button" onClick={() => setId('t2')}>cartão B</button>
        <button type="button" onClick={() => setId('t1')}>cartão A</button>
        <WorkItemSheet {...props({ item, onSave })} />
      </>
    );
  }

  it('o texto digitado na tarefa A volta quando ela é reaberta', () => {
    render(<Cenario onSave={vi.fn()} />);
    fireEvent.click(screen.getByTestId('sheet-toggle-descricao'));
    fireEvent.change(screen.getByTestId('sheet-descricao'), { target: { value: 'Descrição longa' } });
    fireEvent.change(screen.getByTestId('sheet-titulo'), { target: { value: 'Título editado' } });

    fireEvent.click(screen.getByText('cartão B'));
    expect((screen.getByTestId('sheet-titulo') as HTMLInputElement).value).toBe('Segunda tarefa');
    // A tarefa B não herda nada do rascunho de A.
    expect(salvar().disabled).toBe(true);

    fireEvent.click(screen.getByText('cartão A'));
    expect((screen.getByTestId('sheet-titulo') as HTMLInputElement).value).toBe('Título editado');
    expect((screen.getByTestId('sheet-descricao') as HTMLTextAreaElement).value).toBe('Descrição longa');
    expect(salvar().disabled).toBe(false);
  });

  it('salvar ou descartar apaga o rascunho guardado', async () => {
    const onSave = vi.fn();
    render(<Cenario onSave={onSave} />);
    fireEvent.change(screen.getByTestId('sheet-titulo'), { target: { value: 'Título editado' } });
    fireEvent.click(salvar());
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByText('cartão B'));
    fireEvent.click(screen.getByText('cartão A'));
    expect((screen.getByTestId('sheet-titulo') as HTMLInputElement).value).toBe('Ligar para o cliente');

    fireEvent.change(screen.getByTestId('sheet-titulo'), { target: { value: 'De novo' } });
    fireEvent.keyDown(screen.getByTestId('work-item-sheet'), { key: 'Escape' });
    fireEvent.click(screen.getByTestId('sheet-descartar-confirmar'));
    fireEvent.click(screen.getByText('cartão B'));
    fireEvent.click(screen.getByText('cartão A'));
    expect((screen.getByTestId('sheet-titulo') as HTMLInputElement).value).toBe('Ligar para o cliente');
  });
});

describe('FP-6 — pergunta de descarte acessível', () => {
  it('recebe o foco, deixa o formulário inerte e o Esc volta para a edição', async () => {
    render(<WorkItemSheet {...props()} />);
    const titulo = screen.getByTestId('sheet-titulo');
    titulo.focus();
    fireEvent.change(titulo, { target: { value: 'Outro título' } });

    fireEvent.keyDown(titulo, { key: 'Escape' });
    const continuar = screen.getByTestId('sheet-descartar-continuar');
    expect(document.activeElement).toBe(continuar);
    expect(screen.getByRole('alertdialog', { name: 'Descartar alterações?' })).toHaveAccessibleDescription(
      'As alterações não salvas serão perdidas.',
    );
    expect(titulo.closest('[inert]')).not.toBeNull();

    fireEvent.keyDown(continuar, { key: 'Escape' });
    expect(screen.queryByTestId('sheet-descartar')).toBeNull();
    expect(titulo.closest('[inert]')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(titulo));
    expect((titulo as HTMLInputElement).value).toBe('Outro título');
  });
});

describe('FP-7 — prazo e lembrete com nome acessível próprio', () => {
  it('cada botão é anunciado com o rótulo do cartão e o valor', () => {
    const dia = new Date(Date.now() + 86_400_000);
    dia.setHours(18, 0, 0, 0);
    render(<WorkItemSheet {...props({ item: { ...base, due_date: dia.toISOString(), remind_at: dia.toISOString() } })} />);

    const prazo = screen.getByTestId('sheet-prazo');
    const alarme = screen.getByTestId('sheet-alarme');
    const nomePrazo = prazo.getAttribute('aria-labelledby')!.split(' ').map((id) => document.getElementById(id)?.textContent?.trim()).join(' ');
    const nomeAlarme = alarme.getAttribute('aria-labelledby')!.split(' ').map((id) => document.getElementById(id)?.textContent?.trim()).join(' ');
    expect(nomePrazo.startsWith('Até quando concluir ')).toBe(true);
    expect(nomeAlarme.startsWith('Quando avisar você ')).toBe(true);
    expect(nomePrazo).not.toBe(nomeAlarme);
    expect(prazo).toHaveAccessibleName(nomePrazo);
    expect(alarme).toHaveAccessibleName(nomeAlarme);
  });
});
