import { Checker, isObj, type Obj } from '../../check.ts';
import { checkColumn } from '../../sources/index.ts';
import type { PageData } from '../../types.ts';
import { CROSS_OPS, MEASURE_OPS, isCross, type AnyMeasure, type Measure } from './measure.ts';
import { SHIFT } from './period.ts';
import { checkPeriod } from './period-rules.ts';
import type { PanelQuery } from './panel-query.ts';

/**
 * The checks of a measure against its source: its op, its column, what it keeps, whether its VAT
 * can be taken off, its own period and its move back in time; and of a cross, that its two sides can
 * be put together: never an amount with VAT against one without, never euros less sessions.
 */

/** What a measure's figures are: an amount in a currency, with or without VAT; a count; or plain numbers. */
export type UnitOf = { money: string; vat: string } | 'count' | 'plain';

export interface MeasureCtx { c: Checker; data: PageData; q: PanelQuery }

export class MeasureRules {
  private readonly x: MeasureCtx;
  constructor(x: MeasureCtx) { this.x = x; }

  /** A measure or a cross, at `at`; what its figures are, when it can be told. `money`: the block writes it as money. */
  check(v: unknown, at: string, tab: string | undefined, block?: string, money = false): UnitOf | null {
    const u = this.node(v, at, tab, block, 0);
    if (money && u === 'plain' && !isCross(v) && this.x.q.sources.length > 1 && isObj(v) && typeof v.column === 'string') {
      this.x.c.warn(`${at}.column`, 'unit-missing', { column: v.column }, block);
    }
    return u;
  }

  /** A measure or a cross `depth` crosses down: a cross's sides may be crosses, one level at most. */
  private node(v: unknown, at: string, tab: string | undefined, block: string | undefined, depth: number): UnitOf | null {
    const c = this.x.c;
    if (!isCross(v)) return this.single(v, at, tab, block);
    if (depth > 1) {
      const side = at.split('.').pop() ?? '';
      c.warn(at, 'bad-value', { field: side, value: 'a cross inside a cross inside a cross', allowed: 'a measure, or a cross of two measures' }, block);
      return null;
    }
    if (!c.shape(v, at, ['op', 'a', 'b', 'period', 'shift'], ['op', 'a', 'b'], block)) return null;
    if (!this.when(v as unknown as Obj, at, block)) return null;
    const a = this.node(v.a, `${at}.a`, tab, block, depth + 1);
    const b = this.node(v.b, `${at}.b`, tab, block, depth + 1);
    if (!a || !b) return null;
    const ma = typeof a === 'object' ? a : null;
    const mb = typeof b === 'object' ? b : null;
    if (ma && mb && ma.money !== mb.money) { c.warn(at, 'unit-mismatch', { a: ma.money, b: mb.money }, block); return null; }
    if (ma && mb && ma.vat !== mb.vat) { c.warn(at, 'vat-mismatch', { a: ma.vat, b: mb.vat }, block); return null; }
    // A difference or a change is of two figures of the same kind: never euros against sessions.
    const same = v.op === 'difference' || v.op === 'change';
    if (same && !!ma !== !!mb) { c.warn(at, 'unit-mismatch', { a: ma?.money ?? '—', b: mb?.money ?? '—' }, block); return null; }
    if (v.op === 'change') return 'plain';
    return v.op === 'difference' ? a : ma && !mb ? ma : 'plain';
  }

  /** A measure's own period and its move back in time (`-30d`, `-1m`, `-1y`). */
  private when(v: Obj, at: string, block?: string): boolean {
    let ok = v.period === undefined || checkPeriod(this.x.c, v.period, `${at}.period`, block);
    if (v.shift !== undefined && (typeof v.shift !== 'string' || !SHIFT.test(v.shift))) {
      this.x.c.warn(`${at}.shift`, 'bad-value', { field: 'shift', value: String(v.shift), allowed: '-30d, -12w, -1m, -1y (days, weeks, months or years back)' }, block);
      ok = false;
    }
    return ok;
  }

  /** The source a measure reads, said when it cannot be told or does not exist. */
  sourceOf(v: Obj, at: string, tab: string | undefined, block?: string): string | null {
    const c = this.x.c;
    if (v.source !== undefined) {
      if (typeof v.source !== 'string' || !this.x.q.decl(v.source)) {
        c.warn(`${at}.source`, 'unknown-source', { value: String(v.source), allowed: this.x.q.sources.map((s) => s.id).join(', ') }, block);
        return null;
      }
      return v.source;
    }
    const id = this.x.q.sourceOf(v as unknown as Measure, tab);
    if (!id) c.warn(at, 'no-source', { allowed: this.x.q.sources.map((s) => s.id).join(', ') }, block);
    return id;
  }

  private single(v: unknown, at: string, tab: string | undefined, block?: string): UnitOf | null {
    const c = this.x.c;
    if (!c.shape(v, at, ['source', 'op', 'column', 'where', 'net', 'weight', 'period', 'shift'], ['op'], block)) return null;
    if (!this.when(v, at, block)) return null;
    if (!c.oneOf(v, 'op', MEASURE_OPS, at, block)) {
      if (typeof v.op === 'string' && (CROSS_OPS as readonly string[]).includes(v.op)) return null;
      return null;
    }
    const id = this.sourceOf(v, at, tab, block);
    if (!id) return null;
    const col = (name: unknown, where: string, type?: 'number' | 'date') => checkColumn(c, this.x.data, id, name, where, type, block);
    if (Array.isArray(v.where)) {
      v.where.forEach((w, i) => {
        const wat = `${at}.where[${i}]`;
        if (!c.shape(w, wat, ['column', 'is', 'not'], ['column'], block)) return;
        col(w.column, `${wat}.column`);
        for (const k of ['is', 'not']) if (w[k] !== undefined && typeof w[k] !== 'string' && typeof w[k] !== 'number') c.warn(`${wat}.${k}`, 'bad-type', { field: k, expected: 'text' }, block);
      });
    } else if (v.where !== undefined) c.warn(`${at}.where`, 'bad-type', { field: 'where', expected: 'list' }, block);
    if (v.op === 'count') { if (v.column !== undefined) col(v.column, `${at}.column`); return 'count'; }
    if (v.column === undefined) { c.warn(`${at}.column`, 'missing-field', { field: 'column' }, block); return null; }
    if (!col(v.column, `${at}.column`, v.op === 'distinct' ? undefined : 'number')) return null;
    if (v.op === 'distinct') return 'count';
    if (v.weight !== undefined) {
      if (v.op !== 'mean') c.warn(`${at}.weight`, 'bad-value', { field: 'weight', value: String(v.weight), allowed: 'only with op: mean' }, block);
      else col(v.weight, `${at}.weight`, 'number');
    }
    const unit = this.x.q.decl(id)?.units?.[v.column as string];
    if (v.net !== undefined && v.net !== false) {
      if (v.net !== true) c.warn(`${at}.net`, 'bad-type', { field: 'net', expected: 'boolean' }, block);
      else if (!unit || unit.vat !== 'included' || typeof unit.vat_rate !== 'number') { c.warn(`${at}.net`, 'net-without-rate', { column: String(v.column) }, block); return null; }
    }
    if (!unit || typeof unit.unit !== 'string') return 'plain';
    return { money: unit.unit, vat: v.net === true ? 'excluded' : unit.vat ?? 'unknown' };
  }

  /** The sources a measure reads (both, for a cross). */
  sourcesOf(m: AnyMeasure, tab?: string): string[] {
    const q = this.x.q;
    return q.leaves(m).map((x) => q.sourceOf(x, tab)).filter((s): s is string => !!s);
  }

  /** Whether every source a measure reads has a date column: what grouping by time needs. */
  dated(m: AnyMeasure, tab?: string): boolean {
    return this.sourcesOf(m, tab).every((id) => !!this.x.q.decl(id)?.date);
  }
}
