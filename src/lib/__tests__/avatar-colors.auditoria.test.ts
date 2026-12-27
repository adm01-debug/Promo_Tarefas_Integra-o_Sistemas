/**
 * Auditoria DI-10: as iniciais de toda paleta HSL do avatar passam no contraste
 * AA (4,5:1) contra o próprio fundo. A paleta `bg-primary/15` depende do tema e
 * fica de fora.
 */
import { describe, it, expect } from 'vitest';
import { getAvatarColor } from '../avatar-colors';

function hslParaRgb(h: number, s: number, l: number): [number, number, number] {
  const sN = s / 100;
  const lN = l / 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = sN * Math.min(lN, 1 - lN);
  const f = (n: number) => lN - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)];
}

function luminancia([r, g, b]: [number, number, number]): number {
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contraste(a: string, b: string): number {
  const ler = (cls: string): [number, number, number] => {
    const m = cls.match(/hsl\((\d+)_(\d+)%_(\d+)%\)/);
    if (!m) throw new Error(`classe sem HSL: ${cls}`);
    return hslParaRgb(Number(m[1]), Number(m[2]), Number(m[3]));
  };
  const la = luminancia(ler(a));
  const lb = luminancia(ler(b));
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

describe('DI-10 — contraste das iniciais do avatar', () => {
  it('toda paleta HSL fica em 4,5:1 ou mais', () => {
    const vistas = new Map<string, { bg: string; text: string }>();
    for (let i = 0; i < 2000 && vistas.size < 8; i++) {
      const cor = getAvatarColor(`Contato ${i}`);
      vistas.set(cor.bg, cor);
    }
    const hsl = [...vistas.values()].filter((c) => c.bg.includes('hsl('));
    expect(hsl.length).toBe(7);
    for (const { bg, text } of hsl) {
      expect(contraste(bg, text), `${text} sobre ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
