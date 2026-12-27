/**
 * DI-4 — a lista de modelos de aviso do robô filtra pelo sistema quando pedido.
 *
 * A aprovação é do dono de UM sistema; num banco com mais de um, oferecer o
 * modelo aprovado por outro sistema fura essa aprovação.
 */
import { describe, it, expect, vi } from 'vitest';
import { criarFonteDeRobos } from '../supabaseRobosTarefa';
import type { ClienteSupabase } from '../supabaseConversationTasks';

function clienteFake() {
  const chamadas: Array<[string, unknown[]]> = [];
  const builder: Record<string, unknown> = {};
  for (const metodo of ['select', 'eq', 'not', 'order', 'limit']) {
    builder[metodo] = (...args: unknown[]) => {
      chamadas.push([metodo, args]);
      return builder;
    };
  }
  builder.then = (resolve: (v: unknown) => unknown) => resolve({ data: [], error: null });
  const cliente = { from: vi.fn(() => builder), channel: vi.fn(), removeChannel: vi.fn() } as unknown as ClienteSupabase;
  return { cliente, chamadas };
}

describe('modelosAviso por sistema (DI-4)', () => {
  it('com sistema, só traz os modelos daquele sistema', async () => {
    const { cliente, chamadas } = clienteFake();
    await criarFonteDeRobos(cliente).modelosAviso('fin');
    expect(chamadas).toContainEqual(['eq', ['sistema', 'fin']]);
    expect(chamadas).toContainEqual(['eq', ['ativo', true]]);
    expect(chamadas).toContainEqual(['not', ['aprovado_em', 'is', null]]);
  });

  it('sem sistema, não inventa filtro', async () => {
    const { cliente, chamadas } = clienteFake();
    await criarFonteDeRobos(cliente).modelosAviso();
    expect(chamadas.some(([m, a]) => m === 'eq' && a[0] === 'sistema')).toBe(false);
  });
});
