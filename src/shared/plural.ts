/**
 * A text with a count: `one` when the count is one («1 fila»), `many` otherwise («3 filas»). Any
 * translator with its own keys: Battuta's (`T`) or a page's (`Tr`).
 */
export function plural<K extends string>(tr: (key: K, vars?: Record<string, string | number>) => string, one: K, many: K, vars: { n: number } & Record<string, string | number>): string {
  return tr(vars.n === 1 ? one : many, vars);
}
