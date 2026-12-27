import { describe, it, expect } from 'vitest';
import { criarFonteConversationTasks, type ClienteSupabase } from '../supabaseConversationTasks';

/**
 * DI-6 — num projeto com `max_rows` do PostgREST menor que 1000, a 1ª página
 * volta curta sem ser a última. O adaptador precisa pedir `count: 'exact'` para
 * o `fetchAllRows` decidir o fim pelo total, e não pelo tamanho do lote.
 */
const TETO_DO_SERVIDOR = 500;
const TOTAL = 1200;

function criarCliente() {
  const linhas = Array.from({ length: TOTAL }, (_, i) => ({ id: `t${String(i).padStart(5, '0')}` }));
  const opcoesDoSelect: unknown[] = [];
  const ranges: Array<[number, number]> = [];

  function consulta() {
    let pediuContagem = false;
    let de = 0;
    let ate = 0;
    const q: Record<string, unknown> = {
      select: (_colunas: string, opcoes?: { count?: string }) => {
        opcoesDoSelect.push(opcoes);
        pediuContagem = opcoes?.count === 'exact';
        return q;
      },
      eq: () => q,
      or: () => q,
      not: () => q,
      order: () => q,
      range: (f: number, t: number) => { de = f; ate = t; ranges.push([f, t]); return q; },
      then: (resolve: (v: unknown) => unknown) => {
        const fim = Math.min(ate + 1, de + TETO_DO_SERVIDOR);
        return Promise.resolve(resolve({
          data: linhas.slice(de, fim),
          error: null,
          count: pediuContagem ? TOTAL : null,
        }));
      },
    };
    return q;
  }

  const cliente: ClienteSupabase = {
    from: () => consulta(),
    channel: () => ({}),
    removeChannel: () => undefined,
  };
  return { cliente, opcoesDoSelect, ranges };
}

describe('supabaseConversationTasks — DI-6: teto de linhas menor que a página', () => {
  it('listar lê todas as linhas quando o servidor corta em 500', async () => {
    const { cliente, opcoesDoSelect, ranges } = criarCliente();
    const fonte = criarFonteConversationTasks(cliente);

    const linhas = await fonte.listar({
      usuarioId: 'u1',
      includeCancelled: false,
      concluidasDesde: '2026-01-01T00:00:00.000Z',
    });

    expect(linhas).toHaveLength(TOTAL);
    expect(ranges.map(([de]) => de)).toEqual([0, 500, 1000]);
    // contagem só na 1ª página
    expect(opcoesDoSelect[0]).toEqual({ count: 'exact' });
    expect(opcoesDoSelect.slice(1)).toEqual([undefined, undefined]);
  });

  it('listarParaBadge lê todas as linhas quando o servidor corta em 500', async () => {
    const { cliente, opcoesDoSelect } = criarCliente();
    const fonte = criarFonteConversationTasks(cliente);

    const linhas = await fonte.listarParaBadge('u1');

    expect(linhas).toHaveLength(TOTAL);
    expect(opcoesDoSelect[0]).toEqual({ count: 'exact' });
  });
});
