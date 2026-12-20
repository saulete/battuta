import type { VNode } from 'preact';
import { CategoryLabels, FlagMark, PartialMark, ValueGrid } from './axes.tsx';
import { RightGrid, categoryAxis, pilePx, seriesFrame, seriesTip, type RightAxis, type SeriesFrame, type TimeAxis } from './cartesian.tsx';
import type { ChartSeries } from './columns.tsx';
import { marksAcross, marksIn, type ChartMark } from './series-layout.ts';
import { ChartSurface, useActiveMark, useBoxWidth } from './surface.tsx';
import { CHART_HEIGHTS, colorClass, type ChartColor, type ChartHeight } from './scale.ts';

export interface LineChartProps {
  label: string;
  /** The categories in order; with `time`, the keys of their periods («2026-11-15»). */
  categories: readonly string[];
  series: readonly ChartSeries[];
  format: (n: number) => string;
  formatAxis?: (n: number) => string;
  /** The period still running, from this category on: its stretch of line is dashed. */
  partial?: { index: number; label: string; short?: string };
  /** Named places across the categories (a time, a distance): a dashed line and its label above; one outside them is not drawn. */
  marks?: readonly ChartMark[];
  /** A ranking (a position, 1 is best): 1 on top and the axis does not start at zero. */
  inverted?: boolean;
  /** `false` for a value that never comes near zero (a rate, an average): the axis fits the data. */
  zero?: boolean;
  /** A second value axis for the series with `axis: 'right'`. */
  right?: RightAxis;
  /** The categories are periods: their labels in the reader's language, written on round dates. */
  time?: TimeAxis;
  height?: ChartHeight;
  /** For a test to find it or a screen to place it; never to change its size or colour. */
  class?: string;
}

export interface AreaChartProps extends Omit<LineChartProps, 'zero'> {
  /** The main series piled one on another, on the left axis: each band is its share. */
  stacked?: boolean;
  /**
   * Less is better (a position): the smallest on top, and the area standing on the floor below the
   * line, so the best reaches highest. A pile keeps its bands' shares of that height.
   */
  inverted?: boolean;
}

/** Points joined in order: whole stretches solid, a stretch into a gap or a running period dashed. */
function segments(values: readonly (number | null)[], partialFrom: number): { from: number; to: number; dashed: boolean }[] {
  const out: { from: number; to: number; dashed: boolean }[] = [];
  for (let i = 0; i + 1 < values.length; i++) {
    if (values[i] == null || values[i + 1] == null) continue;
    out.push({ from: i, to: i + 1, dashed: i + 1 >= partialFrom });
  }
  return out;
}

/** The runs of a series with no gap: an area is filled under each, never across a missing value. */
function runs(values: readonly (number | null)[]): number[][] {
  const out: number[][] = [];
  let run: number[] = [];
  values.forEach((v, i) => {
    if (v == null) { if (run.length) out.push(run); run = []; } else run.push(i);
  });
  if (run.length) out.push(run);
  return out;
}

/** The filled shapes under the lines: one per run of each series, or the bands of a pile. */
function Areas({ fr, x, stacked, inverted }: { fr: SeriesFrame; x: (i: number) => number; stacked: boolean; inverted: boolean }): VNode {
  const n = Math.max(0, ...fr.mains.map((s) => s.values.length));
  const shapes = fr.mains.map((s, k) => {
    if (stacked) {
      const edges = Array.from({ length: n }, (_, i) => pilePx(fr, k, i, inverted)!);
      const top = edges.map((e, i) => `${x(i)},${e.to}`);
      const bottom = edges.map((e, i) => `${x(i)},${e.from}`).reverse();
      return [<polygon key={`${k}`} points={[...top, ...bottom].join(' ')} class={`ds-chart-area ds-chart-area--piled ${colorClass(s.color, 'fill')}`} />];
    }
    return runs(s.values).filter((r) => r.length > 1).map((r) => {
      const line = r.map((i) => `${x(i)},${fr.y(s.values[i]!, s)}`);
      const base = fr.base(s);
      return <polygon key={`${k}-${r[0]}`} points={[...line, `${x(r[r.length - 1]!)},${base}`, `${x(r[0]!)},${base}`].join(' ')} class={`ds-chart-area ${colorClass(s.color, 'fill')}`} />;
    });
  });
  return <g class="ds-chart-areas">{shapes}</g>;
}

interface Drawn extends LineChartProps { area: boolean; stacked: boolean }

/** Lines over categories, with or without their area: each point a mark the tip walks. */
function SeriesLines({ label, categories, series, format, formatAxis = format, partial, marks, inverted = false, zero, right, time, height = 'md', class: cls, area, stacked }: Drawn): VNode {
  const [boxRef, width] = useBoxWidth();
  const n = categories.length;
  const { active, setActive, onKeyDown } = useActiveMark(n);
  const h = CHART_HEIGHTS[height];
  const fr = seriesFrame({ width, height: h, series, formatAxis, right, topNote: !!partial || marksIn(marks, n).length > 0, stacked, inverted, standing: area, zero: area ? undefined : zero });
  const { plot } = fr;
  const slot = (plot.right - plot.left) / Math.max(1, n);
  const x = (i: number) => plot.left + slot * (i + 0.5);
  /** Where a series' point is: on its axis, or on the top of its band in a pile. */
  const y = (s: ChartSeries, i: number) => {
    const k = stacked && !s.compare ? fr.mains.indexOf(s) : -1;
    return k >= 0 ? pilePx(fr, k, i, inverted)!.to : fr.y(s.values[i]!, s);
  };
  const cats = categoryAxis(categories, time, plot.right - plot.left);
  const tip = active === null ? null : seriesTip(cats.titles[active] ?? '', series, active, format, right, x(active), plot.top);
  const dots = slot >= 14;
  const flags = marksAcross(marks, n, plot.left, slot);
  return (
    <ChartSurface label={[label, ...flags.map((f) => f.label)].join(' · ')} boxRef={boxRef} onKeyDown={onKeyDown} onLeave={() => setActive(null)} tip={tip} width={width} class={cls}>
      <svg width={width} height={h} viewBox={`0 0 ${width} ${h}`} aria-hidden="true" class="ds-chart-svg">
        <ValueGrid axis={fr.left} plot={plot} formatAxis={formatAxis} inverted={inverted} />
        {right ? <RightGrid fr={fr} series={series} right={right} inverted={inverted} /> : null}
        {area ? <Areas fr={fr} x={x} stacked={stacked} inverted={inverted} /> : null}
        {active !== null ? <line x1={x(active)} x2={x(active)} y1={plot.top} y2={plot.bottom} class="ds-chart-cross" /> : null}
        {series.map((s) => (
          <g key={s.name}>
            {segments(s.values, partial && !s.compare ? partial.index : Infinity).map((g) => (
              <line
                key={g.from}
                x1={x(g.from)} y1={y(s, g.from)} x2={x(g.to)} y2={y(s, g.to)}
                class={`ds-chart-line ${colorClass(s.color, 'stroke')}${s.compare ? ' ds-chart-line--compare' : g.dashed ? ' ds-chart-line--dashed' : ''}`}
              />
            ))}
            {s.compare ? null : s.values.map((v, i) => (v == null || (!dots && i !== active) ? null : (
              <circle key={i} cx={x(i)} cy={y(s, i)} r={i === active ? 5 : 4} class={`ds-chart-dot ${colorClass(s.color, 'fill')}`} />
            )))}
          </g>
        ))}
        {partial && partial.index < n ? <PartialMark x={x(partial.index)} plot={plot} label={partial.label} short={partial.short} /> : null}
        {flags.map((f, i) => <FlagMark key={i} x={f.x} plot={plot} label={f.label} />)}
        <CategoryLabels labels={cats.labels} plot={plot} active={active} keep={partial?.index} at={cats.at} />
        {categories.map((_, i) => (
          <rect key={i} x={plot.left + slot * i} y={plot.top} width={slot} height={plot.bottom - plot.top + 24} class="ds-chart-hit" onMouseEnter={() => setActive(i)} />
        ))}
      </svg>
    </ChartSurface>
  );
}

/** Lines over categories (months, days) on a value axis; each point is a mark the tip walks. A comparison is dashed, with no points. */
export function LineChart(props: LineChartProps): VNode {
  return SeriesLines({ ...props, area: false, stacked: false });
}

/**
 * Lines with the area under them, faint so that several read through each other; piled (`stacked`),
 * each series is a band from the one below, and a comparison is the dashed line of the pile's total.
 */
export function AreaChart({ stacked = false, ...props }: AreaChartProps): VNode {
  return SeriesLines({ ...props, area: true, stacked });
}

export interface SparklineProps {
  values: readonly (number | null)[];
  color: ChartColor;
  /** The last stretch is a period still running: dashed in the quiet grey, and left out of the scale (it would dip). */
  partialLast?: boolean;
  /** A ranking: 1 on top. */
  inverted?: boolean;
}

const SPARK_W = 120;
const SPARK_H = 34;

/**
 * The small line under a figure: its shape only, with no axis or numbers (the figure says them), so
 * it is hidden from a screen reader. It stretches to the width it is given.
 */
export function Sparkline({ values, color, partialLast = false, inverted = false }: SparklineProps): VNode | null {
  const scaled = partialLast ? values.slice(0, -1) : values;
  const nums = scaled.filter((v): v is number => v !== null);
  if (values.filter((v) => v !== null).length < 2 || !nums.length) return null;
  const lo = Math.min(...nums);
  const hi = Math.max(...nums);
  // A figure that does not move is a flat line across the middle, never one lying on zero.
  const axis = hi === lo ? { min: lo - 1, max: hi + 1, ticks: [] } : { min: lo, max: hi, ticks: [] };
  const step = SPARK_W / Math.max(1, values.length - 1);
  const y = (v: number) => {
    const t = Math.max(-0.2, Math.min(1.2, (v - axis.min) / (axis.max - axis.min)));
    return inverted ? 3 + t * (SPARK_H - 6) : SPARK_H - 3 - t * (SPARK_H - 6);
  };
  const pts = values.map((v, i) => (v == null ? null : `${i * step},${y(v)}`));
  const solid = (partialLast ? pts.slice(0, -1) : pts).filter(Boolean).join(' ');
  const lastTwo = partialLast ? pts.slice(-2).filter(Boolean) : [];
  const area = `0,${SPARK_H} ${solid} ${(partialLast ? values.length - 2 : values.length - 1) * step},${SPARK_H}`;
  return (
    <svg class="ds-spark" viewBox={`0 0 ${SPARK_W} ${SPARK_H}`} preserveAspectRatio="none" aria-hidden="true">
      <polygon points={area} class={colorClass(color, 'fill')} fill-opacity="0.12" />
      <polyline points={solid} class={`ds-spark-line ${colorClass(color, 'stroke')}`} />
      {lastTwo.length === 2 ? <polyline points={lastTwo.join(' ')} class="ds-spark-line ds-chart-line--dashed ds-stroke-muted" /> : null}
    </svg>
  );
}
