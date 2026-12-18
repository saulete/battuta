import type { VNode } from 'preact';
import { BarChart, CalendarChart, ChartFrame, ColumnChart, DonutChart, EmptyNotice, LineChart, seriesLegend, type ChartSeries } from '../../../design/primitives.tsx';
import { AGE_BUCKETS, change, compareOf, comparedBy, isCross, kindFor, type ChartBlock, type Compared } from '../../../../../src/shared/pages/templates/panel/index.ts';
import { chartData, scoped, sortGroups, type ChartData } from '../../../../../src/shared/pages/templates/panel/chart-data.ts';
import { axisOf, categoryHead, filterNames, formatOf, keyLabel, partialOf, periodOf, rangeText, shown, zoneNote, type ChartAxis, type PanelCtx } from './context.ts';
import type { PageKey } from '../../i18n.ts';
import { SeriesChart } from './series-chart.tsx';

/**
 * A chart of a panel: its measure grouped by stretches of time, a profile, a column or how late a
 * date is, over its period, against the year before or the days before when it says so; several
 * series, a split, an area or a pile go to the chart of series. Sources
 * whose days are counted in different zones are crossed by their own dates, and the chart says so.
 */

interface Series { axis: ChartAxis; now: (number | null)[]; before: (number | null)[] | null; partial?: ReturnType<typeof partialOf>; data: ChartData }

function series(b: ChartBlock, c: PanelCtx, cmp: Compared | null): Series {
  const d = chartData(c.q, b.form === 'donut' ? { ...b, others: false } : b, b.measure, c.chosen, c.tab, cmp);
  const last = periodOf(c, b.measure)?.last ?? null;
  return { axis: axisOf(c, d, b.buckets ?? [...AGE_BUCKETS]), now: d.now, before: d.before, partial: partialOf(c, d, last), data: d };
}

const SAME_DAYS: Record<string, PageKey> = {
  week: 'pages.engine.sameDays_week', month: 'pages.engine.sameDays_month', quarter: 'pages.engine.sameDays_quarter', year: 'pages.engine.sameDays_year',
};

/** The notes under a chart: its own, how the zones of its sources count their days, and a stretch compared with as many days. */
function notes(b: ChartBlock, c: PanelCtx, measures: ChartBlock['measure'][], sameDays = false, cmp: Compared | null = null): string | undefined {
  const timed = b.by !== 'column' && b.by !== 'age';
  const same = sameDays && SAME_DAYS[b.by] ? c.tr(SAME_DAYS[b.by]!) : undefined;
  // «previous» over the year by months: the year before, said so.
  const year = cmp?.kind === 'previous' && kindFor(measures[0]?.period ?? c.chosen.period, 'previous') === 'year' ? c.tr('pages.engine.previousYear') : undefined;
  return [b.note, timed ? zoneNote(c, measures) : undefined, same, year].filter(Boolean).join(' ') || undefined;
}

const frameOf = (b: ChartBlock, c: PanelCtx, note: string | undefined) =>
  ({ title: b.title, subtitle: b.subtitle, note, span: b.span ?? 'wide', tableLabels: { show: c.tr('pages.engine.showTable'), hide: c.tr('pages.engine.showChart') } }) as const;

/** The names of what a chart compares: the two years, or the days of each period when it is the days before. */
function names(b: ChartBlock, c: PanelCtx, cmp: Compared | null): { now: string; before: string } {
  const now = c.q.windowOf(b.measure, c.chosen, 'current', c.tab);
  const before = c.q.windowOf(b.measure, c.chosen, 'previous', c.tab);
  if (cmp && kindFor(b.measure.period ?? c.chosen.period, cmp.kind) === 'previous' && now && before) return { now: rangeText(c, now), before: rangeText(c, before) };
  return { now: (now?.to ?? '').slice(0, 4), before: String(Number((before?.to ?? '0001').slice(0, 4))) };
}

export function ChartBlockView({ b, c: outer }: { b: ChartBlock; c: PanelCtx }): VNode {
  const cmp = b.form === 'donut' || b.form === 'calendar' ? null : compareOf(b.compare, undefined, outer.compare);
  const c = { ...outer, chosen: comparedBy(scoped(outer.chosen, b.period), cmp) };
  // Several series, a split, an area or a pile: the chart of series.
  if (Array.isArray(b.series) || b.split || b.form === 'area' || b.stacked) {
    const measures = Array.isArray(b.series) ? b.series.map((x) => x.measure) : [b.measure];
    return <SeriesChart b={b} c={c} cmp={cmp} notes={(same, compared) => notes(b, c, measures, same, compared)} />;
  }
  const tr = c.tr;
  const label = tr('pages.engine.chartHint', { title: b.title });
  const format = formatOf(b.measure, b.format);
  const bent = isCross(b.measure) ? c.q.oneSided(b.measure, c.chosen, c.tab) : [];
  if (bent.length) return <ChartFrame {...frameOf(b, c, notes(b, c, [b.measure]))}><EmptyNotice status>{tr('pages.engine.crossBent', { filters: filterNames(c, bent) })}</EmptyNotice></ChartFrame>;
  const s = series(b, c, cmp);
  const frame = frameOf(b, c, notes(b, c, [b.measure], !!s.before && !!s.data.sameDays, s.before ? cmp : null));
  if (!s.now.some((v) => v !== null)) return <ChartFrame {...frame}><EmptyNotice status>{tr('pages.engine.noData')}</EmptyNotice></ChartFrame>;
  const named = names(b, c, cmp);
  const partial = s.partial;
  const fmt = (n: number) => c.fmt.value(n, format);
  const axis = (n: number) => c.fmt.axis(n, format);
  const cats = s.axis.categories;
  const changes = b.form === 'bars' && s.before ? s.now.map((v, i) => change(v, s.before![i] ?? null)) : null;
  const table = {
    columns: [categoryHead(c, b.by), ...(s.before && !changes ? [named.before] : []), s.before ? named.now : b.title, ...(changes ? [tr('pages.engine.change')] : [])],
    rows: s.axis.labels.map((cat, i) => [
      cat,
      ...(s.before && !changes ? [shown(c, s.before[i] ?? null, format)] : []),
      shown(c, s.now[i] ?? null, format),
      ...(changes ? [changes[i] === null ? tr('pages.engine.noValue') : c.fmt.change(changes[i]!)] : []),
    ]),
  };
  // A comparison said by its kind draws the period before in the hue of the figures, dashed or as a mark; a `true` alone, in grey as always.
  const said = !!cmp?.said && (b.form === 'columns' || b.form === 'lines');
  const two: ChartSeries[] = !s.before || changes ? [{ name: b.title, values: s.now, color: 1 }]
    : said ? [{ name: named.now, values: s.now, color: 1 }, { name: named.before, values: s.before, color: 1, compare: true }]
      : [{ name: named.before, values: s.before, color: 'muted' }, { name: named.now, values: s.now, color: 1 }];
  const legend = two.length < 2 ? undefined : said ? seriesLegend(two, b.form as 'columns' | 'lines') : two.map((x) => ({ label: x.name, color: x.color }));
  const time = s.axis.time;
  let drawing: VNode;
  if (b.form === 'columns') drawing = <ColumnChart label={label} categories={cats} series={two} format={fmt} formatAxis={axis} partial={partial} inverted={b.inverted} time={time} />;
  else if (b.form === 'lines') drawing = <LineChart label={label} categories={cats} series={two} format={fmt} formatAxis={axis} partial={partial} inverted={b.inverted} zero={b.inverted ? false : format === 'percent' ? true : undefined} time={time} />;
  else if (b.form === 'bars') {
    drawing = changes
      ? <BarChart label={label} items={s.axis.labels.map((cat, i) => ({ label: cat, value: changes[i] ?? 0 })).filter((_, i) => changes[i] !== null).sort((x, y) => y.value - x.value)} format={(n) => c.fmt.change(n)} color="sign" />
      : <BarChart label={label} items={s.axis.labels.map((cat, i) => ({ label: cat, value: s.now[i] ?? 0 }))} format={fmt} inverted={b.inverted} />;
  } else if (b.form === 'donut') {
    // A ring keeps seven pieces at most, in the order asked, and the rest of them as «Others».
    const all = sortGroups(c.q.groups(b.measure, b.column!, c.chosen, 'current', c.tab), b.sort);
    const k = Math.min(7, b.limit ?? 12);
    const top = all.slice(0, k).map((g) => ({ label: keyLabel(c, g.key), value: g.value }));
    const rest = all.slice(k).reduce((t, g) => t + g.value, 0);
    drawing = <DonutChart label={label} items={rest > 0 ? [...top, { label: tr('pages.engine.others'), value: rest, color: 'muted' }] : top} format={fmt} formatShare={(x) => c.fmt.share(x)} />;
  } else {
    const days = c.q.byDay(b.measure, c.chosen, c.tab);
    drawing = (
      <CalendarChart
        label={label} days={days} weekdays={c.words.weekdays} months={c.words.months} less={tr('pages.engine.less')} more={tr('pages.engine.more')} format={fmt}
        formatDate={(iso) => `${Number(iso.slice(8))} ${c.words.months[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`}
      />
    );
  }
  return <ChartFrame {...frame} legend={legend} table={table}>{drawing}</ChartFrame>;
}
