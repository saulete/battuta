import { Checker, isObj, type Obj } from '../../check.ts';
import { checkColumn } from '../../sources/index.ts';
import type { PageData } from '../../types.ts';
import type { AnyMeasure } from './measure.ts';
import { ChartRules } from './chart-rules.ts';
import type { PeriodSpec } from './period.ts';
import { checkPeriod } from './period-rules.ts';
import { checkCompare } from './compare.ts';
import { MeasureRules, type UnitOf } from './measure-rules.ts';
import type { PanelQuery } from './panel-query.ts';

/**
 * The blocks a panel's tab may hold, and how each one is checked against its sources: what it may
 * say, its columns, its measures, and what its form can show.
 */

import { CELL_FORMATS, FORMATS } from './formats.ts';
export { CELL_FORMATS, FORMATS, type ValueFormat } from './formats.ts';
export { AGE_BUCKETS, CHART_FORMS, GROUPS, SORTS, TIMED, type ChartForm, type ChartSort, type GroupBy } from './chart-rules.ts';
export const SPANS = ['wide', 'two-thirds', 'half', 'third'] as const;
export const TONES = ['neutral', 'accent', 'amber', 'green', 'red'] as const;
export const BLOCK_TYPES = ['indicators', 'chart', 'table', 'funnel', 'rows', 'highlights', 'origin', 'text', 'note'] as const;
export type PanelBlockType = typeof BLOCK_TYPES[number];

const FRAME = ['type', 'title', 'subtitle', 'note', 'span'];
const BLOCK_FIELDS: Record<PanelBlockType, { allowed: readonly string[]; required: readonly string[] }> = {
  indicators: { allowed: ['type', 'title', 'items', 'period', 'compare'], required: ['items'] },
  chart: { allowed: [...FRAME, 'form', 'by', 'column', 'buckets', 'measure', 'series', 'split', 'stacked', 'format', 'compare', 'limit', 'others', 'sort', 'inverted', 'period'], required: ['title', 'form', 'by'] },
  table: { allowed: [...FRAME, 'column', 'measures', 'share', 'compare', 'limit', 'show', 'period'], required: ['title', 'column', 'measures'] },
  funnel: { allowed: [...FRAME, 'steps', 'format', 'period'], required: ['title', 'steps'] },
  rows: { allowed: [...FRAME, 'source', 'where', 'columns', 'sort', 'search', 'show', 'period'], required: ['title', 'columns'] },
  highlights: { allowed: ['type', 'title', 'span', 'measure', 'format', 'column', 'period'], required: ['measure'] },
  origin: { allowed: ['type', 'title'], required: [] },
  text: { allowed: ['type', 'text'], required: ['text'] },
  note: { allowed: ['type', 'text', 'tone'], required: ['text'] },
};

export class BlockRules {
  private readonly c: Checker;
  private readonly data: PageData;
  readonly q: PanelQuery;
  readonly measures: MeasureRules;
  private readonly charts: ChartRules;

  constructor(c: Checker, data: PageData, q: PanelQuery) {
    this.c = c;
    this.data = data;
    this.q = q;
    this.measures = new MeasureRules({ c, data, q });
    this.charts = new ChartRules(c, this.measures, q, (m, v, at, tab, block, type) => this.columnOf(m, v, at, tab, block, type));
  }

  /** A column of every source a measure reads (a table's rows, a chart's groups). */
  private columnOf(m: unknown, v: unknown, at: string, tab: string | undefined, block?: string, type?: 'date'): void {
    if (!isObj(m)) return;
    const ids = this.measures.sourcesOf(m as unknown as AnyMeasure, tab);
    if (!ids.length) { if (typeof v !== 'string' || !v) this.c.warn(at, 'bad-type', { field: at.split('.').pop() ?? '', expected: 'text' }, block); return; }
    for (const id of new Set(ids)) if (!checkColumn(this.c, this.data, id, v, at, type, block)) return;
  }

  block(b: unknown, at: string, tab: string | undefined): void {
    const c = this.c;
    if (!isObj(b)) { c.warn(at, 'not-object'); return; }
    const block = typeof b.title === 'string' ? b.title : undefined;
    if (typeof b.type !== 'string' || !(BLOCK_TYPES as readonly string[]).includes(b.type)) {
      c.warn(`${at}.type`, 'unknown-block', { value: String(b.type), allowed: BLOCK_TYPES.join(', ') }, block);
      return;
    }
    const type = b.type as PanelBlockType;
    const f = BLOCK_FIELDS[type];
    if (!c.shape(b, at, f.allowed, f.required, block)) return;
    for (const k of ['title', 'subtitle', 'note', 'text']) c.text(b, k, at, block);
    c.oneOf(b, 'span', SPANS, at, block);
    c.oneOf(b, 'format', FORMATS, at, block);
    c.count(b, 'limit', 1, 500, at, block);
    c.count(b, 'show', 1, 500, at, block);
    checkPeriod(c, b.period, `${at}.period`, block);
    if (type === 'indicators' || type === 'chart' || type === 'table') checkCompare(c, b, at, block);
    const money = b.format === 'money';
    if (type === 'note') c.oneOf(b, 'tone', TONES, at, block);
    if (type === 'indicators') this.indicators(b, at, tab, block);
    if (type === 'chart') this.charts.chart(b, at, tab, block, money);
    if (type === 'table') this.table(b, at, tab, block);
    if (type === 'funnel') this.funnel(b, at, tab, block, money);
    if (type === 'rows') this.rows(b, at, tab, block);
    if (type === 'highlights' && b.measure !== undefined) {
      this.measures.check(b.measure, `${at}.measure`, tab, block, money);
      if (b.column !== undefined) this.columnOf(b.measure, b.column, `${at}.column`, tab, block);
    }
  }

  private indicators(b: Obj, at: string, tab: string | undefined, block?: string): void {
    const c = this.c;
    if (!c.list(b, 'items', at, block)) return;
    const items = b.items as unknown[];
    if (items.length < 1 || items.length > 5) c.warn(`${at}.items`, 'bad-value', { field: 'items', value: String(items.length), allowed: '1–5' }, block);
    items.forEach((it, i) => {
      const iat = `${at}.items[${i}]`;
      if (!c.shape(it, iat, ['label', 'measure', 'format', 'compare', 'spark', 'better', 'note', 'of'], ['label', 'measure'], block)) return;
      c.text(it, 'label', iat, block);
      c.text(it, 'note', iat, block);
      c.oneOf(it, 'format', FORMATS, iat, block);
      c.oneOf(it, 'better', ['up', 'down'], iat, block);
      checkCompare(c, it, iat, block);
      const unit = this.measures.check(it.measure, `${iat}.measure`, tab, block, it.format === 'money');
      if (it.of !== undefined) this.shareOf(it.of, unit, `${iat}.of`, tab, block);
    });
  }

  /** «18 % of the invoiced»: a figure over another of the same kind, never with VAT over without it. */
  private shareOf(of: unknown, unit: UnitOf | null, at: string, tab: string | undefined, block?: string): void {
    const c = this.c;
    if (!c.shape(of, at, ['label', 'measure'], ['label', 'measure'], block)) return;
    c.text(of, 'label', at, block);
    const whole = this.measures.check(of.measure, `${at}.measure`, tab, block);
    if (!unit || !whole) return;
    const a = typeof unit === 'object' ? unit : null;
    const b = typeof whole === 'object' ? whole : null;
    if (!!a !== !!b || (a && b && a.money !== b.money)) c.warn(at, 'unit-mismatch', { a: a?.money ?? '—', b: b?.money ?? '—' }, block);
    else if (a && b && a.vat !== b.vat) c.warn(at, 'vat-mismatch', { a: a.vat, b: b.vat }, block);
  }

  private table(b: Obj, at: string, tab: string | undefined, block?: string): void {
    const c = this.c;
    if (!c.list(b, 'measures', at, block)) return;
    (b.measures as unknown[]).forEach((m, i) => {
      const mat = `${at}.measures[${i}]`;
      if (!c.shape(m, mat, ['label', 'measure', 'format', 'bar'], ['label', 'measure'], block)) return;
      c.text(m, 'label', mat, block);
      c.oneOf(m, 'format', FORMATS, mat, block);
      if (this.measures.check(m.measure, `${mat}.measure`, tab, block, m.format === 'money')) this.columnOf(m.measure, b.column, `${at}.column`, tab, block);
    });
  }

  private funnel(b: Obj, at: string, tab: string | undefined, block: string | undefined, money: boolean): void {
    const c = this.c;
    if (!c.list(b, 'steps', at, block)) return;
    const steps = b.steps as unknown[];
    if (steps.length < 2 || steps.length > 6) c.warn(`${at}.steps`, 'bad-value', { field: 'steps', value: String(steps.length), allowed: '2–6' }, block);
    let good = true;
    steps.forEach((s, i) => {
      const sat = `${at}.steps[${i}]`;
      if (!c.shape(s, sat, ['label', 'measure'], ['label', 'measure'], block)) { good = false; return; }
      c.text(s, 'label', sat, block);
      if (!this.measures.check(s.measure, `${sat}.measure`, tab, block, money)) good = false;
    });
    if (!good) return;
    // A funnel reads as one: each step no more than the one before, with the data as it is.
    const all = { choice: {}, from: 1, to: 12, ...(b.period !== undefined ? { period: b.period as unknown as PeriodSpec } : {}) };
    const list = steps as { label: string; measure: AnyMeasure }[];
    const values = list.map((s) => this.q.value(s.measure, all, 'current', tab));
    for (let i = 1; i < values.length; i++) {
      const [before, now] = [values[i - 1], values[i]];
      if (before !== null && before !== undefined && now !== null && now !== undefined && now > before) {
        c.warn(`${at}.steps[${i}]`, 'funnel-grows', { step: list[i]!.label, before: list[i - 1]!.label }, block);
      }
    }
  }

  private rows(b: Obj, at: string, tab: string | undefined, block?: string): void {
    const c = this.c;
    const probe = { op: 'count', ...(b.source !== undefined ? { source: b.source } : {}), ...(b.where !== undefined ? { where: b.where } : {}) };
    if (!this.measures.check(probe, at, tab, block)) return;
    const id = this.q.sourceOf(probe as never, tab)!;
    const col = (v: unknown, where: string, type?: 'date') => checkColumn(c, this.data, id, v, where, type, block);
    if (c.list(b, 'columns', at, block)) {
      (b.columns as unknown[]).forEach((x, i) => {
        const xat = `${at}.columns[${i}]`;
        if (!c.shape(x, xat, ['column', 'age', 'label', 'format'], ['label'], block)) return;
        c.text(x, 'label', xat, block);
        c.oneOf(x, 'format', CELL_FORMATS, xat, block);
        if ((x.column === undefined) === (x.age === undefined)) { c.warn(xat, 'missing-field', { field: 'column' }, block); return; }
        if (x.column !== undefined) col(x.column, `${xat}.column`);
        else col(x.age, `${xat}.age`, 'date');
      });
    }
    if (b.sort !== undefined && c.shape(b.sort, `${at}.sort`, ['column', 'age', 'desc'], [], block)) {
      if (b.sort.column !== undefined) col(b.sort.column, `${at}.sort.column`);
      if (b.sort.age !== undefined) col(b.sort.age, `${at}.sort.age`, 'date');
    }
  }
}
