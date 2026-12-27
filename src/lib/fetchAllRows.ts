/**
 * Percorre **todas** as páginas de uma consulta PostgREST.
 *
 * Por que existe: um `select()` sem `range` devolve só a primeira página (o teto de linhas
 * aplicado pelo PostgREST no projeto — achado A6/A11). Telas que chamam o array devolvido de
 * "total do período" então subcontam em silêncio. Aqui a leitura é paginada de forma estável
 * (a consulta precisa ordenar por uma chave única, ex.: `id`) e a incompletude é **explícita**:
 * quem consome sabe se o número é o total ou apenas o que deu para ler.
 */

export interface PageResult<T> {
  data: T[] | null;
  error: { message: string } | null;
  /**
   * Total da consulta (`select(..., { count: 'exact' })`). Quando vem, o fim é
   * decidido por ele e não pelo tamanho do lote: num projeto com `max_rows`
   * menor que `pageSize` a 1ª página volta curta sem ser a última.
   */
  count?: number | null;
}

export interface AllRowsResult<T> {
  rows: T[];
  /** `true` quando a leitura não cobriu tudo: erro no meio do caminho ou teto de páginas atingido. */
  incomplete: boolean;
  /** Presente só quando `incomplete` veio de uma falha de leitura. */
  error?: { message: string };
}

export interface FetchAllRowsOptions {
  /** Tamanho da página pedido ao PostgREST (default 1000). */
  pageSize?: number;
  /** Trava de segurança: acima disso a leitura para e é marcada incompleta (default 100). */
  maxPages?: number;
}

/**
 * Chama `fetchPage(from, to)` até a última página voltar menor que `pageSize` — ou,
 * quando a página traz `count`, até ler `count` linhas (ou vir um lote vazio).
 * Nunca lança: erro de leitura vira `{ incomplete: true, error }` com as linhas já lidas.
 */
export async function fetchAllRows<T>(
  fetchPage: (from: number, to: number) => PromiseLike<PageResult<T>>,
  { pageSize = 1000, maxPages = 100 }: FetchAllRowsOptions = {},
): Promise<AllRowsResult<T>> {
  const rows: T[] = [];
  let total: number | null = null;
  for (let page = 0; page < maxPages; page += 1) {
    // Continua de onde parou (não de `page * pageSize`): com teto do servidor
    // menor que `pageSize`, a página seguinte começa no que já foi lido.
    const from = rows.length;
    const { data, error, count } = await fetchPage(from, from + pageSize - 1);
    if (error) return { rows, incomplete: true, error };
    const lote = data ?? [];
    rows.push(...lote);
    if (typeof count === 'number') total = count;
    if (total !== null) {
      if (lote.length === 0 || rows.length >= total) return { rows, incomplete: false };
      continue;
    }
    if (lote.length < pageSize) return { rows, incomplete: false };
  }
  return { rows, incomplete: true };
}
