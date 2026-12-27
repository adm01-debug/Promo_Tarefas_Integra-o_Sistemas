import { describe, it, expect } from 'vitest';
import { formatWorkItemDate, formatWorkItemField, formatWorkItemTime } from '../workItemFormat';

// O vitest.config fixa TZ=America/Sao_Paulo (UTC-3, sem horário de verão).
describe('HK-1: hora no mesmo fuso do dia, também com o "+00:00" do PostgREST', () => {
  const now = new Date(2026, 11, 25, 10, 0);

  it('18:00+00:00 é 15:00 em São Paulo', () => {
    expect(formatWorkItemTime('2026-12-25T18:00:00+00:00')).toBe('15:00');
    expect(formatWorkItemDate('2026-12-25T18:00:00+00:00', { now })).toBe('Hoje, 15:00');
  });

  it('prazo de dia inteiro (23:59 local) gravado em UTC não vira "02:59"', () => {
    expect(formatWorkItemDate('2026-12-26T02:59:00+00:00', { now })).toBe('Hoje, 23:59');
    expect(formatWorkItemField('2026-12-26T02:59:00+00:00', now).time).toBe('23:59');
  });

  it('mesmo instante com "Z" e com "+00:00" dá a mesma hora (cache otimista x refetch)', () => {
    expect(formatWorkItemTime('2026-12-25T18:00:00+00:00')).toBe(formatWorkItemTime('2026-12-25T18:00:00.000Z'));
  });

  it('offset do próprio fuso continua igual', () => {
    expect(formatWorkItemTime('2026-12-25T14:00:00-03:00')).toBe('14:00');
  });
});
