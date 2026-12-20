import type { VNode } from 'preact';
import { appState, t } from '../store.ts';
import { Sheet } from './sheets.tsx';
import { ChartFrame, ChartGrid } from './chart-frame.tsx';
import { ColumnChart } from './charts/columns.tsx';
import { BarChart } from './charts/bars.tsx';
import { AreaChart, LineChart } from './charts/lines.tsx';
import type { ChartSeries } from './charts/columns.tsx';
import { foldSeries, seriesLegend } from './charts/series-legend.ts';
import { periodLabel, timeWords, type TimeGrain, type TimeWords } from './charts/time-axis.ts';
import { nthColor } from './charts/scale.ts';

/** Sample figures, the same every time the gallery opens: a shop's web traffic up to 15 Nov 2026. */
const END = Date.UTC(2026, 10, 15);
const dayKeys = (n: number) => Array.from({ length: n }, (_, i) => new Date(END - (n - 1 - i) * 864e5).toISOString().slice(0, 10));
/** A daily figure with a weekly rhythm and a slow rise: `seed` moves it so two series differ. */
const daily = (n: number, base: number, seed: number) => Array.from({ length: n }, (_, i) => Math.round(base * (1 + i / (n * 3)) * (0.75 + 0.25 * Math.sin((i + seed) * 0.9) + ((i * 7 + seed * 3) % 5) / 20)));
const WEEKS = Array.from({ length: 12 }, (_, i) => `2026-W${String(35 + i).padStart(2, '0')}`);
const MONTHS = Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`);
const QUARTERS = ['2025-Q1', '2025-Q2', '2025-Q3', '2025-Q4', '2026-Q1', '2026-Q2', '2026-Q3', '2026-Q4'];
const HOURS = Array.from({ length: 24 }, (_, h) => `2026-11-14T${String(h).padStart(2, '0')}`);

/** The same numbers as a table: a row per category, a column per series. */
function tableOf(first: string, titles: readonly string[], series: readonly ChartSeries[], fmt: (n: number) => string) {
  return { columns: [first, ...series.map((s) => s.name)], rows: titles.map((c, i) => [c, ...series.map((s) => (s.values[i] == null ? '—' : fmt(s.values[i]!)))]) };
}

/** The charts of several series: shapes, piles, the period before, two axes, less-is-better and periods on the axis. */
export function DesignChartSeries(): VNode {
  const tr = t.value;
  const lang = appState.value?.lang ?? (document.documentElement.lang || 'es');
  const words: TimeWords = timeWords((k) => tr(`pages.chart.${k}`));
  const axisWords = { left: tr('pages.chart.axisLeft'), right: tr('pages.chart.axisRight') };
  const num = new Intl.NumberFormat(lang, { maximumFractionDigits: 0 });
  const n = (v: number) => num.format(v);
  // Two decimals: a tick of 1250 is «1,25 mil», never a rounded «1,3 mil» beside one of 1300.
  const compact = new Intl.NumberFormat(lang, { notation: 'compact', maximumFractionDigits: 2 });
  const ax = (v: number) => compact.format(v);
  const rate = new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 1 });
  const pos = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 });
  const titles = (keys: readonly string[], grain: TimeGrain) => keys.map((k) => periodLabel(k, grain, words, true));
  const labels = { show: tr('design.charts.showTable'), hide: tr('design.charts.showChart') };
  const hint = (title: string) => tr('design.chartSeries.hint', { title });
  const time = (grain: TimeGrain) => ({ grain, words });

  const d30 = dayKeys(30);
  const sessions30: ChartSeries[] = [
    { name: tr('design.chartSeries.sessions'), values: daily(30, 900, 0), color: 1 },
    { name: tr('design.chartSeries.previous'), values: daily(30, 820, 4), color: 1, compare: true },
  ];
  const d90 = dayKeys(90);
  const sales90: ChartSeries[] = [
    { name: tr('design.chartSeries.orders'), values: daily(90, 40, 1), color: 1 },
    { name: tr('design.chartSeries.previous'), values: daily(90, 36, 5), color: 1, compare: true },
  ];
  const channels = tr('design.chartSeries.channels').split(',');
  const byWeek = foldSeries(channels.map((name, k) => ({ name, values: WEEKS.map((_, i) => Math.round((900 / (k + 1.4)) * (1 + ((i * (k + 3)) % 7) / 14))), color: nthColor(k) })), tr('design.chartSeries.others'));
  const devices = tr('design.chartSeries.devices').split(',');
  const byMonth = devices.map((name, k) => ({ name, values: MONTHS.map((_, i) => Math.round([5200, 3100, 700][k]! * (1 + i / 20) * (1 + ((i + k) % 4) / 12))), color: nthColor(k) }));
  const top = channels.slice(0, 5);
  const byChannel: ChartSeries[] = [
    { name: tr('design.chartSeries.sessions'), values: [12_400, 8_100, 5_300, 3_900, 2_200], color: 1 },
    { name: tr('design.chartSeries.views'), values: [31_800, 17_500, 9_200, 7_700, 3_100], color: 2 },
  ];
  const twoAxes: ChartSeries[] = [
    { name: tr('design.chartSeries.sessions'), values: MONTHS.map((_, i) => 21_000 + ((i * 3700) % 9000)), color: 1 },
    { name: tr('design.chartSeries.conversion'), values: MONTHS.map((_, i) => 0.018 + ((i * 7) % 11) / 1000), color: 2, axis: 'right' },
  ];
  const position: ChartSeries[] = [{ name: tr('design.chartSeries.position'), values: [8.4, 7.9, 6.2, 5.1, 4.4, 4.8, 3.9, 3.1, 2.6, 2.9, 2.2, 1.8], color: 1 }];
  const pages = tr('design.chartSeries.pages').split(',');
  const regions = tr('design.charts.regions').split(',');
  const byRegion: ChartSeries[] = [
    { name: '2025', values: [41, 22, 18, 12, 8], color: 1 },
    { name: '2026', values: [48, 19, 21, 15, 10], color: 2 },
  ];
  const piledRegion: ChartSeries[] = [
    { name: tr('design.chartSeries.newClients'), values: [18, 7, 9, 5, 4], color: 1 },
    { name: tr('design.chartSeries.returning'), values: [30, 12, 12, 10, 6], color: 2 },
    { name: tr('design.chartSeries.previous'), values: [41, 22, 18, 12, 8], color: 1, compare: true },
  ];
  const quarters: ChartSeries[] = [{ name: tr('design.chartSeries.orders'), values: [610, 720, 680, 905, 700, 810, 790, 980], color: 3 }];
  const hours: ChartSeries[] = [{ name: tr('design.chartSeries.sessions'), values: HOURS.map((_, h) => Math.round(40 + 260 * Math.max(0, Math.sin(((h - 6) / 18) * Math.PI)))), color: 4 }];
  const cat = tr('design.chartSeries.category');
  return (
    <Sheet title={tr('design.chartSeries.title')} subtitle={tr('design.chartSeries.sub')}>
      <ChartGrid>
        <ChartFrame title={tr('design.chartSeries.area30')} subtitle={tr('design.chartSeries.area30Sub')} legend={seriesLegend(sessions30, 'area')} table={tableOf(tr('design.chartSeries.day'), titles(d30, 'day'), sessions30, n)} tableLabels={labels}>
          <AreaChart label={hint(tr('design.chartSeries.area30'))} categories={d30} series={sessions30} format={n} formatAxis={ax} time={time('day')} />
        </ChartFrame>
        <ChartFrame title={tr('design.chartSeries.days90')} subtitle={tr('design.chartSeries.days90Sub')} legend={seriesLegend(sales90, 'columns')} table={tableOf(tr('design.chartSeries.day'), titles(d90, 'day'), sales90, n)} tableLabels={labels}>
          <ColumnChart label={hint(tr('design.chartSeries.days90'))} categories={d90} series={sales90} format={n} time={time('day')} height="sm" />
        </ChartFrame>
        <ChartFrame span="half" title={tr('design.chartSeries.stackedWeeks')} subtitle={tr('design.chartSeries.stackedWeeksSub')} legend={seriesLegend(byWeek, 'columns')} table={tableOf(tr('design.chartSeries.week'), titles(WEEKS, 'week'), byWeek, n)} tableLabels={labels}>
          <ColumnChart label={hint(tr('design.chartSeries.stackedWeeks'))} categories={WEEKS} series={byWeek} format={n} formatAxis={ax} stacked time={time('week')} />
        </ChartFrame>
        <ChartFrame span="half" title={tr('design.chartSeries.stackedArea')} legend={seriesLegend(byMonth, 'area')} table={tableOf(tr('design.charts.month'), titles(MONTHS, 'month'), byMonth, n)} tableLabels={labels}>
          <AreaChart label={hint(tr('design.chartSeries.stackedArea'))} categories={MONTHS} series={byMonth} format={n} formatAxis={ax} stacked time={time('month')} />
        </ChartFrame>
        <ChartFrame span="half" title={tr('design.chartSeries.byChannel')} subtitle={tr('design.chartSeries.byChannelSub')} legend={seriesLegend(byChannel, 'columns')} table={tableOf(tr('design.chartSeries.channel'), top, byChannel, n)} tableLabels={labels}>
          <ColumnChart label={hint(tr('design.chartSeries.byChannel'))} categories={top} series={byChannel} format={n} formatAxis={ax} />
        </ChartFrame>
        <ChartFrame span="half" title={tr('design.chartSeries.twoAxes')} subtitle={tr('design.chartSeries.twoAxesSub')} legend={seriesLegend(twoAxes, 'lines', axisWords)} table={{ columns: [tr('design.charts.month'), ...twoAxes.map((s) => s.name)], rows: titles(MONTHS, 'month').map((m, i) => [m, n(twoAxes[0]!.values[i]!), rate.format(twoAxes[1]!.values[i]!)]) }} tableLabels={labels}>
          <LineChart label={hint(tr('design.chartSeries.twoAxes'))} categories={MONTHS} series={twoAxes} format={n} formatAxis={ax} right={{ format: (v) => rate.format(v) }} time={time('month')} />
        </ChartFrame>
        <ChartFrame span="half" title={tr('design.chartSeries.inverted')} subtitle={tr('design.chartSeries.invertedSub')} note={tr('design.chartSeries.invertedNote')} table={tableOf(tr('design.charts.month'), titles(MONTHS, 'month'), position, (v) => pos.format(v))} tableLabels={labels}>
          <ColumnChart label={hint(tr('design.chartSeries.inverted'))} categories={MONTHS} series={position} format={(v) => pos.format(v)} inverted time={time('month')} height="sm" />
        </ChartFrame>
        <ChartFrame span="half" title={tr('design.chartSeries.invertedBars')} note={tr('design.chartSeries.invertedBarsNote')} table={{ columns: [tr('design.chartSeries.page'), tr('design.chartSeries.position')], rows: pages.map((p, i) => [p, pos.format([1.4, 2.8, 4.1, 6.5, 9.2][i]!)]) }} tableLabels={labels}>
          <BarChart label={hint(tr('design.chartSeries.invertedBars'))} items={pages.map((p, i) => ({ label: p, value: [1.4, 2.8, 4.1, 6.5, 9.2][i]! }))} format={(v) => pos.format(v)} inverted />
        </ChartFrame>
        <ChartFrame span="half" title={tr('design.chartSeries.groupedBars')} legend={seriesLegend(byRegion, 'bars')} table={tableOf(cat, regions, byRegion, n)} tableLabels={labels}>
          <BarChart label={hint(tr('design.chartSeries.groupedBars'))} categories={regions} series={byRegion} format={n} />
        </ChartFrame>
        <ChartFrame span="half" title={tr('design.chartSeries.stackedBars')} subtitle={tr('design.chartSeries.stackedBarsSub')} legend={seriesLegend(piledRegion, 'bars')} table={tableOf(cat, regions, piledRegion, n)} tableLabels={labels}>
          <BarChart label={hint(tr('design.chartSeries.stackedBars'))} categories={regions} series={piledRegion} format={n} stacked />
        </ChartFrame>
        <ChartFrame span="half" title={tr('design.chartSeries.quarters')} table={tableOf(tr('design.chartSeries.quarter'), titles(QUARTERS, 'quarter'), quarters, n)} tableLabels={labels}>
          <ColumnChart label={hint(tr('design.chartSeries.quarters'))} categories={QUARTERS} series={quarters} format={n} time={time('quarter')} height="sm" marks={[{ at: 2.5, label: tr('design.chartSeries.newSite') }]} />
        </ChartFrame>
        <ChartFrame span="half" title={tr('design.chartSeries.hours')} table={tableOf(tr('design.chartSeries.hour'), titles(HOURS, 'hour'), hours, n)} tableLabels={labels}>
          <LineChart label={hint(tr('design.chartSeries.hours'))} categories={HOURS} series={hours} format={n} time={time('hour')} height="sm" marks={[{ at: 12 + 28 / 60, label: '12:28' }]} />
        </ChartFrame>
      </ChartGrid>
    </Sheet>
  );
}
