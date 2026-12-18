import { useEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { Button } from './buttons.tsx';
import type { ChartColor } from './charts/scale.ts';

export interface BarTableColumn {
  title: string;
  /** Figures go right, aligned on their last digit; names left. */
  align?: 'start' | 'end';
}

/** A cell: its text, and in the column that carries it, its share of the largest (0 to 1) as a bar. */
export type BarTableCell = string | { text: string; bar: number };

export interface BarTableProps {
  /** Its name for a screen reader (the sheet's title already says it on screen). */
  caption: string;
  columns: readonly BarTableColumn[];
  rows: readonly (readonly BarTableCell[])[];
  /** The bars' hue: the first of the palette unless the page uses another for that measure. */
  color?: ChartColor;
  /** Rows shown before «Ver las N filas restantes»; all of them when absent. */
  show?: number;
  /** The words of that button, given how many rows are left. */
  moreLabel?: (n: number) => string;
  /** For a test to find it or a screen to place it; never to change its size or colour. */
  class?: string;
}

/**
 * A table of figures where one column also draws its value as a bar under the figure, so the ranking
 * reads at a glance and the exact number stays. Never cut: the rows past `show` are one press away.
 * On a narrow screen it slides sideways rather than turning into cards; then its sliding box takes the
 * focus (Tab), named by its caption, so the keyboard reaches the columns out of sight.
 */
export function BarTable({ caption, columns, rows, color = 1, show, moreLabel, class: cls }: BarTableProps): VNode {
  const [all, setAll] = useState(false);
  const shown = all || show === undefined ? rows : rows.slice(0, show);
  const left = rows.length - shown.length;
  const box = useRef<HTMLDivElement | null>(null);
  const slides = useSlides(box);
  return (
    <div class={['ds-bar-table', cls ?? ''].filter(Boolean).join(' ')}>
      <div class="ds-bar-table-scroll" ref={box} {...(slides ? { tabIndex: 0, role: 'region', 'aria-label': caption } : {})}>
        <table class="ds-bar-table-grid">
          <caption class="ds-chart-sr">{caption}</caption>
          <thead>
            <tr>{columns.map((c) => <th key={c.title} scope="col" class={c.align === 'end' ? 'ds-num' : undefined}>{c.title}</th>)}</tr>
          </thead>
          <tbody>
            {shown.map((r, i) => (
              <tr key={i}>
                {r.map((cell, k) => {
                  const end = columns[k]?.align === 'end';
                  const text = typeof cell === 'string' ? cell : cell.text;
                  const inner = typeof cell === 'string' ? text : (
                    <span class="ds-bar-cell">
                      <span class="ds-tnum">{text}</span>
                      <span class="ds-bar-track" aria-hidden="true">
                        <span class={`ds-bar-fill ds-bg-${color}`} style={{ width: `${Math.round(Math.max(0, Math.min(1, cell.bar)) * 100)}%` }} />
                      </span>
                    </span>
                  );
                  return k === 0
                    ? <th key={k} scope="row">{inner}</th>
                    : <td key={k} class={end ? 'ds-num ds-tnum' : undefined}>{inner}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {left > 0 && moreLabel ? (
        <Button size="sm" onClick={() => setAll(true)}>{moreLabel(left)}</Button>
      ) : null}
    </div>
  );
}

/** Whether a box is narrower than what it holds (it slides sideways), measured again when either changes size. */
function useSlides(box: { current: HTMLElement | null }): boolean {
  const [slides, setSlides] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setSlides(el.scrollWidth > el.clientWidth + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    let frame = 0;
    const ro = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); });
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => { cancelAnimationFrame(frame); ro.disconnect(); };
  }, []);
  return slides;
}
