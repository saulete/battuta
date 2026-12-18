import { isObj } from '../../check.ts';

/**
 * The columns a panel's recipe names: each source's date and units, each filter's column, and every
 * block's columns, measures, weights, conditions and ages (pages inside its tabs too). Found wherever
 * the recipe names a column, so a block written wrong still keeps what it names and draws its warning.
 * A source keeps the columns of these names it has.
 */
const NAMES = new Set(['column', 'date', 'weight', 'age']);

export function panelColumns(recipe: unknown): string[] {
  const out = new Set<string>();
  const walk = (v: unknown, depth: number, key = ''): void => {
    if (depth > 14) return;
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    if (!isObj(v)) return;
    if (key === 'units') { for (const k of Object.keys(v)) out.add(k); return; }
    // How a source is read is not a column it keeps: its own paths name what comes, not what is kept.
    if (key === 'rows') return;
    for (const [k, x] of Object.entries(v)) {
      if (NAMES.has(k) && typeof x === 'string') out.add(x);
      else walk(x, depth + 1, k);
    }
  };
  walk(recipe, 0);
  return [...out];
}
