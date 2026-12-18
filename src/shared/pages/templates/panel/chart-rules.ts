import { Checker, isObj, type Obj } from '../../check.ts';
import { FORMATS } from './formats.ts';
import { isCross, wheres, type AnyMeasure, type Where } from './measure.ts';
import type { MeasureRules } from './measure-rules.ts';
import type { PanelQuery } from './panel-query.ts';

/**
 * The checks of a panel's chart: its form, what it groups by and what that form can show, its
 * measure or its series. Sources of different zones are crossed by their own dates, with a note.
 */

export const CHART_FORMS = ['columns', 'bars', 'lines', 'area', 'donut', 'calendar'] as const;
export type ChartForm = typeof CHART_FORMS[number];
export const GROUPS = ['day', 'week', 'month', 'quarter', 'year', 'weekday', 'hour', 'column', 'age'] as const;
export type GroupBy = typeof GROUPS[number];
/** What groups rows by when they happened: a stretch of the calendar, the weekday or the hour. */
export const TIMED: readonly GroupBy[] = ['day', 'week', 'month', 'quarter', 'year', 'weekday', 'hour'];
/** How a chart's categories are ordered: by its figures, its names, its days or as its source has them. */
export const SORTS = ['value', 'label', 'date', 'source'] as const;
export interface ChartSort { by: typeof SORTS[number]; desc?: boolean }

/** What each form can show: a ring and horizontal bars are of categories, the calendar of days. */
const NEEDS: Record<ChartForm, readonly GroupBy[]> = {
  donut: ['column'], bars: ['column'], calendar: ['day'], columns: [...TIMED, 'column', 'age'], lines: TIMED, area: TIMED,
};
/** The forms that draw several series, and how many at most (a split's «Others» may make one more). */
const SERIES_FORMS: readonly ChartForm[] = ['columns', 'bars', 'lines', 'area'];
export const SERIES_MAX = 6;
/** The days a chart by age groups in, when it does not say: 1–30, 31–60, 61–90 and more. */
export const AGE_BUCKETS = [30, 60, 90] as const;
/** What a pile can hold: figures whose parts add up to the whole. */
const ADDS_UP: readonly string[] = ['sum', 'count'];

type ColumnOf = (m: unknown, v: unknown, at: string, tab: string | undefined, block?: string, type?: 'date') => void;

export class ChartRules {
  private readonly c: Checker;
  private readonly measures: MeasureRules;
  private readonly q: PanelQuery;
  private readonly columnOf: ColumnOf;

  constructor(c: Checker, measures: MeasureRules, q: PanelQuery, columnOf: ColumnOf) {
    this.c = c;
    this.measures = measures;
    this.q = q;
    this.columnOf = columnOf;
  }

  /** By hour, every source a measure reads has dates with their time. */
  private hours(m: AnyMeasure, at: string, tab: string | undefined, block?: string): boolean {
    for (const id of this.measures.sourcesOf(m, tab)) {
      if (this.q.q(id)?.hasHours() === false) { this.c.warn(at, 'no-hours', { column: this.q.decl(id)?.date ?? '' }, block); return false; }
    }
    return true;
  }

  /** How its categories are ordered, and «Others» after the ones it shows (by a column only). */
  private order(b: Obj, at: string, tab: string | undefined, block?: string): void {
    const c = this.c;
    if (b.sort !== undefined && c.shape(b.sort, `${at}.sort`, ['by', 'desc'], ['by'], block)) {
      c.oneOf(b.sort, 'by', SORTS, `${at}.sort`, block);
      if (b.sort.desc !== undefined && typeof b.sort.desc !== 'boolean') c.warn(`${at}.sort.desc`, 'bad-type', { field: 'desc', expected: 'boolean' }, block);
      if (b.sort.by === 'date' && b.by === 'column' && isObj(b.measure) && !this.measures.dated(b.measure as unknown as AnyMeasure, tab)) c.warn(`${at}.sort.by`, 'no-date', { by: 'date' }, block);
    }
    if (b.others !== undefined) {
      if (typeof b.others !== 'boolean') c.warn(`${at}.others`, 'bad-type', { field: 'others', expected: 'boolean' }, block);
      else if (b.others && b.by !== 'column') c.warn(`${at}.others`, 'bad-value', { field: 'others', value: 'true', allowed: 'only with by: column' }, block);
    }
  }

  /**
   * Several series in one chart (invoiced and collected, sessions and clicks): 2 to 6, each its own
   * measure, `where`, format and axis, by any stretch of time or by a column, in columns, bars, lines
   * or areas. The left axis always has one; a pile reads all on the left.
   */
  private series(b: Obj, at: string, tab: string | undefined, block: string | undefined, money: boolean): void {
    const c = this.c;
    if (b.measure !== undefined || b.split !== undefined) { c.warn(`${at}.series`, 'bad-value', { field: 'series', value: b.split !== undefined ? 'with split' : 'with measure', allowed: 'either measure (with split) or series' }, block); return; }
    const form = String(b.form) as ChartForm;
    const pile = b.stacked === true;
    if (!c.list(b, 'series', at, block)) return;
    const list = b.series as unknown[];
    if (list.length < 2 || list.length > SERIES_MAX) c.warn(`${at}.series`, 'bad-value', { field: 'series', value: String(list.length), allowed: `2–${SERIES_MAX}` }, block);
    const by = String(b.by) as GroupBy;
    if (!SERIES_FORMS.includes(form) || by === 'age' || !(NEEDS[form] ?? []).includes(by)) {
      c.warn(`${at}.series`, 'bad-value', { field: 'series', value: `${form} by ${by}`, allowed: `columns by ${TIMED.join(', ')} or column; lines or areas by ${TIMED.join(', ')}; bars by column` }, block);
      return;
    }
    const axes: string[] = [];
    list.forEach((x, i) => {
      const sat = `${at}.series[${i}]`;
      if (!c.shape(x, sat, ['label', 'measure', 'format', 'axis', 'where'], ['label', 'measure'], block)) return;
      c.text(x, 'label', sat, block);
      c.oneOf(x, 'format', FORMATS, sat, block);
      if (x.axis !== undefined && !c.oneOf(x, 'axis', ['left', 'right'], sat, block)) { axes.push('left'); return; }
      if (x.axis === 'right' && (pile || form === 'bars')) c.warn(`${sat}.axis`, 'bad-value', { field: 'axis', value: 'right', allowed: form === 'bars' ? 'left (bars have one axis)' : 'left (a pile reads on one axis)' }, block);
      axes.push(x.axis === 'right' ? 'right' : 'left');
      const m = x.where === undefined ? x.measure : isObj(x.measure) && !isCross(x.measure) ? { ...x.measure, where: [...(Array.isArray(x.measure.where) ? x.measure.where : []), ...wheres(x.where as Where | Where[])] } : x.measure;
      if (x.where !== undefined && isCross(x.measure)) { c.warn(`${sat}.where`, 'bad-value', { field: 'where', value: 'on a cross', allowed: 'the where of each side of the cross' }, block); return; }
      if (!this.measures.check(m, `${sat}.measure`, tab, block, money || x.format === 'money')) return;
      this.timed(m as AnyMeasure, by, `${sat}.measure`, tab, block);
      if (by === 'column' && b.column !== undefined) this.columnOf(m, b.column, `${at}.column`, tab, block);
    });
    if (axes.length && !axes.includes('left')) c.warn(`${at}.series`, 'bad-value', { field: 'series', value: 'no series on the left axis', allowed: 'one at least on the left' }, block);
    if (by === 'column' && b.column === undefined) c.warn(`${at}.column`, 'missing-field', { field: 'column' }, block);
  }

  /** By time, every source a measure reads has dates (and, by hour, their time). */
  private timed(m: AnyMeasure, by: GroupBy, at: string, tab: string | undefined, block?: string): boolean {
    if (!TIMED.includes(by)) return true;
    if (!this.measures.dated(m, tab)) { this.c.warn(at, 'no-date', { by }, block); return false; }
    return by !== 'hour' || this.hours(m, at, tab, block);
  }

  /** A measure split by a column into one series per value (the sessions of each channel): its largest `limit` and «Others». */
  private split(b: Obj, at: string, tab: string | undefined, block?: string): void {
    const c = this.c;
    if (!c.shape(b.split, `${at}.split`, ['column', 'limit', 'others'], ['column'], block)) return;
    const s = b.split as Obj;
    c.count(s, 'limit', 1, SERIES_MAX, `${at}.split`, block);
    if (s.others !== undefined && typeof s.others !== 'boolean') c.warn(`${at}.split.others`, 'bad-type', { field: 'others', expected: 'boolean' }, block);
    if (isCross(b.measure)) { c.warn(`${at}.split`, 'bad-value', { field: 'split', value: 'a cross', allowed: 'a measure of one source' }, block); return; }
    if (b.by === 'age' || !SERIES_FORMS.includes(b.form as ChartForm)) { c.warn(`${at}.split`, 'bad-value', { field: 'split', value: `${String(b.form)} by ${String(b.by)}`, allowed: 'columns, lines, areas or bars, not by age' }, block); return; }
    if (b.measure !== undefined) this.columnOf(b.measure, s.column, `${at}.split.column`, tab, block);
  }

  /**
   * A pile: columns, bars or areas of several series (or a split), of figures that add up. Its height
   * is the sum of its parts, so a mean, a count of distinct values, a cross or a position cannot be piled.
   */
  private stacked(b: Obj, at: string, block?: string): void {
    const c = this.c;
    if (b.stacked === undefined) return;
    if (typeof b.stacked !== 'boolean') { c.warn(`${at}.stacked`, 'bad-type', { field: 'stacked', expected: 'boolean' }, block); return; }
    if (!b.stacked) return;
    if (!['columns', 'bars', 'area'].includes(String(b.form)) || (b.series === undefined && b.split === undefined)) {
      c.warn(`${at}.stacked`, 'bad-value', { field: 'stacked', value: 'true', allowed: 'columns, bars or areas of several series or a split' }, block);
      return;
    }
    const measures = Array.isArray(b.series) ? b.series.map((s) => (isObj(s) ? s.measure : undefined)) : [b.measure];
    const op = measures.map((m) => (isObj(m) ? m.op : undefined)).find((o) => typeof o === 'string' && !ADDS_UP.includes(o));
    if (op) c.warn(`${at}.stacked`, 'bad-value', { field: 'stacked', value: String(op), allowed: 'figures that add up, a sum or count (a pile is as tall as its parts together: a mean, a distinct count, a cross or a position is not)' }, block);
  }

  chart(b: Obj, at: string, tab: string | undefined, block: string | undefined, money: boolean): void {
    const c = this.c;
    c.oneOf(b, 'form', CHART_FORMS, at, block);
    c.oneOf(b, 'by', GROUPS, at, block);
    this.order(b, at, tab, block);
    this.stacked(b, at, block);
    if (b.inverted !== undefined && typeof b.inverted !== 'boolean') c.warn(`${at}.inverted`, 'bad-type', { field: 'inverted', expected: 'boolean' }, block);
    if (b.series !== undefined) { this.series(b, at, tab, block, money); return; }
    if (b.measure === undefined) { c.warn(`${at}.measure`, 'missing-field', { field: 'measure' }, block); return; }
    const unit = this.measures.check(b.measure, `${at}.measure`, tab, block, money);
    const m = b.measure as AnyMeasure;
    if (b.split !== undefined) this.split(b, at, tab, block);
    if (b.by === 'column' || b.by === 'age') {
      if (b.column === undefined) c.warn(`${at}.column`, 'missing-field', { field: 'column' }, block);
      else this.columnOf(m, b.column, `${at}.column`, tab, block, b.by === 'age' ? 'date' : undefined);
    }
    if (b.by === 'age' && isCross(m)) c.warn(`${at}.by`, 'bad-value', { field: 'by', value: 'age', allowed: [...TIMED, 'column'].join(', ') }, block);
    if (b.buckets !== undefined) {
      const ok = Array.isArray(b.buckets) && b.buckets.length >= 1 && b.buckets.length <= 6 && b.buckets.every((n, i, all) => Number.isInteger(n) && n > 0 && (i === 0 || n > all[i - 1]));
      if (!ok) c.warn(`${at}.buckets`, 'bad-value', { field: 'buckets', value: JSON.stringify(b.buckets), allowed: 'days going up, as [30, 60, 90]' }, block);
    }
    const form = b.form as ChartForm;
    const by = b.by as GroupBy;
    if (NEEDS[form] && (GROUPS as readonly string[]).includes(by) && !NEEDS[form].includes(by)) {
      c.warn(`${at}.by`, 'bad-value', { field: 'by', value: by, allowed: NEEDS[form].join(', ') }, block);
      return;
    }
    if (!unit || !isObj(m)) return;
    if ([...TIMED, 'age'].includes(by) && !this.measures.dated(m, tab)) { c.warn(`${at}.measure`, 'no-date', { by }, block); return; }
    if (by === 'hour') this.hours(m, `${at}.by`, tab, block);
  }
}
