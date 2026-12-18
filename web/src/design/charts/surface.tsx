import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren, VNode } from 'preact';

/**
 * What every chart shares: its width (it follows the box it sits in), the mark the pointer or the
 * keyboard is on, and the surface that holds the drawing, the tip and the line a screen reader hears.
 */

/** The width of the box the chart sits in, followed as it changes; `fallback` until it is measured. */
export function useBoxWidth(fallback = 640): [{ current: HTMLDivElement | null }, number] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => { const w = Math.floor(el.clientWidth); if (w > 0) setWidth(w); };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    // Redrawn on the next frame, not inside the observer: a drawing that changes the box's size
    // there would loop («ResizeObserver loop completed with undelivered notifications»).
    let frame = 0;
    const ro = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); });
    ro.observe(el);
    return () => { cancelAnimationFrame(frame); ro.disconnect(); };
  }, []);
  return [ref, width];
}

/** The mark that is lit: by the pointer, or by the arrows once the chart has the focus. */
export function useActiveMark(count: number): {
  active: number | null;
  setActive: (i: number | null) => void;
  onKeyDown: (e: KeyboardEvent) => void;
} {
  const [active, setActive] = useState<number | null>(null);
  const onKeyDown = (e: KeyboardEvent) => {
    if (!count) return;
    const at = active ?? -1;
    const to = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? Math.min(count - 1, at + 1)
      : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? Math.max(0, at < 0 ? 0 : at - 1)
        : e.key === 'Home' ? 0
          : e.key === 'End' ? count - 1
            : null;
    if (e.key === 'Escape' && active !== null) { e.preventDefault(); e.stopPropagation(); setActive(null); return; }
    if (to === null) return;
    e.preventDefault();
    setActive(to);
  };
  return { active, setActive, onKeyDown };
}

export interface TipLine {
  /** The series' hue, as a swatch before its line; none for a chart of one series. */
  swatch?: string;
  text: string;
}

export interface ChartSurfaceProps {
  /** What the chart shows, for a screen reader, with how to walk it («Ventas por mes. Flechas…»). */
  label: string;
  boxRef: { current: HTMLDivElement | null };
  onKeyDown: (e: KeyboardEvent) => void;
  onLeave: () => void;
  /** The lit mark's tip: its title and its values, placed at `x`, `y` of the drawing. */
  tip?: { title: string; lines: TipLine[]; x: number; y: number } | null;
  width: number;
  class?: string;
  children: ComponentChildren;
}

/**
 * The drawing in a box that takes the focus once (Tab), walks its marks with the arrows, Inicio and
 * Fin, and lets go with Esc. The tip is drawn for the eye and said once for the ear.
 */
export function ChartSurface({ label, boxRef, onKeyDown, onLeave, tip, width, class: cls, children }: ChartSurfaceProps): VNode {
  const said = tip ? [tip.title, ...tip.lines.map((l) => l.text)].join(' · ') : '';
  const left = tip ? Math.max(0, Math.min(tip.x + 12, width - 200)) : 0;
  return (
    <div
      ref={boxRef}
      class={['ds-chart', cls ?? ''].filter(Boolean).join(' ')}
      tabIndex={0}
      role="group"
      aria-label={label}
      onKeyDown={onKeyDown}
      onMouseLeave={onLeave}
      onBlur={onLeave}
    >
      {children}
      {tip ? (
        <div class="ds-chart-tip" style={{ left: `${left}px`, top: `${Math.max(0, tip.y)}px` }} aria-hidden="true">
          <div class="ds-chart-tip-title">{tip.title}</div>
          {tip.lines.map((l) => (
            <div class="ds-chart-tip-line" key={l.text}>
              {l.swatch ? <span class={`ds-chart-swatch ${l.swatch}`} /> : null}
              <span>{l.text}</span>
            </div>
          ))}
        </div>
      ) : null}
      <p class="ds-chart-sr" aria-live="polite">{said}</p>
    </div>
  );
}
