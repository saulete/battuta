import type { VNode } from 'preact';
import { plotFor, type Plot } from './axes.tsx';
import type { ChartSeries } from './columns.tsx';
import { alignedAxis, bestFirstAxis, floorAxis, pairedAxes, stack, stackExtent, type Part } from './series-layout.ts';
import { niceAxis, place, textWidth, colorClass, type Axis, type ChartColor } from './scale.ts';
import { periodLabel, periodTicks, type TimeGrain, type TimeWords } from './time-axis.ts';
import type { TipLine } from './surface.tsx';
import './series.css';

/**
 * What the charts over categories share (columns, lines, areas): their value axes, left and right,
 * where each series is read, how a stack is piled, the labels under the plot when the categories are
 * periods, and the tip of a category.
 */

/** The second value axis, on the right: how its series' values are written in the tip and on it. */
export interface RightAxis {
  format: (n: number) => string;
  formatAxis?: (n: number) => string;
}

/** Categories that are periods: their keys («2026-11-15», «2026-W46»…), their grain and their words. */
export interface TimeAxis {
  grain: TimeGrain;
  words: TimeWords;
}

export interface FrameInput {
  width: number;
  height: number;
  series: readonly ChartSeries[];
  formatAxis: (n: number) => string;
  right?: RightAxis;
  topNote: boolean;
  /** Its main series piled one on another, on the left axis. */
  stacked?: boolean;
  /** Less is better (a position): the smallest on top. */
  inverted?: boolean;
  /** Its marks stand on the floor (columns, areas): an inverted axis keeps a step under the worst. */
  standing?: boolean;
  zero?: boolean;
}

export interface SeriesFrame {
  plot: Plot;
  left: Axis;
  right: Axis | null;
  /** Where a value of this series falls, on its axis. */
  y: (v: number, s: ChartSeries) => number;
  /** Where the marks of this series stand: zero, or the bottom when less is better. */
  base: (s: ChartSeries) => number;
  /** The main series and their piled parts, when stacked. */
  mains: ChartSeries[];
  parts: Part[][] | null;
}

const numbers = (series: readonly ChartSeries[]) => series.flatMap((s) => s.values.filter((v): v is number => v !== null));

/** The axes and the plot of a chart of series: the left axis for its series, the right for the rest. */
export function seriesFrame(f: FrameInput): SeriesFrame {
  const mains = f.series.filter((s) => !s.compare);
  const onRight = f.right ? f.series.filter((s) => s.axis === 'right' && !(f.stacked && !s.compare)) : [];
  const onLeft = f.series.filter((s) => !onRight.includes(s));
  const parts = f.stacked ? stack(mains.map((s) => s.values)) : null;
  // A pile reaches its parts' ends (an inverted one, its total); a comparison of a pile is a total, read on the same axis.
  const compared = numbers(onLeft.filter((s) => s.compare));
  const leftValues = !parts ? numbers(onLeft) : f.inverted ? [...totals(parts), ...compared] : [...stackExtent(parts), ...compared];
  const zero = f.zero ?? !f.inverted;
  // Two axes share their rules, and their zero when either has a negative.
  const paired = onRight.length && !(f.inverted && f.standing) ? pairedAxes(leftValues, numbers(onRight), zero) : null;
  const left = paired ? paired.left : f.inverted && f.standing ? floorAxis(leftValues) : f.inverted && !zero ? bestFirstAxis(leftValues) : niceAxis(leftValues, 5, zero);
  const right = paired ? paired.right : onRight.length ? alignedAxis(numbers(onRight), left.ticks.length - 1, zero) : null;
  let plot = plotFor(f.width, f.height, left, f.formatAxis, f.topNote);
  if (right && f.right) {
    const fmt = f.right.formatAxis ?? f.right.format;
    const widest = Math.max(...right.ticks.map((t) => textWidth(fmt(t))));
    plot = { ...plot, right: f.width - Math.ceil(widest) - 10 };
  }
  const axisOf = (s: ChartSeries) => (right && onRight.includes(s) ? right : left);
  const y = (v: number, s: ChartSeries) => (f.inverted ? place(v, axisOf(s), plot.top, plot.bottom) : place(v, axisOf(s), plot.bottom, plot.top));
  const base = (s: ChartSeries) => (f.inverted ? plot.bottom : Math.max(plot.top, Math.min(plot.bottom, y(0, s))));
  return { plot, left, right, y, base, mains, parts };
}

/** Each pile's total of what rises: what an inverted pile is measured by. */
function totals(parts: readonly (readonly Part[])[]): number[] {
  const n = parts[0]?.length ?? 0;
  return Array.from({ length: n }, (_, i) => parts.reduce((t, row) => t + Math.max(0, row[i]!.to - row[i]!.from), 0));
}

/**
 * Where a part of a pile is drawn, in px: upright, as it reads on the axis. When less is better,
 * the pile stands on the floor as tall as its total reads on the inverted axis, and its parts share
 * that height as they share the total: the composition stays, never a pile hanging from the top.
 */
export function pilePx(fr: SeriesFrame, k: number, i: number, inverted: boolean): { from: number; to: number } | null {
  const p = fr.parts?.[k]?.[i];
  const s = fr.mains[k];
  if (!p || !s) return null;
  if (!inverted) return { from: fr.y(p.from, s), to: fr.y(p.to, s) };
  const total = fr.parts!.reduce((t, row) => t + Math.max(0, row[i]!.to - row[i]!.from), 0);
  const floor = fr.base(s);
  if (total <= 0) return { from: floor, to: floor };
  const height = floor - fr.y(total, s);
  // A fall has no share of a pile that measures how good it is: it is not drawn.
  const at = (v: number) => floor - (height * Math.max(0, v)) / total;
  return { from: at(p.from), to: at(p.to) };
}

/** The last part of a pile on its side (up or down): the only one drawn with its end rounded. */
export function outerPart(parts: readonly (readonly Part[])[], i: number, up: boolean): number {
  for (let k = parts.length - 1; k >= 0; k--) {
    const p = parts[k]![i];
    if (p && p.to !== p.from && (p.to > p.from) === up) return k;
  }
  return -1;
}

/** The hue its axis is drawn in: the one of its series when they share it, else the axis grey. */
const sideColor = (series: readonly ChartSeries[]): ChartColor | null => {
  const hues = [...new Set(series.filter((s) => !s.compare).map((s) => s.color))];
  return hues.length === 1 ? hues[0]! : null;
};

/**
 * The right axis: its ticks written beside the plot, on the left axis's rules. With two axes, each
 * side is drawn in the hue of its series, so which is read where shows without the legend too.
 */
export function RightGrid({ fr, series, right, inverted }: { fr: SeriesFrame; series: readonly ChartSeries[]; right: RightAxis; inverted?: boolean }): VNode | null {
  const axis = fr.right;
  if (!axis) return null;
  const { plot } = fr;
  const fmt = right.formatAxis ?? right.format;
  const y = (v: number) => (inverted ? place(v, axis, plot.top, plot.bottom) : place(v, axis, plot.bottom, plot.top));
  const leftHue = sideColor(series.filter((s) => s.axis !== 'right'));
  const rightHue = sideColor(series.filter((s) => s.axis === 'right'));
  return (
    <g class="ds-chart-grid">
      <line x1={plot.left} x2={plot.left} y1={plot.top} y2={plot.bottom} class={`ds-chart-side ${leftHue ? colorClass(leftHue, 'stroke') : 'ds-chart-side--plain'}`} />
      <line x1={plot.right} x2={plot.right} y1={plot.top} y2={plot.bottom} class={`ds-chart-side ${rightHue ? colorClass(rightHue, 'stroke') : 'ds-chart-side--plain'}`} />
      {axis.ticks.map((t) => <text key={t} x={plot.right + 6} y={y(t)} dy="0.32em" text-anchor="start" class="ds-chart-text">{fmt(t)}</text>)}
    </g>
  );
}

/** The labels of the categories: their periods' short labels and which are written, or as they come. */
export function categoryAxis(categories: readonly string[], time: TimeAxis | undefined, plotWidth: number): { labels: string[]; titles: string[]; at?: { at: number[]; labels: string[] } } {
  if (!time) return { labels: [...categories], titles: [...categories] };
  return {
    labels: categories.map((k) => periodLabel(k, time.grain, time.words)),
    titles: categories.map((k) => periodLabel(k, time.grain, time.words, true)),
    at: periodTicks(categories, time.grain, time.words, plotWidth),
  };
}

/** The swatch before a series' line in the tip: its hue, a dash for a comparison; none for one series alone. */
export function tipSwatch(s: ChartSeries, many: boolean): string | undefined {
  if (!many) return undefined;
  return s.compare ? `ds-chart-swatch--dash ${colorClass(s.color, 'ink')}` : colorClass(s.color, 'bg');
}

/** The tip of a category: each series' value, written by its axis's format. */
export function seriesTip(title: string, series: readonly ChartSeries[], i: number, format: (n: number) => string, right: RightAxis | undefined, x: number, y: number): { title: string; lines: TipLine[]; x: number; y: number } {
  const many = series.length > 1;
  return {
    title,
    lines: series.map((s) => {
      const fmt = s.axis === 'right' && right ? right.format : format;
      return { swatch: tipSwatch(s, many), text: `${many ? `${s.name}: ` : ''}${s.values[i] == null ? '—' : fmt(s.values[i]!)}` };
    }),
    x,
    y,
  };
}
