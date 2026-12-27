/**
 * Auditoria DI-6 — `fetchAllRows` com teto do servidor menor que `pageSize`.
 */
import { describe, it, expect, vi } from 'vitest';
import { fetchAllRows, type PageResult } from '../fetchAllRows';

const TOTAL = 1200;
const TETO = 500; // max_rows do projeto
const universo = Array.from({ length: TOTAL }, (_, i) => i);

function servidor(comContagem: boolean) {
  return vi.fn(async (from: number, to: number): Promise<PageResult<number>> => ({
    data: universo.slice(from, Math.min(to + 1, from + TETO)),
    error: null,
    ...(comContagem ? { count: TOTAL } : {}),
  }));
}

describe('DI-6 — fetchAllRows', () => {
  it('com count, não trata a página curta pelo teto como fim', async () => {
    const page = servidor(true);
    const { rows, incomplete } = await fetchAllRows(page);
    expect(incomplete).toBe(false);
    expect(rows).toEqual(universo);
    // continua de onde parou, não de page * pageSize
    expect(page.mock.calls.map(([f]) => f)).toEqual([0, 500, 1000]);
  });

  it('sem count, segue como antes (página menor que pageSize encerra)', async () => {
    const page = vi.fn(async (from: number, to: number): Promise<PageResult<number>> => ({
      data: universo.slice(0, 30).slice(from, to + 1),
      error: null,
    }));
    const { rows, incomplete } = await fetchAllRows(page);
    expect(incomplete).toBe(false);
    expect(rows).toHaveLength(30);
    expect(page).toHaveBeenCalledTimes(1);
  });

  it('com count, lote vazio encerra (dado encolheu entre páginas)', async () => {
    const page = vi.fn(async (from: number): Promise<PageResult<number>> => ({
      data: from === 0 ? universo.slice(0, TETO) : [],
      error: null,
      count: TOTAL,
    }));
    const { rows } = await fetchAllRows(page);
    expect(rows).toHaveLength(TETO);
    expect(page).toHaveBeenCalledTimes(2);
  });
});
