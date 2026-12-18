import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { appState, t } from '../store.ts';
import { Sheet } from './sheets.tsx';
import { BarTable } from './bar-table.tsx';
import { ChartFrame, ChartGrid } from './chart-frame.tsx';
import { FilterBar } from './filter-bar.tsx';
import { Indicator, IndicatorRow } from './indicators.tsx';
import { ColumnChart } from './charts/columns.tsx';
import { BarChart } from './charts/bars.tsx';
import { CalendarChart } from './charts/calendar.tsx';
import { FunnelChart } from './charts/funnel.tsx';
import { DonutChart } from './charts/donut.tsx';
import { LineChart, Sparkline } from './charts/lines.tsx';
import { colorClass, type ChartColor } from './charts/scale.ts';
import { DesignChartSeries } from './DesignChartSeries.tsx';

/** The tokens of the charts, named as tokens.css names them (docs/design/pieces.md, «Gráficos»). */
const PALETTE = ['--chart-1', '--chart-2', '--chart-3', '--chart-4', '--chart-5', '--chart-6', '--chart-7', '--chart-8'] as const;
const QUIET = ['--chart-muted', '--chart-grid', '--chart-axis'] as const;
const SIGN = [['--chart-up', 'up'], ['--chart-down', 'down']] as const;
const STEPS = ['--chart-seq-0', '--chart-seq-1', '--chart-seq-2', '--chart-seq-3', '--chart-seq-4'] as const;

/** Sample figures: a shop's year against the last, the same every time the gallery opens. */
const THIS_YEAR = [33_100, 38_200, 45_400, 50_100, 56_700, 58_800, 58_300, 41_100, 44_800, 33_400, 31_700, 14_200];
const LAST_YEAR = [35_200, 32_000, 41_300, 41_200, 44_300, 47_800, 45_600, 37_700, 37_600, 29_600, 27_700, 16_300];
const days = (() => {
  const out: { date: string; value: number | null }[] = [];
  for (let d = Date.UTC(2026, 0, 1), i = 0; d <= Date.UTC(2026, 11, 14); d += 86_400_000, i++) {
    const wd = new Date(d).getUTCDay();
    out.push({ date: new Date(d).toISOString().slice(0, 10), value: wd === 0 ? null : ((i * 37) % 11) * (wd === 6 ? 60 : 180) });
  }
  return out;
})();

/** The pieces of a panel: palette, figures, filters, charts on their sheets and the table with a bar; then the charts of several series. */
export function DesignCharts(): VNode {
  const tr = t.value;
  const lang = appState.value?.lang ?? (document.documentElement.lang || 'es');
  const money = new Intl.NumberFormat(lang, { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
  const compact = new Intl.NumberFormat(lang, { notation: 'compact', maximumFractionDigits: 1 });
  const pct = new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero' });
  const share = new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 0 });
  const months = tr('design.charts.months').split(',');
  const [from, setFrom] = useState('1');
  const [to, setTo] = useState('12');
  const [day, setDay] = useState('2026-12-14');
  const monthOptions = months.map((m, i) => ({ value: String(i + 1), label: m }));
  const clients = tr('design.charts.clients').split(',');
  const growth = [0.507, 0.305, 0.28, 0.116, 0.019, -0.078];
  return (
    <>
      <Sheet title={tr('design.charts.title')} subtitle={tr('design.charts.sub')}>
        <div class="design-stack">
          <div class="design-palette" aria-label={tr('design.charts.paletteLabel')}>
            {PALETTE.map((name, i) => (
              <span key={name} class="design-chart-token">
                <span class={`ds-chart-swatch ${colorClass((i + 1) as ChartColor, 'bg')}`} />
                <code>{name}</code>
              </span>
            ))}
            {QUIET.map((name) => <span key={name} class="design-chart-token"><code>{name}</code></span>)}
            {SIGN.map(([name, sign]) => <span key={name} class="design-chart-token"><span class={`ds-chart-swatch ds-bg-${sign}`} /><code>{name}</code></span>)}
            {STEPS.map((name, i) => <span key={name} class="design-chart-token"><span class={`ds-chart-swatch ds-seq-${i}`} /><code>{name}</code></span>)}
          </div>
          {/* Sparkline alone: the small line of an Indicator, its last month still running. */}
          <div class="design-spark"><Sparkline values={THIS_YEAR} color={1} partialLast /></div>

          <FilterBar
            label={tr('design.charts.filtersLabel')}
            filters={[
              { id: 'from', label: tr('design.charts.from'), value: from, options: monthOptions, onChange: setFrom },
              { id: 'to', label: tr('design.charts.to'), value: to, options: monthOptions, onChange: setTo },
              { id: 'day', label: tr('design.charts.toDay'), value: day, type: 'date', onChange: setDay },
            ]}
            notice={Number(from) > Number(to) ? tr('design.charts.orderNotice') : undefined}
          />

          <IndicatorRow label={tr('design.charts.figuresLabel')}>
            <Indicator label={tr('design.charts.sales')} value={money.format(504_811)} delta={{ text: pct.format(0.162), direction: 'up', good: true }} note={tr('design.charts.vsLastYear')} spark={{ values: THIS_YEAR, color: 1, partialLast: true }} />
            <Indicator label={tr('design.charts.orders')} value="924" delta={{ text: pct.format(0.023), direction: 'up', good: true }} note={tr('design.charts.vsLastYear')} spark={{ values: THIS_YEAR.map((v) => v / 600), color: 1, partialLast: true }} />
            <Indicator label={tr('design.charts.collectDays')} value="38" delta={{ text: pct.format(0.126), direction: 'up', good: false }} note={tr('design.charts.vsLastYear')} />
            <Indicator label={tr('design.charts.share')} value={new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 1 }).format(0.826)} note={tr('design.charts.shareNote')} />
          </IndicatorRow>

          <ChartGrid>
            <ChartFrame
              title={tr('design.charts.byMonth')}
              subtitle={tr('design.charts.byMonthSub')}
              legend={[{ label: '2025', color: 'muted' }, { label: '2026', color: 1 }]}
              table={{ columns: [tr('design.charts.month'), '2025', '2026'], rows: months.map((m, i) => [m, money.format(LAST_YEAR[i]!), money.format(THIS_YEAR[i]!)]) }}
              tableLabels={{ show: tr('design.charts.showTable'), hide: tr('design.charts.showChart') }}
            >
              <ColumnChart
                label={tr('design.charts.byMonth')}
                categories={months}
                series={[{ name: '2025', values: LAST_YEAR, color: 'muted' }, { name: '2026', values: THIS_YEAR, color: 1 }]}
                format={(n) => money.format(n)}
                formatAxis={(n) => compact.format(n)}
                partial={{ index: 11, label: tr('design.charts.running'), short: tr('design.charts.runningShort') }}
              />
            </ChartFrame>
            <IndicatorRow label={tr('design.charts.factsLabel')} class="ds-span-half">
              <Indicator name label={tr('design.charts.bestMonth')} value={tr('design.charts.june')} note={money.format(58_693)} />
              <Indicator name label={tr('design.charts.topClient')} value="Librería Ámbar" note={money.format(91_825)} />
              <Indicator name label={tr('design.charts.rise')} value="Academia Vela" delta={{ text: pct.format(0.305), direction: 'up', good: true }} note={tr('design.charts.vsLastYear')} />
              <Indicator name label={tr('design.charts.fall')} value="Óptica Lumen" delta={{ text: pct.format(-0.078), direction: 'down', good: false }} note={tr('design.charts.vsLastYear')} />
            </IndicatorRow>
            <ChartFrame span="half" title={tr('design.charts.byRegion')}>
              <DonutChart
                label={tr('design.charts.byRegion')}
                items={tr('design.charts.regions').split(',').map((r, i) => ({ label: r, value: [40, 19, 17, 15, 9][i] ?? 0 }))}
                format={(n) => money.format(n * 5000)}
                formatShare={(s) => share.format(s)}
              />
            </ChartFrame>
            <ChartFrame span="half" title={tr('design.charts.perSession')} note={tr('design.charts.perSessionNote')}>
              <LineChart
                label={tr('design.charts.perSession')}
                categories={months}
                series={[{ name: tr('design.charts.perSession'), values: [2.3, 2.6, 2.5, 2.5, 2.6, 2.6, 2.5, 1.9, 2.2, 1.4, 1.7, 1.6], color: 1 }]}
                format={(n) => new Intl.NumberFormat(lang, { style: 'currency', currency: 'EUR' }).format(n)}
                partial={{ index: 11, label: tr('design.charts.running'), short: tr('design.charts.runningShort') }}
                height="sm"
              />
            </ChartFrame>
            <ChartFrame span="half" title={tr('design.charts.growth')} subtitle={tr('design.charts.vsLastYear')}>
              <BarChart label={tr('design.charts.growth')} items={clients.map((c, i) => ({ label: c, value: growth[i] ?? 0 }))} format={(n) => pct.format(n)} color="sign" />
            </ChartFrame>
            <ChartFrame title={tr('design.charts.everyDay')} subtitle={tr('design.charts.everyDaySub')}>
              <CalendarChart
                label={tr('design.charts.everyDay')}
                days={days}
                weekdays={tr('design.charts.weekdays').split(',')}
                months={months}
                less={tr('design.charts.less')}
                more={tr('design.charts.more')}
                format={(n) => money.format(n)}
                formatDate={(iso) => new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`))}
              />
            </ChartFrame>
            <ChartFrame span="half" title={tr('design.charts.funnel')} subtitle={tr('design.charts.funnelSub')}>
              <FunnelChart
                label={tr('design.charts.funnel')}
                steps={tr('design.charts.funnelSteps').split(',').map((label, i) => ({ label, value: [24_333, 9_812, 924][i] ?? 0 }))}
                format={(n) => new Intl.NumberFormat(lang, { useGrouping: 'always' } as unknown as Intl.NumberFormatOptions).format(n)}
                formatRate={(s) => new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 1 }).format(s)}
                rateLabel={tr('design.charts.funnelRate')}
              />
            </ChartFrame>
            <ChartFrame span="half" title={tr('design.charts.best')}>
              <BarTable
                caption={tr('design.charts.best')}
                columns={[{ title: tr('design.charts.client') }, { title: tr('design.charts.sales'), align: 'end' }, { title: tr('design.charts.part'), align: 'end' }]}
                rows={clients.map((c, i) => {
                  const v = 91_825 - i * 11_000;
                  return [c, { text: money.format(v), bar: v / 91_825 }, share.format(v / 504_811)];
                })}
                show={4}
                moreLabel={(n) => tr('design.charts.more_rows', { n })}
              />
            </ChartFrame>
          </ChartGrid>
        </div>
      </Sheet>
      <DesignChartSeries />
    </>
  );
}
