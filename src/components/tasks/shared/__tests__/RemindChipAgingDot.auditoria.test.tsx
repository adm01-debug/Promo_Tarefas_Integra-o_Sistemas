import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { RemindChip } from '../RemindChip';
import { AgingDot } from '../AgingDot';

afterEach(() => cleanup());

function iso(diasAPartirDeHoje: number, h: number, m = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + diasAPartirDeHoje);
  d.setHours(h, m, 0, 0);
  return d.toISOString();
}

describe('UI-12: RemindChip mostra o dia quando o lembrete não é hoje', () => {
  it('hoje: só a hora no texto; nome acessível com o dia', () => {
    render(<RemindChip remindAt={iso(0, 23, 58)} />);
    const chip = screen.getByTestId('remind-chip');
    expect(chip.textContent).toBe('23:58');
    expect(chip.getAttribute('aria-label')).toBe('Lembrete: Hoje, 23:58. Adiar ou remover');
  });

  it('amanhã: o dia aparece no texto e no nome acessível', () => {
    render(<RemindChip remindAt={iso(1, 9)} />);
    const chip = screen.getByRole('button', { name: 'Lembrete: Amanhã, 09:00. Adiar ou remover' });
    expect(chip.textContent).toBe('Amanhã, 09:00');
  });

  it('outro dia: "dd mês., HH:mm", diferente de um lembrete de hoje', () => {
    render(<RemindChip remindAt="2026-10-05T12:00:00.000Z" />);
    expect(screen.getByTestId('remind-chip').textContent).toBe('05 out., 09:00');
  });
});

describe('UI-8: AgingDot usa o par de TEXTO (contraste 4,5:1), não a cor de preenchimento', () => {
  it('5 dias → --warning-text', () => {
    const { container } = render(<AgingDot days={5} />);
    const rotulo = container.firstElementChild as HTMLElement;
    expect(rotulo.className).toContain('text-[hsl(var(--warning-text))]');
    expect(rotulo.className).not.toMatch(/(^|\s)text-warning(\s|$)/);
  });

  it('7 dias → --destructive-text', () => {
    const { container } = render(<AgingDot days={7} />);
    const rotulo = container.firstElementChild as HTMLElement;
    expect(rotulo.className).toContain('text-[hsl(var(--destructive-text))]');
    expect(rotulo.className).not.toMatch(/(^|\s)text-destructive(\s|$)/);
  });
});
