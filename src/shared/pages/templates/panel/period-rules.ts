import { Checker, isObj, join, type Obj } from '../../check.ts';
import { realDay } from '../../sources/index.ts';
import { AMOUNT, ISO_DAY, NAMED_PERIODS, PERIOD_ENDS } from './period.ts';

/**
 * The checks of a period (the recipe's, a block's) and of the filter that lets the person choose
 * it (`range`): each wrong value says which field, what was written and what may be.
 */

const PERIOD_FORMS = `${NAMED_PERIODS.join(', ')}, { last: "30d", to?: ${PERIOD_ENDS.join('|')} }, { from: "2026-01-01", to: "2026-03-31" }`;
const AMOUNTS = '7d, 30d, 90d, 12w, 6m, 1y';
/** What the person may choose in a `range` filter: a stretch up to the last day, a named period, or two dates of their own. */
export const RANGE_CHOICES = 'custom';
export const DEFAULT_RANGE = { options: ['today', 'yesterday', '7d', '30d', '90d', 'this_month', 'last_month', 'ytd', 'custom'], default: '30d' } as const;

const isDay = (v: unknown): v is string => typeof v === 'string' && ISO_DAY.test(v) && realDay(Number(v.slice(0, 4)), Number(v.slice(5, 7)), Number(v.slice(8, 10)));

/** A period at `at` (the field is `period`), when present. */
export function checkPeriod(c: Checker, v: unknown, at: string, block?: string): boolean {
  if (v === undefined) return false;
  if (typeof v === 'string') {
    if ((NAMED_PERIODS as readonly string[]).includes(v)) return true;
    c.warn(at, 'bad-value', { field: 'period', value: v, allowed: PERIOD_FORMS }, block);
    return false;
  }
  if (!isObj(v) || (v.last === undefined && v.from === undefined)) {
    c.warn(at, 'bad-value', { field: 'period', value: JSON.stringify(v) ?? String(v), allowed: PERIOD_FORMS }, block);
    return false;
  }
  if (v.last !== undefined) {
    if (!c.shape(v, at, ['last', 'to'], ['last'], block)) return false;
    let ok = true;
    if (typeof v.last !== 'string' || !AMOUNT.test(v.last)) { c.warn(join(at, 'last'), 'bad-value', { field: 'last', value: String(v.last), allowed: AMOUNTS }, block); ok = false; }
    if (v.to !== undefined && !c.oneOf(v, 'to', PERIOD_ENDS, at, block)) ok = false;
    return ok;
  }
  if (!c.shape(v, at, ['from', 'to'], ['from', 'to'], block)) return false;
  let ok = true;
  for (const k of ['from', 'to'] as const) {
    if (v[k] !== undefined && !isDay(v[k])) { c.warn(join(at, k), 'bad-value', { field: k, value: String(v[k]), allowed: 'a date as 2026-01-31' }, block); ok = false; }
  }
  if (ok && isDay(v.from) && isDay(v.to) && v.from > v.to) { c.warn(at, 'period-order', { from: v.from, to: v.to }, block); ok = false; }
  return ok;
}

/** One of a `range` filter's options: `30d`, a named period, or `custom`. */
export const isRangeOption = (v: unknown): v is string =>
  typeof v === 'string' && (AMOUNT.test(v) || (NAMED_PERIODS as readonly string[]).includes(v) || v === RANGE_CHOICES);

/** A `range` filter: its options and which one it opens with. */
export function checkRange(c: Checker, f: Obj, at: string): void {
  if (!c.shape(f, at, ['type', 'label', 'options', 'default'], ['type'])) return;
  c.text(f, 'label', at);
  const allowed = `${AMOUNTS}, ${NAMED_PERIODS.join(', ')}, ${RANGE_CHOICES}`;
  let options: readonly string[] = DEFAULT_RANGE.options;
  if (c.list(f, 'options', at)) {
    const list = f.options as unknown[];
    if (list.length < 1 || list.length > 12) c.warn(join(at, 'options'), 'bad-value', { field: 'options', value: String(list.length), allowed: '1–12' });
    list.forEach((o, i) => { if (!isRangeOption(o)) c.warn(`${join(at, 'options')}[${i}]`, 'bad-value', { field: 'options', value: String(o), allowed }); });
    options = list.filter(isRangeOption);
  }
  if (f.default !== undefined && (typeof f.default !== 'string' || !options.includes(f.default))) {
    c.warn(join(at, 'default'), 'bad-value', { field: 'default', value: String(f.default), allowed: options.join(', ') });
  }
}
