import { useState } from 'preact/hooks';
import { Checker, isObj } from '../../../../../src/shared/pages/check.ts';
import { checkPeriod } from '../../../../../src/shared/pages/templates/panel/period-rules.ts';
import { DEFAULT_RANGE, isRangeOption, type PanelQuery, type PeriodSpec, type RangeFilter } from '../../../../../src/shared/pages/templates/panel/index.ts';
import type { PageRecipe } from '../../../../../src/shared/pages/types.ts';
import type { FilterBarItem } from '../../../design/primitives.tsx';
import type { PageKey, Tr } from '../../i18n.ts';

/**
 * The period a panel is drawn over: its recipe's, or the one the person chooses in its `range`
 * filter (today, yesterday, the last 7, 30 or 90 days, this month, the month before, the year so
 * far, or two days of their own), which recomputes every block that does not keep a period of its own.
 */

export interface Range {
  /** The period every block is drawn over unless it has its own; none: the year, as always. */
  period: PeriodSpec | undefined;
  filter: RangeFilter | null;
  options: string[];
  pick: string;
  setPick: (v: string) => void;
  custom: { from: string; to: string };
  setCustom: (v: { from: string; to: string }) => void;
  /** Two days of their own, the first after the last. */
  wrongOrder: boolean;
}

/** The recipe's period, when it is one (a wrong one is its warning, and the year is drawn). */
function recipePeriod(recipe: PageRecipe): PeriodSpec | undefined {
  return checkPeriod(new Checker(), recipe.period, 'period') ? recipe.period as PeriodSpec : undefined;
}

export function useRange(recipe: PageRecipe, q: PanelQuery): Range {
  const own = recipePeriod(recipe);
  const filter = (Array.isArray(recipe.filters) ? recipe.filters : []).find((f): f is RangeFilter => isObj(f) && f.type === 'range') ?? null;
  const options = filter ? (Array.isArray(filter.options) ? filter.options.filter(isRangeOption) : [...DEFAULT_RANGE.options]) : [];
  const first = filter && typeof filter.default === 'string' && options.includes(filter.default) ? filter.default
    : options.includes(DEFAULT_RANGE.default) && !Array.isArray(filter?.options) ? DEFAULT_RANGE.default : options[0] ?? '';
  const [pick, setPick] = useState(first);
  // Two days of their own start as the last 30 days of the first source with dates.
  const last = q.period()?.last ?? '';
  const [custom, setCustom] = useState(() => {
    const p = q.primary();
    const w = p ? q.windowOf({ source: p, op: 'count' }, { choice: {}, from: 1, to: 12, period: { last: '30d' } }) : null;
    return { from: w?.from ?? last, to: w?.to ?? last };
  });
  let period = own;
  if (filter && pick) {
    // A stretch up to an end keeps the recipe's end («yesterday»), when it says one.
    const to = own && typeof own === 'object' && 'last' in own ? own.to : undefined;
    period = pick === 'custom' ? { from: custom.from, to: custom.to } : /^\d/.test(pick) ? { last: pick, ...(to ? { to } : {}) } : pick as PeriodSpec;
  }
  return { period, filter, options, pick, setPick, custom, setCustom, wrongOrder: !!filter && pick === 'custom' && custom.from > custom.to };
}

const NAMED: Record<string, PageKey> = {
  today: 'pages.engine.period_today', yesterday: 'pages.engine.period_yesterday',
  year: 'pages.engine.period_year', ytd: 'pages.engine.period_ytd', this_month: 'pages.engine.period_this_month',
  last_month: 'pages.engine.period_last_month', this_quarter: 'pages.engine.period_this_quarter', custom: 'pages.engine.period_custom',
};
const ONE: Record<string, PageKey> = { d: 'pages.engine.lastDay', w: 'pages.engine.lastWeek', m: 'pages.engine.lastMonth', y: 'pages.engine.lastYear' };
const MANY: Record<string, PageKey> = { d: 'pages.engine.lastDays', w: 'pages.engine.lastWeeks', m: 'pages.engine.lastMonths', y: 'pages.engine.lastYears' };

/** How an option of the period reads: «Últimos 30 días», «Este mes», «Personalizado». */
export function rangeLabel(tr: Tr, option: string): string {
  const m = /^(\d+)([dwmy])$/.exec(option);
  if (!m) return NAMED[option] ? tr(NAMED[option]) : option;
  const n = Number(m[1]);
  return n === 1 ? tr(ONE[m[2]!]!) : tr(MANY[m[2]!]!, { n });
}

/** The range filter's fields in the bar: the period, and the two days when they are the person's own. */
export function rangeChoices(r: Range, i: number, tr: Tr): FilterBarItem[] {
  const out: FilterBarItem[] = [{
    id: `range-${i}`, label: r.filter?.label ?? tr('pages.engine.range'), value: r.pick,
    options: r.options.map((o) => ({ value: o, label: rangeLabel(tr, o) })), onChange: r.setPick,
  }];
  if (r.pick !== 'custom') return out;
  return [
    ...out,
    { id: `range-from-${i}`, label: tr('pages.engine.rangeFrom'), value: r.custom.from, type: 'date', onChange: (v) => { if (v) r.setCustom({ ...r.custom, from: v }); } },
    { id: `range-to-${i}`, label: tr('pages.engine.rangeTo'), value: r.custom.to, type: 'date', onChange: (v) => { if (v) r.setCustom({ ...r.custom, to: v }); } },
  ];
}
