import { join, type Checker, type Obj } from '../../check.ts';
import { COMPARES, type CompareKind } from './period.ts';
import type { Chosen } from './query.ts';

/**
 * What a panel's figures are compared with, and who says it: a figure, its block, or the page
 * (`compare: "year" | "previous" | false`). `true` compares with the page's kind, or the year before;
 * a figure compares by default, a chart or a table only when it says so.
 */

/** How a comparison is written: on or off, or which one. */
export type CompareSpec = boolean | CompareKind;

/**
 * A comparison, resolved. `said`: a kind was written somewhere (the figure, the block or the page);
 * a `true` alone keeps what it has always drawn (no line of the year before by day, the column «vs. 2025»).
 */
export interface Compared { kind: CompareKind; said: boolean }

const isKind = (v: unknown): v is CompareKind => (COMPARES as readonly unknown[]).includes(v);

/** The comparison of a figure or a block: its own, else its block's, else the page's; `on` by default for a figure. */
export function compareOf(own: unknown, block: unknown, page: unknown, on = false): Compared | null {
  const spec = own ?? block ?? (on ? page !== false : undefined);
  if (spec === undefined || spec === false) return null;
  if (isKind(spec)) return { kind: spec, said: true };
  if (spec !== true) return null;
  return isKind(page) ? { kind: page, said: true } : { kind: 'year', said: false };
}

/** The filters chosen, compared as a block or a figure says. */
export const comparedBy = (chosen: Chosen, cmp: Compared | null): Chosen => (cmp ? { ...chosen, compare: cmp.kind } : chosen);

/** `compare` of a block or a figure (`true`, `false`, `year`, `previous`), or of the page (no `true`). */
export function checkCompare(c: Checker, o: Obj, at: string, block?: string, page = false): void {
  const v = o.compare;
  if (v === undefined || v === false || isKind(v) || (!page && v === true)) return;
  const allowed = page ? [...COMPARES, 'false'] : ['true', 'false', ...COMPARES];
  c.warn(join(at, 'compare'), 'bad-value', { field: 'compare', value: String(v), allowed: allowed.join(', ') }, block);
}
