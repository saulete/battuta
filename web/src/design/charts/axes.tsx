import type { VNode } from 'preact';
import { AXIS_FONT, labelStep, place, textWidth, type Axis } from './scale.ts';

/** The frame of a chart with a value axis: how much room its labels take, left and below. */
export interface Plot {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Room for the axis labels: the widest tick on the left, a row of labels below, and the top note. */
export function plotFor(width: number, height: number, axis: Axis, formatAxis: (n: number) => string, topNote: boolean): Plot {
  const widest = Math.max(...axis.ticks.map((t) => textWidth(formatAxis(t))));
  return { left: Math.ceil(widest) + 10, right: width - 4, top: topNote ? 24 : 8, bottom: height - 24 };
}

/** The value axis: its ticks written on the left and a recessive line across for each. */
export function ValueGrid({ axis, plot, formatAxis, inverted }: { axis: Axis; plot: Plot; formatAxis: (n: number) => string; inverted?: boolean }): VNode {
  const y = (v: number) => (inverted ? place(v, axis, plot.top, plot.bottom) : place(v, axis, plot.bottom, plot.top));
  return (
    <g class="ds-chart-grid">
      {axis.ticks.map((t) => (
        <g key={t}>
          <line x1={plot.left} x2={plot.right} y1={y(t)} y2={y(t)} class={t === 0 && !inverted ? 'ds-chart-zero' : 'ds-chart-rule'} />
          <text x={plot.left - 6} y={y(t)} dy="0.32em" text-anchor="end" class="ds-chart-text">{formatAxis(t)}</text>
        </g>
      ))}
    </g>
  );
}

/**
 * The category labels under the plot, centred on each slot; when they do not fit, one of every two
 * (or three…), always the first, so they never touch. The lit one is written even if it was skipped,
 * and so is `keep` (the period still running), its neighbours then left out so it has room. Periods
 * pass `at`: the places to write, chosen on round dates, and what each says there («nov 26» on the
 * 1st of a month of days).
 */
export function CategoryLabels({ labels, plot, active, keep, at }: { labels: readonly string[]; plot: Plot; active: number | null; keep?: number; at?: { at: readonly number[]; labels: readonly string[] } }): VNode {
  const slot = (plot.right - plot.left) / Math.max(1, labels.length);
  const step = labelStep(labels, slot, AXIS_FONT);
  const ticks = at ? new Map(at.at.map((i, k) => [i, at.labels[k]!])) : null;
  const near = (i: number) => keep !== undefined && i !== keep && Math.abs(i - keep) * slot < (textWidth(labels[keep] ?? '') + textWidth(ticks?.get(i) ?? '')) / 2 + 8;
  const written = ticks
    ? (i: number) => i === active || i === keep || (ticks.has(i) && !near(i))
    : (i: number) => i === active || i === keep || (i % step === 0 && (keep === undefined || Math.abs(i - keep) >= step));
  return (
    <g>
      {labels.map((label, i) => (written(i) ? (
        <text
          key={i}
          x={plot.left + slot * (i + 0.5)}
          y={plot.bottom + 16}
          text-anchor="middle"
          class={i === active ? 'ds-chart-text ds-chart-text--on' : 'ds-chart-text'}
        >
          {i !== active && ticks?.has(i) ? ticks.get(i) : label}
        </text>
      ) : null))}
    </g>
  );
}

/**
 * The period still running, from `x` to the end: a dashed line and its note above, kept inside. When
 * the note would take more than a third of the plot, its short form is written («en curso»).
 */
export function PartialMark({ x, plot, label, short }: { x: number; plot: Plot; label: string; short?: string }): VNode {
  const long = textWidth(label, AXIS_FONT) > (plot.right - plot.left) / 3;
  const text = long && short ? short : label;
  const w = textWidth(text, AXIS_FONT);
  const anchorEnd = x + w / 2 > plot.right;
  return (
    <g class="ds-chart-partial">
      <line x1={x} x2={x} y1={plot.top - 2} y2={plot.bottom} class="ds-chart-partial-line" />
      <text x={anchorEnd ? plot.right : x} y={plot.top - 8} text-anchor={anchorEnd ? 'end' : 'middle'} class="ds-chart-text ds-chart-text--strong">{text}</text>
    </g>
  );
}

/**
 * A named place across the plot (a time, a distance): a dashed line in the quiet grey and its label
 * above, kept inside the plot. It says where, not what changed: the series' lines stay as they are.
 */
export function FlagMark({ x, plot, label }: { x: number; plot: Plot; label: string }): VNode {
  const half = textWidth(label, AXIS_FONT) / 2;
  const anchor = x + half > plot.right ? 'end' : x - half < plot.left ? 'start' : 'middle';
  return (
    <g class="ds-chart-flag">
      <line x1={x} x2={x} y1={plot.top - 2} y2={plot.bottom} class="ds-chart-partial-line" />
      <text x={anchor === 'end' ? plot.right : anchor === 'start' ? plot.left : x} y={plot.top - 8} text-anchor={anchor} class="ds-chart-text">{label}</text>
    </g>
  );
}

/** A hatched fill of one hue, for a period still running: what is drawn is not the whole of it. */
export function Hatch({ id, color }: { id: string; color: string }): VNode {
  return (
    <pattern id={id} patternUnits="userSpaceOnUse" width="6" height="6" patternTransform="rotate(45)">
      <rect width="6" height="6" class={`ds-fill-${color}`} fill-opacity="0.22" />
      <line x1="0" y1="0" x2="0" y2="6" class={`ds-stroke-${color}`} stroke-width="3" />
    </pattern>
  );
}
