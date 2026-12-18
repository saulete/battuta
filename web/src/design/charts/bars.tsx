import type { VNode } from 'preact';
import { outerPart, pilePx, seriesTip, type SeriesFrame } from './cartesian.tsx';
import type { ChartSeries } from './columns.tsx';
import { floorAxis, stack, stackExtent } from './series-layout.ts';
import { ChartSurface, useActiveMark, useBoxWidth } from './surface.tsx';
import { AXIS_FONT, barPath, colorClass, fitText, place, textWidth, type ChartColor } from './scale.ts';

interface BarCommon {
  label: string;
  format: (n: number) => string;
  /**
   * Less is better (a position, 1 the best): the bars start at the worst end and the best is the
   * longest; the value written at the end says the position.
   */
  inverted?: boolean;
  /** For a test to find it or a screen to place it; never to change its size or colour. */
  class?: string;
}

/** One bar per item, of one series; or, with `categories` and `series`, one row per category with a bar per series (or one piled bar). */
export type BarChartProps = BarCommon & (
  | {
    items: readonly { label: string; value: number }[];
    /** One hue for every bar (one series: its title names it), or the sign: --chart-up and --chart-down. */
    color?: ChartColor | 'sign';
    categories?: never; series?: never; stacked?: never;
  }
  | {
    categories: readonly string[];
    /** The series of each row, side by side; a comparison is a mark across the bar of the series it compares. */
    series: readonly ChartSeries[];
    /** The main series piled in one bar per row; a comparison is the pile's total. */
    stacked?: boolean;
    items?: never; color?: never;
  }
);

const ROW = 28;

/**
 * Horizontal bars: names on the left (cut with «…» when long, whole in the tip), each value written
 * at the end of its bar, negatives left of a zero line.
 */
export function BarChart(props: BarChartProps): VNode {
  if (props.series) return <SeriesBars {...props} />;
  const { items, color = 1 } = props;
  if (props.inverted) {
    const one = { name: props.label, values: items.map((i) => i.value), color: color === 'sign' ? 1 : color };
    return <SeriesBars label={props.label} format={props.format} inverted class={props.class} categories={items.map((i) => i.label)} series={[one]} />;
  }
  return <ItemBars {...props} />;
}

/** One bar per item, in the order given. */
function ItemBars({ label, items, format, color = 1, class: cls }: BarCommon & { items: readonly { label: string; value: number }[]; color?: ChartColor | 'sign' }): VNode {
  const [boxRef, width] = useBoxWidth();
  const { active, setActive, onKeyDown } = useActiveMark(items.length);
  const h = items.length * ROW + 8;
  const nameW = Math.min(width * 0.38, Math.max(...items.map((i) => textWidth(i.label)), 40) + 12);
  const valueW = Math.max(...items.map((i) => textWidth(format(i.value))), 30) + 10;
  const neg = items.some((i) => i.value < 0);
  const lo = Math.min(0, ...items.map((i) => i.value));
  const hi = Math.max(0, ...items.map((i) => i.value));
  const axis = { min: lo, max: hi === lo ? lo + 1 : hi, ticks: [] };
  const from = nameW + (neg ? valueW : 0);
  const to = Math.max(from + 20, width - valueW);
  const x = (v: number) => place(v, axis, from, to);
  const markClass = (v: number) => (color === 'sign' ? (v < 0 ? 'ds-chart-mark ds-fill-down' : 'ds-chart-mark ds-fill-up') : `ds-chart-mark ${colorClass(color, 'fill')}`);
  const tip = active === null ? null : { title: items[active]!.label, lines: [{ text: format(items[active]!.value) }], x: x(Math.max(0, items[active]!.value)), y: active * ROW };
  return (
    <ChartSurface label={label} boxRef={boxRef} onKeyDown={onKeyDown} onLeave={() => setActive(null)} tip={tip} width={width} class={cls}>
      <svg width={width} height={h} viewBox={`0 0 ${width} ${h}`} aria-hidden="true" class="ds-chart-svg">
        <line x1={x(0)} x2={x(0)} y1={0} y2={h - 4} class="ds-chart-zero" />
        {items.map((it, i) => {
          const cy = i * ROW + ROW / 2 + 2;
          // Even a small change shows a bar: 3 px at least on its side of zero.
          const end = it.value === 0 ? x(0) : it.value > 0 ? Math.max(x(it.value), x(0) + 3) : Math.min(x(it.value), x(0) - 3);
          const text = format(it.value);
          return (
            <g key={it.label} class={i === active ? 'ds-chart-row ds-chart-row--on' : 'ds-chart-row'} onMouseEnter={() => setActive(i)}>
              <rect x={0} y={i * ROW + 2} width={width} height={ROW} class="ds-chart-hit" />
              <text x={nameW - 8} y={cy} dy="0.32em" text-anchor="end" class="ds-chart-text ds-chart-text--name">{fitText(it.label, nameW - 12, AXIS_FONT)}</text>
              <path d={barPath(cy - 9, 18, x(0), end, false)} class={markClass(it.value)} />
              <text x={it.value < 0 ? end - 6 : end + 6} y={cy} dy="0.32em" text-anchor={it.value < 0 ? 'end' : 'start'} class="ds-chart-text ds-chart-text--value">{text}</text>
            </g>
          );
        })}
      </svg>
    </ChartSurface>
  );
}

/** Thickness of a bar alone in its row, and of each of several side by side (room for its value). */
const THICK_ONE = 18;
const THICK_MANY = 12;
const BETWEEN = 2;

/**
 * Rows of several series: a bar per series side by side, or one piled bar with its total written
 * at the end. Read on one value axis, which no grid draws: the values are written.
 */
function SeriesBars({ label, categories, series, format, stacked = false, inverted = false, class: cls }: BarCommon & { categories: readonly string[]; series: readonly ChartSeries[]; stacked?: boolean }): VNode {
  const [boxRef, width] = useBoxWidth();
  const n = categories.length;
  const { active, setActive, onKeyDown } = useActiveMark(n);
  const mains = series.filter((s) => !s.compare);
  const compares = series.filter((s) => s.compare);
  const lanes = stacked ? 1 : Math.max(1, mains.length);
  const thick = lanes > 1 ? THICK_MANY : THICK_ONE;
  const row = Math.max(ROW, lanes * (thick + BETWEEN) + 8);
  const h = n * row + 8;
  const parts = stacked ? stack(mains.map((s) => s.values)) : null;
  const totals = Array.from({ length: n }, (_, i) => mains.reduce((t, s) => t + Math.max(0, s.values[i] ?? 0), 0));
  // What a pile's end writes: rises less falls.
  const nets = Array.from({ length: n }, (_, i) => mains.reduce((t, s) => t + (s.values[i] ?? 0), 0));
  const all = series.flatMap((s) => s.values.filter((v): v is number => v !== null));
  const compared = compares.flatMap((s) => s.values.filter((v): v is number => v !== null));
  const written = (parts ? nets : all).map(format);
  const nameW = Math.min(width * 0.38, Math.max(...categories.map((c) => textWidth(c)), 40) + 12);
  const valueW = Math.max(...written.map((t) => textWidth(t)), 30) + 10;
  // A pile reaches its parts' ends, and its period before may reach further.
  const [lo, hi] = parts ? stackExtent(parts).map((e, j) => (j ? Math.max(e, ...compared) : Math.min(e, ...compared))) as [number, number] : [Math.min(0, ...all), Math.max(0, ...all)];
  const axis = inverted ? floorAxis(parts ? [...totals, ...compared] : all) : { min: lo, max: hi === lo ? lo + 1 : hi, ticks: [] };
  const neg = !inverted && lo < 0;
  const from = nameW + (neg ? valueW : 0);
  const to = Math.max(from + 20, width - valueW);
  // Inverted, the worst is at the start and the best reaches furthest.
  const x = (v: number) => (inverted ? place(v, axis, to, from) : place(v, axis, from, to));
  const zero = inverted ? from : x(0);
  const fr: SeriesFrame = { plot: { left: from, right: to, top: 0, bottom: h }, left: axis, right: null, y: (v) => x(v), base: () => zero, mains, parts };
  const lane = (i: number, k: number) => i * row + 2 + (row - lanes * thick - (lanes - 1) * BETWEEN) / 2 + k * (thick + BETWEEN);
  const tipEnd = active === null ? 0 : Math.max(zero, ...series.map((s) => (s.values[active] == null ? zero : x(s.values[active]!))));
  const tip = active === null ? null : seriesTip(categories[active] ?? '', series, active, format, undefined, tipEnd, active * row);
  return (
    <ChartSurface label={label} boxRef={boxRef} onKeyDown={onKeyDown} onLeave={() => setActive(null)} tip={tip} width={width} class={cls}>
      <svg width={width} height={h} viewBox={`0 0 ${width} ${h}`} aria-hidden="true" class="ds-chart-svg">
        <line x1={zero} x2={zero} y1={0} y2={h - 4} class="ds-chart-zero" />
        {categories.map((cat, i) => {
          const cy = i * row + row / 2 + 2;
          const marks = mains.map((s, k) => {
            const v = s.values[i];
            if (v == null) return null;
            if (parts) {
              const px = pilePx(fr, k, i, inverted);
              if (!px || px.from === px.to) return null;
              return <path key={k} d={barPath(lane(i, 0), thick, px.from, px.to, false, k === outerPart(parts, i, v > 0) ? 4 : 0)} class={`ds-chart-mark ds-chart-mark--piled ${colorClass(s.color, 'fill')}`} />;
            }
            // Even a small value shows a bar: 3 px at least on its side.
            const end = v === 0 && !inverted ? zero : x(v) >= zero ? Math.max(x(v), zero + 3) : Math.min(x(v), zero - 3);
            return (
              <g key={k}>
                <path d={barPath(lane(i, k), thick, zero, end, false)} class={`ds-chart-mark ${colorClass(s.color, 'fill')}`} />
                <text x={end < zero ? end - 6 : end + 6} y={lane(i, k) + thick / 2} dy="0.32em" text-anchor={end < zero ? 'end' : 'start'} class="ds-chart-text ds-chart-text--value">{format(v)}</text>
              </g>
            );
          });
          const total = parts ? pilePx(fr, mains.length - 1, i, inverted) : null;
          // The net is written past the end of the pile on the side it reaches: left when it only falls.
          const falls = parts && !inverted && totals[i] === 0 && nets[i]! < 0;
          const pileEnd = parts ? (inverted ? Math.max(zero, total?.to ?? zero) : falls ? x(nets[i]!) : x(totals[i]!)) : 0;
          return (
            <g key={cat + i} class={i === active ? 'ds-chart-row ds-chart-row--on' : 'ds-chart-row'} onMouseEnter={() => setActive(i)}>
              <rect x={0} y={i * row + 2} width={width} height={row} class="ds-chart-hit" />
              <text x={nameW - 8} y={cy} dy="0.32em" text-anchor="end" class="ds-chart-text ds-chart-text--name">{fitText(cat, nameW - 12, AXIS_FONT)}</text>
              {marks}
              {parts ? <text x={falls ? pileEnd - 6 : pileEnd + 6} y={cy} dy="0.32em" text-anchor={falls ? 'end' : 'start'} class="ds-chart-text ds-chart-text--value">{format(nets[i]!)}</text> : null}
              {compares.map((s) => {
                const v = s.values[i];
                if (v == null) return null;
                const k = parts ? -1 : mains.findIndex((m) => m.color === s.color);
                // With no bar of its own (its series went into «Otros»), a mark across the row would lie.
                if (!parts && k < 0) return null;
                const [top, across] = k < 0 ? [lane(i, 0), lanes * thick + (lanes - 1) * BETWEEN] : [lane(i, k), thick];
                return (
                  <g key={`c${s.name}`} class="ds-chart-compare">
                    <line x1={x(v)} x2={x(v)} y1={top - 2} y2={top + across + 2} class="ds-chart-compare-halo" />
                    <line x1={x(v)} x2={x(v)} y1={top - 2} y2={top + across + 2} class={`ds-chart-compare-mark ${colorClass(s.color, 'stroke')}`} />
                  </g>
                );
              })}
            </g>
          );
        })}
      </svg>
    </ChartSurface>
  );
}
