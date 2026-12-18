import { Checker, isObj, join, knownTimeZone, type Obj } from '../../check.ts';
import { LEGACY_SOURCE, checkColumn, checkSources, hasSources, sourceData } from '../../sources/index.ts';
import type { PageData } from '../../types.ts';
import { BlockRules } from './block-rules.ts';
import type { AnyMeasure, Measure, Where } from './measure.ts';
import { PanelQuery } from './panel-query.ts';
import { isYear, type PeriodSpec } from './period.ts';
import { checkPeriod, checkRange } from './period-rules.ts';
import { checkCompare, type CompareSpec } from './compare.ts';

/**
 * The panel template: its sources, their figures, charts and tables, filtered by their own columns
 * and by period, compared with the year before or the days before, and a Resumen that crosses them. What the recipe may say, and how each part is checked
 * against the rows Battuta read. A panel of one sheet from before sources (`source`, `date`) is read as
 * one source.
 */

export { BLOCK_TYPES, CHART_FORMS, FORMATS, GROUPS, SORTS, SPANS, TIMED, TONES, AGE_BUCKETS, type ChartForm, type ChartSort, type GroupBy, type PanelBlockType, type ValueFormat } from './block-rules.ts';
export type { AnyMeasure, Cross, Measure, Where } from './measure.ts';

type Format = import('./block-rules.ts').ValueFormat;
type Span = 'wide' | 'two-thirds' | 'half' | 'third';
export interface ChoiceFilter { type: 'choice'; column: string; label?: string; all?: string }
export interface MonthsFilter { type: 'months' }
/** The period the person chooses: a stretch up to the last day (`30d`), a named one, or two dates of their own (`custom`). */
export interface RangeFilter { type: 'range'; label?: string; options?: string[]; default?: string }
export type PanelFilter = ChoiceFilter | MonthsFilter | RangeFilter;

export interface IndicatorsBlock { type: 'indicators'; title?: string; period?: PeriodSpec; compare?: CompareSpec; items: { label: string; measure: AnyMeasure; format?: Format; compare?: CompareSpec; spark?: boolean; better?: 'up' | 'down'; note?: string; of?: { label: string; measure: AnyMeasure } }[] }
/** One series of a chart: its measure (of its own source), the rows it keeps, how it is written and the axis it is read on. */
export interface ChartSeriesSpec { label: string; measure: AnyMeasure; where?: Where | Where[]; format?: Format; axis?: 'left' | 'right' }
export interface ChartBlock { type: 'chart'; title: string; subtitle?: string; note?: string; span?: Span; form: import('./block-rules.ts').ChartForm; by: import('./block-rules.ts').GroupBy; column?: string; buckets?: number[]; measure: AnyMeasure; series?: ChartSeriesSpec[]; split?: { column: string; limit?: number; others?: boolean }; stacked?: boolean; format?: Format; compare?: CompareSpec; limit?: number; others?: boolean; sort?: import('./block-rules.ts').ChartSort; inverted?: boolean; period?: PeriodSpec }
export interface TableBlock { type: 'table'; title: string; subtitle?: string; note?: string; span?: Span; column: string; measures: { label: string; measure: AnyMeasure; format?: Format; bar?: boolean }[]; share?: boolean; compare?: CompareSpec; limit?: number; show?: number; period?: PeriodSpec }
export interface FunnelBlock { type: 'funnel'; title: string; subtitle?: string; note?: string; span?: Span; steps: { label: string; measure: AnyMeasure }[]; format?: Format; period?: PeriodSpec }
export interface RowsBlock {
  type: 'rows'; title: string; subtitle?: string; note?: string; span?: Span; source?: string; where?: Measure['where'];
  columns: { column?: string; age?: string; label: string; format?: Format | 'date' | 'text' }[];
  sort?: { column?: string; age?: string; desc?: boolean }; search?: boolean; show?: number; period?: PeriodSpec;
}
export interface HighlightsBlock { type: 'highlights'; title?: string; span?: Span; measure: AnyMeasure; format?: Format; column?: string; period?: PeriodSpec }
export interface OriginBlock { type: 'origin'; title?: string }
export interface TextBlock { type: 'text'; text: string }
export interface NoteBlock { type: 'note'; text: string; tone?: 'neutral' | 'accent' | 'amber' | 'green' | 'red' }
export type PanelBlock = IndicatorsBlock | ChartBlock | TableBlock | FunnelBlock | RowsBlock | HighlightsBlock | OriginBlock | TextBlock | NoteBlock;

/** The panel's own fields, besides `template`, `title`, `subtitle` and `tabs`. */
export const PANEL_FIELDS = ['sources', 'source', 'date', 'currency', 'time_zone', 'period', 'compare', 'filters'] as const;
/** A tab's own fields in a panel: the source it reads, and a count beside its name. */
export const PANEL_TAB_FIELDS = ['source', 'count'] as const;

export class PanelRules {
  private readonly c: Checker;
  private readonly data: PageData;
  private blocks: BlockRules | null = null;

  constructor(c: Checker, data: PageData) {
    this.c = c;
    this.data = data;
  }

  private rules(r: Obj): BlockRules {
    return this.blocks ??= new BlockRules(this.c, this.data, new PanelQuery(r, this.data));
  }

  /** The panel's own fields: its sources (or its one sheet), its currency, zone and filters. */
  page(r: Obj, at: string): void {
    const c = this.c;
    const q = this.rules(r);
    if (hasSources(r)) {
      checkSources(c, r, this.data, at);
      if (r.date !== undefined) c.warn(join(at, 'date'), 'two-sources');
    } else if (r.sources !== undefined) {
      c.warn(join(at, 'sources'), 'bad-type', { field: 'sources', expected: 'list' });
    } else {
      if (r.source === undefined) c.warn(join(at, 'source'), 'missing-field', { field: 'source' });
      else if (c.shape(r.source, join(at, 'source'), ['file', 'sheet'], ['file'])) {
        c.text(r.source, 'file', join(at, 'source'));
        c.text(r.source, 'sheet', join(at, 'source'));
      }
      if (r.date === undefined) c.warn(join(at, 'date'), 'missing-field', { field: 'date' });
      else checkColumn(c, this.data, LEGACY_SOURCE, r.date, join(at, 'date'), 'date');
      if (!sourceData(this.data, LEGACY_SOURCE)) c.warn(join(at, 'source'), 'no-sheet');
    }
    if (r.currency !== undefined && (typeof r.currency !== 'string' || !/^[A-Z]{3}$/.test(r.currency))) {
      c.warn(join(at, 'currency'), 'bad-value', { field: 'currency', value: String(r.currency), allowed: 'EUR, USD, GBP…' });
    }
    if (r.time_zone !== undefined && (typeof r.time_zone !== 'string' || !knownTimeZone(r.time_zone))) {
      c.warn(join(at, 'time_zone'), 'bad-time-zone', { value: String(r.time_zone) });
    }
    const period = checkPeriod(c, r.period, join(at, 'period')) ? r.period as PeriodSpec : undefined;
    checkCompare(c, r, at, undefined, true);
    if (c.list(r, 'filters', at)) {
      // One filter chooses the period: the months of the year, or a range; the months only in the year.
      let when: string | null = null;
      (r.filters as unknown[]).forEach((f, i) => {
        const fat = `${join(at, 'filters')}[${i}]`;
        if (!isObj(f)) { c.warn(fat, 'not-object'); return; }
        if (f.type === 'months' || f.type === 'range') {
          if (when) c.warn(fat, 'two-period-filters', { a: when, b: f.type });
          when ??= f.type;
        }
        if (f.type === 'months') {
          c.shape(f, fat, ['type'], ['type']);
          if (!isYear(period)) c.warn(fat, 'months-with-period', { period: JSON.stringify(r.period) });
          return;
        }
        if (f.type === 'range') { checkRange(c, f, fat); return; }
        if (c.shape(f, fat, ['type', 'column', 'label', 'all'], ['type', 'column'])) {
          c.oneOf(f, 'type', ['choice', 'months', 'range'], fat);
          this.filterColumn(q, f.column, `${fat}.column`);
          c.text(f, 'label', fat);
          c.text(f, 'all', fat);
        }
      });
    }
  }

  /** A filter's column: some source must have it (the others are left whole by it). */
  private filterColumn(q: BlockRules, v: unknown, at: string): void {
    const ids = q.q.sources.map((s) => s.id).filter((id) => sourceData(this.data, id));
    if (typeof v !== 'string' || !v) { this.c.warn(at, 'bad-type', { field: 'column', expected: 'text' }); return; }
    if (!ids.length || ids.some((id) => sourceData(this.data, id)!.columns.some((x) => x.name === v))) return;
    checkColumn(this.c, this.data, ids[0]!, v, at);
  }

  /** A tab of a panel: the source it reads and the count beside its name. */
  tab(t: Obj, at: string): void {
    const c = this.c;
    const q = this.blocks!.q;
    if (t.source !== undefined && (typeof t.source !== 'string' || !q.decl(t.source))) {
      c.warn(`${at}.source`, 'unknown-source', { value: String(t.source), allowed: q.sources.map((s) => s.id).join(', ') });
    }
    if (t.count !== undefined) this.blocks?.measures.check(t.count, `${at}.count`, typeof t.source === 'string' ? t.source : undefined);
  }

  block(b: unknown, at: string, tab?: Obj): void {
    this.blocks?.block(b, at, tab && typeof tab.source === 'string' ? tab.source : undefined);
  }
}
