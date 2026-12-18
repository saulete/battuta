import type { PageTemplate } from '../../template.ts';
import { panelColumns } from './columns.ts';
import { PANEL_FIELDS, PANEL_TAB_FIELDS, PanelRules } from './rules.ts';

/**
 * The panel: one or several sources of rows (spreadsheets and files of the project), their figures,
 * charts and tables, filtered by their own columns and by month, and a Resumen that crosses them. Its
 * recipe (`rules.ts` and the rules of its blocks and measures), what it computes (`query.ts` per
 * source, `panel-query.ts` across them, shared with the box) and its texts for the sessions
 * (`texts.ts`, reached through `templates/texts.ts`, never by the box).
 */
export const panel: PageTemplate = {
  name: 'panel',
  app: 'dashboards',
  source: 'sources',
  fields: PANEL_FIELDS,
  tabFields: PANEL_TAB_FIELDS,
  columns: panelColumns,
  rules: (c, data) => new PanelRules(c, data),
};

export type {
  AnyMeasure, ChartBlock, ChartSeriesSpec, ChartSort, Cross, FunnelBlock, GroupBy, HighlightsBlock, IndicatorsBlock, Measure, NoteBlock, OriginBlock, PanelBlock, PanelFilter, RangeFilter, RowsBlock, TableBlock, ValueFormat, Where,
} from './rules.ts';
export { AGE_BUCKETS, TIMED } from './rules.ts';
export { isChange, isCross } from './measure.ts';
export { compareOf, comparedBy, type CompareSpec, type Compared } from './compare.ts';
export { SheetQuery, change, daysBetween, type Chosen, type Period } from './query.ts';
export { PanelQuery, type TimeBy, type Which } from './panel-query.ts';
export { NAMED_PERIODS, isYear, kindFor, lengthOf, previousOf, type CompareKind, type PeriodSpec, type Window } from './period.ts';
export { bucketEnd, isGrain, periodKey, sparkGrain, type TimeGrain } from './buckets.ts';
export { DEFAULT_RANGE, isRangeOption } from './period-rules.ts';
export { pageFormat, type PageFormat } from './format.ts';
