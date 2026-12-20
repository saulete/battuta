import { useId } from 'preact/hooks';
import type { VNode } from 'preact';
import { CategoryLabels, FlagMark, Hatch, PartialMark, ValueGrid } from './axes.tsx';
import { RightGrid, categoryAxis, outerPart, pilePx, seriesFrame, seriesTip, type RightAxis, type SeriesFrame, type TimeAxis } from './cartesian.tsx';
import { columnGeometry, marksAcross, marksIn, type ChartMark } from './series-layout.ts';
import { MARKS_MAX } from './series-legend.ts';
import { ChartSurface, useActiveMark, useBoxWidth } from './surface.tsx';
import { CHART_HEIGHTS, barPath, colorClass, type ChartColor, type ChartHeight } from './scale.ts';

export interface ChartSeries {
  name: string;
  values: readonly (number | null)[];
  color: ChartColor;
  /** The value axis it is read on; `right` needs the chart's `right` (how that axis is written). Left if not said. */
  axis?: 'left' | 'right';
  /**
   * The same measure over the period before, aligned position by position with the main one (day 1
   * with day 1), in the hue of the series it compares: a dashed line, or a mark across its column.
   */
  compare?: boolean;
}

export interface ColumnChartProps {
  /** What it shows and how to walk it, for a screen reader. */
  label: string;
  /** The categories in order; with `time`, the keys of their periods («2026-11-15»). */
  categories: readonly string[];
  /** One or more series side by side in each category (this year and last, for example). */
  series: readonly ChartSeries[];
  /** A value in the tip («58.410 €») and on the axis, shorter («60 mil €»). */
  format: (n: number) => string;
  formatAxis?: (n: number) => string;
  /** The period still running, from this category on: hatched, with its note («dic.: en curso»). */
  partial?: { index: number; label: string; short?: string };
  /** Named places across the categories (a time, a distance): a dashed line and its label above; one outside them is not drawn. */
  marks?: readonly ChartMark[];
  /** The main series piled in one column per category, read on the left axis; a comparison is the pile's total. */
  stacked?: boolean;
  /**
   * Less is better (a position, 1 the best): the smallest on top and the columns standing on the
   * floor, so the best is the tallest. A pile keeps its parts' shares of that height.
   */
  inverted?: boolean;
  /** A second value axis for the series with `axis: 'right'`. */
  right?: RightAxis;
  /** The categories are periods: their labels in the reader's language, written on round dates. */
  time?: TimeAxis;
  height?: ChartHeight;
  /** For a test to find it or a screen to place it; never to change its size or colour. */
  class?: string;
}

/** Where each comparison's mark goes: across the column of the series it compares, or the whole group. */
function compareMarks(fr: SeriesFrame, compares: readonly ChartSeries[], stacked: boolean): { s: ChartSeries; k: number | null }[] {
  return compares.flatMap((s): { s: ChartSeries; k: number | null }[] => {
    if (stacked) return [{ s, k: null }];
    const k = fr.mains.findIndex((m) => m.color === s.color && (m.axis ?? 'left') === (s.axis ?? 'left'));
    // With no column of its own (its series went into «Otros»), a mark across the group would lie.
    return k < 0 ? [] : [{ s, k }];
  });
}



/**
 * Columns by category, standing on a value axis that starts at zero: one per series side by side, or
 * piled. A comparison is a short line across its column, on a halo of the sheet so it shows over a
 * column of its own hue, or a dashed line through the columns when they are many; with two axes,
 * each side is drawn in the hue of its series.
 */
export function ColumnChart({ label, categories, series, format, formatAxis = format, partial, marks, stacked = false, inverted = false, right, time, height = 'md', class: cls }: ColumnChartProps): VNode {
  const [boxRef, width] = useBoxWidth();
  const uid = useId();
  const n = categories.length;
  const { active, setActive, onKeyDown } = useActiveMark(n);
  const h = CHART_HEIGHTS[height];
  const fr = seriesFrame({ width, height: h, series, formatAxis, right, topNote: !!partial || marksIn(marks, n).length > 0, stacked, inverted, standing: true });
  const { plot, mains } = fr;
  const compares = series.filter((s) => s.compare);
  const slot = (plot.right - plot.left) / Math.max(1, n);
  const { bar, gap, used } = columnGeometry(slot, stacked ? 1 : mains.length);
  const x = (i: number, k: number) => plot.left + slot * i + (slot - used) / 2 + k * (bar + gap);
  const isPartial = (i: number) => !!partial && i >= partial.index;
  const cats = categoryAxis(categories, time, plot.right - plot.left);
  const tip = active === null ? null : seriesTip(cats.titles[active] ?? '', series, active, format, right, plot.left + slot * (active + 0.5), plot.top);
  const markClass = (s: ChartSeries, i: number, piled: boolean) => (isPartial(i) ? 'ds-chart-mark ds-chart-mark--partial' : `ds-chart-mark ${colorClass(s.color, 'fill')}`) + (piled ? ' ds-chart-mark--piled' : '');
  const hatches = [...mains, ...compares.filter((c) => !mains.some((m) => m.color === c.color))];
  const flags = marksAcross(marks, n, plot.left, slot);
  return (
    <ChartSurface label={[label, ...flags.map((f) => f.label)].join(' · ')} boxRef={boxRef} onKeyDown={onKeyDown} onLeave={() => setActive(null)} tip={tip} width={width} class={cls}>
      <svg width={width} height={h} viewBox={`0 0 ${width} ${h}`} aria-hidden="true" class="ds-chart-svg">
        <defs>{hatches.map((s) => <Hatch key={s.name} id={`${uid}-h${s.color}`} color={String(s.color)} />)}</defs>
        <ValueGrid axis={fr.left} plot={plot} formatAxis={formatAxis} inverted={inverted} />
        {right ? <RightGrid fr={fr} series={series} right={right} inverted={inverted} /> : null}
        {active !== null ? <rect x={plot.left + slot * active} y={plot.top} width={slot} height={plot.bottom - plot.top} class="ds-chart-band" /> : null}
        {categories.map((_, i) => mains.map((s, k) => {
          const v = s.values[i];
          if (v == null) return null;
          const fill = isPartial(i) ? `url(#${uid}-h${s.color})` : undefined;
          if (stacked) {
            const px = pilePx(fr, k, i, inverted);
            if (!px || px.from === px.to) return null;
            const round = k === outerPart(fr.parts!, i, px.to <= px.from) ? 4 : 0;
            return <path key={`${i}-${k}`} d={barPath(x(i, 0), bar, px.from, px.to, true, round)} class={markClass(s, i, true)} fill={fill} />;
          }
          return <path key={`${i}-${k}`} d={barPath(x(i, k), bar, fr.base(s), fr.y(v, s))} class={markClass(s, i, false)} fill={fill} />;
        }))}
        {compareMarks(fr, compares, stacked).map(({ s, k }) => (n > MARKS_MAX ? (
          // Through the middle of its columns, a stretch between each two values it has.
          categories.slice(1).map((_, j) => {
            const [a, b] = [s.values[j], s.values[j + 1]];
            if (a == null || b == null) return null;
            const mid = (i: number) => (k === null ? x(i, 0) + used / 2 : x(i, k) + bar / 2);
            const at = { x1: mid(j), y1: fr.y(a, s), x2: mid(j + 1), y2: fr.y(b, s) };
            return (
              <g key={`c${s.name}-${j}`}>
                <line {...at} class="ds-chart-compare-halo" />
                <line {...at} class={`ds-chart-line ds-chart-line--compare ${colorClass(s.color, 'stroke')}`} />
              </g>
            );
          })
        ) : categories.map((_, i) => {
          const v = s.values[i];
          if (v == null) return null;
          const [from, w] = k === null ? [x(i, 0), used] : [x(i, k), bar];
          // Past the column's edges when there is room, so it reads as a mark and not as the column's top.
          const out = w >= 6 ? 2 : 0;
          const y = fr.y(v, s);
          return (
            <g key={`c${s.name}-${i}`} class="ds-chart-compare">
              <line x1={from - out} x2={from + w + out} y1={y} y2={y} class="ds-chart-compare-halo" />
              <line x1={from - out} x2={from + w + out} y1={y} y2={y} class={`ds-chart-compare-mark ${colorClass(s.color, 'stroke')}`} />
            </g>
          );
        })))}
        {partial && partial.index < n ? <PartialMark x={plot.left + slot * partial.index} plot={plot} label={partial.label} short={partial.short} /> : null}
        {flags.map((f, i) => <FlagMark key={i} x={f.x} plot={plot} label={f.label} />)}
        <CategoryLabels labels={cats.labels} plot={plot} active={active} keep={partial?.index} at={cats.at} />
        {categories.map((_, i) => (
          <rect key={i} x={plot.left + slot * i} y={plot.top} width={slot} height={plot.bottom - plot.top + 24} class="ds-chart-hit" onMouseEnter={() => setActive(i)} />
        ))}
      </svg>
    </ChartSurface>
  );
}
