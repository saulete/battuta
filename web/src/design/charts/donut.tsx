import type { VNode } from 'preact';
import { ChartSurface, useActiveMark, useBoxWidth } from './surface.tsx';
import { colorClass, nthColor, shares, type ChartColor } from './scale.ts';

export interface DonutChartProps {
  label: string;
  /** Parts of a whole, largest first; up to eight (fold the rest into «Otros» before). */
  items: readonly { label: string; value: number; color?: ChartColor }[];
  format: (n: number) => string;
  /** A share as the page writes it («40 %»). */
  formatShare: (share: number) => string;
  /** For a test to find it or a screen to place it; never to change its size or colour. */
  class?: string;
}

const RING = 180;
const THICK = 30;
/** The legend beside the ring when there is room for both, below it when not. */
const LEGEND_W = 160;

function arc(cx: number, cy: number, r: number, a0: number, a1: number): string {
  // A whole circle is two halves: an arc from a point to itself draws nothing.
  if (a1 - a0 >= Math.PI * 2 - 1e-6) return `${arc(cx, cy, r, a0, a0 + Math.PI)} ${arc(cx, cy, r, a0 + Math.PI, a1)}`;
  const p = (a: number) => `${cx + r * Math.sin(a)},${cy - r * Math.cos(a)}`;
  return `M${p(a0)}A${r},${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${p(a1)}`;
}

/**
 * A ring of parts of a whole, with its legend: each part's name and share, beside the ring if both
 * fit and below it if not. The parts keep a gap of the sheet between them.
 */
export function DonutChart({ label, items, format, formatShare, class: cls }: DonutChartProps): VNode {
  const [boxRef, width] = useBoxWidth(RING + LEGEND_W);
  const { active, setActive, onKeyDown } = useActiveMark(items.length);
  const part = shares(items.map((i) => i.value));
  const beside = width >= RING + LEGEND_W + 24;
  const r = RING / 2 - THICK / 2 - 2;
  const c = RING / 2;
  const gap = items.length > 1 ? 0.025 : 0;
  let at = 0;
  const arcs = items.map((it, i) => {
    const a0 = at;
    at += part[i]! * Math.PI * 2;
    return { it, i, a0: a0 + gap / 2, a1: Math.max(a0 + gap / 2, at - gap / 2) };
  });
  const color = (i: number) => items[i]!.color ?? nthColor(i);
  const tip = active === null ? null : {
    title: items[active]!.label,
    lines: [{ text: `${format(items[active]!.value)} · ${formatShare(part[active]!)}` }],
    x: beside ? RING : 0,
    y: beside ? 8 : RING,
  };
  return (
    <ChartSurface label={label} boxRef={boxRef} onKeyDown={onKeyDown} onLeave={() => setActive(null)} tip={tip} width={width} class={[beside ? 'ds-donut ds-donut--beside' : 'ds-donut', cls ?? ''].filter(Boolean).join(' ')}>
      <svg width={RING} height={RING} viewBox={`0 0 ${RING} ${RING}`} aria-hidden="true" class="ds-chart-svg ds-donut-ring">
        {arcs.map(({ it, i, a0, a1 }) => (a1 - a0 <= 0 ? null : (
          <path
            key={it.label}
            d={arc(c, c, r, a0, a1)}
            class={`ds-donut-arc ${colorClass(color(i), 'stroke')}${i === active ? ' ds-donut-arc--on' : ''}`}
            stroke-width={i === active ? THICK + 4 : THICK}
            onMouseEnter={() => setActive(i)}
          />
        )))}
      </svg>
      <ul class="ds-chart-legend ds-donut-legend" aria-hidden="true">
        {items.map((it, i) => (
          <li key={it.label} class={i === active ? 'ds-chart-legend-item ds-chart-legend-item--on' : 'ds-chart-legend-item'} onMouseEnter={() => setActive(i)}>
            <span class={`ds-chart-swatch ${colorClass(color(i), 'bg')}`} />
            <span class="ds-chart-legend-name">{it.label}</span>
            <span class="ds-chart-legend-value ds-tnum">{formatShare(part[i]!)}</span>
          </li>
        ))}
      </ul>
    </ChartSurface>
  );
}
