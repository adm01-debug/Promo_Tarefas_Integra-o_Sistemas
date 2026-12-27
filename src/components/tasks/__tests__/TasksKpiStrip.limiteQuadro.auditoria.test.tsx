/**
 * UI-4 (auditoria) — o card "Fazendo" usava o limite fixo de 3 mesmo no quadro
 * de time com `limite_por_pessoa` próprio (ou sem teto). Agora a faixa recebe o
 * teto por prop: ausente = o pessoal de sempre; número = o do quadro; `null` =
 * só a contagem, sem anel nem "Limite atingido".
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { TasksKpiStrip } from '../shared/TasksKpiStrip';
import type { KpiSnapshot } from '../../../hooks/tasks/workItemAggregates';

vi.mock('framer-motion', async (importOriginal) => {
  const actual = await importOriginal<typeof import('framer-motion')>();
  return { ...actual, useReducedMotion: () => true };
});

afterEach(() => cleanup());

const QUATRO: KpiSnapshot = {
  overdue: 0, dueToday: 0, doingCount: 4, done7d: 0, avgCycleTimeDays: null, avgLeadTimeDays: null,
};

const cardFazendo = () => screen.getByText('Fazendo').closest('[data-testid="kpi-card"]') as HTMLElement;
const subtitulo = () => cardFazendo().querySelector('[data-testid="kpi-subtitle"]')?.textContent ?? '';
const narrado = () =>
  Array.from(cardFazendo().querySelectorAll('[data-testid="kpi-live"]')).map(e => e.textContent).join('');

describe('UI-4 — teto do card "Fazendo"', () => {
  it('sem a prop vale o pessoal de 3 (de sempre): 4/3 e "Limite atingido"', () => {
    render(<TasksKpiStrip kpis={QUATRO} />);
    expect(narrado()).toBe('Fazendo: 4/3');
    expect(subtitulo()).toBe('Limite atingido');
  });

  it('quadro com limite 5: 4/5, "Em andamento" e anel até 5', () => {
    render(<TasksKpiStrip kpis={QUATRO} limiteFazendo={5} />);
    expect(narrado()).toBe('Fazendo: 4/5');
    expect(subtitulo()).toBe('Em andamento');
    expect(cardFazendo().querySelector('[data-testid="kpi-ring"]')).not.toBeNull();
  });

  it('quadro sem teto por pessoa (null): só a contagem, sem anel e sem "Limite atingido"', () => {
    render(<TasksKpiStrip kpis={QUATRO} limiteFazendo={null} onOpenBoard={() => {}} />);
    expect(narrado()).toBe('Fazendo: 4');
    expect(subtitulo()).toBe('Em andamento');
    expect(cardFazendo().querySelector('[data-testid="kpi-ring"]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Fazendo: 4. Abrir o Quadro' })).toBeTruthy();
  });
});
