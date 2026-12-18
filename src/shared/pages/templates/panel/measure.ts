import type { PeriodSpec } from './period.ts';

/**
 * What a panel measures: one source's rows summed, counted, averaged or told apart, of the rows a
 * `where` keeps; or a cross of two measures, each of its own source (sales by session, overdue by
 * sales, the change of this month over the one before). A cross is computed only over the stretch
 * all its sources reach; a measure may keep a period of its own or be moved back in time (`shift`).
 */

export const MEASURE_OPS = ['sum', 'count', 'mean', 'distinct'] as const;
export type MeasureOp = typeof MEASURE_OPS[number];
export const CROSS_OPS = ['ratio', 'per100', 'difference', 'change'] as const;
export type CrossOp = typeof CROSS_OPS[number];

/** Rows whose column is, or is not, a value (compared as text: «Vencida», 2026). */
export interface Where { column: string; is?: string | number; not?: string | number }

/** A `where` as a recipe may write it beside a measure: one condition, or a list of them. */
export const wheres = (w: Where | readonly Where[] | undefined): Where[] => (w === undefined ? [] : Array.isArray(w) ? [...w] : [w as Where]);

export interface Measure {
  /** Its source's id; in a tab of one source, or a panel of one, that one. */
  source?: string;
  op: MeasureOp;
  column?: string;
  where?: Where[];
  /** Without VAT: the column's amounts divided by one plus its source's `vat_rate`. */
  net?: boolean;
  /** A mean weighted by another column (a position by its impressions). */
  weight?: string;
  /** Over a period of its own, whatever its block's or the person's. */
  period?: PeriodSpec;
  /** Moved back in time: `-30d`, `-1m`, `-1y`. */
  shift?: string;
}

/** Two measures put together; each side may be a cross itself, one level down at most. */
export interface Cross { op: CrossOp; a: AnyMeasure; b: AnyMeasure; period?: PeriodSpec; shift?: string }
export type AnyMeasure = Measure | Cross;

export const isCross = (m: unknown): m is Cross =>
  !!m && typeof m === 'object' && (CROSS_OPS as readonly unknown[]).includes((m as { op?: unknown }).op);

/** Whether a measure is a change in %: written with its sign, and not compared again by default. */
export const isChange = (m: unknown): boolean => isCross(m) && m.op === 'change';

/**
 * The two sides of a cross: `a` over `b` (per 100), `a` minus `b`, or how much `a` changed from `b`
 * (0.5 is +50 %, over `b`'s size so a loss that shrinks is a rise). Null without both, or over zero.
 */
export function crossOf(op: CrossOp, a: number | null, b: number | null): number | null {
  if (a === null || b === null) return null;
  if (op === 'difference') return a - b;
  if (b === 0) return null;
  if (op === 'change') return (a - b) / Math.abs(b);
  return op === 'per100' ? (a / b) * 100 : a / b;
}
