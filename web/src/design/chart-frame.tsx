import { useState } from 'preact/hooks';
import type { ComponentChildren, VNode } from 'preact';
import { Button } from './buttons.tsx';
import { Sheet } from './sheets.tsx';
import { colorClass } from './charts/scale.ts';
import type { LegendItem } from './charts/series-legend.ts';
import './charts/series.css';

export interface ChartFrameProps {
  title: string;
  /** What it compares, from where, until when («2026 frente a 2025, hasta el 14 de diciembre»). */
  subtitle?: string;
  /**
   * One entry per series, two or more; a chart of one series has none (its title names it). A
   * comparison carries its mark (`dash`, `tick`), and with two value axes each entry says its axis
   * (`note`); `seriesLegend` writes them from the series.
   */
  legend?: readonly LegendItem[];
  /** A line under the chart: what a reader needs to read it right. */
  note?: ComponentChildren;
  /** The same numbers as a table, the chart's other way in: for a screen reader, and to copy them. */
  table?: {
    columns: readonly string[];
    rows: readonly (readonly string[])[];
    /** Which columns are figures, aligned to the right; without it, every column after the first. */
    numeric?: readonly boolean[];
  };
  /** The two words of the switch between the chart and its table («Ver los datos», «Ver el gráfico»). */
  tableLabels?: { show: string; hide: string };
  /** `wide` takes the whole row; `half` and `third` share it (one column on a phone). */
  span?: 'wide' | 'two-thirds' | 'half' | 'third';
  /** For a test to find it or a screen to place it; never to change its size or colour. */
  class?: string;
  children: ComponentChildren;
}

/**
 * A chart on its sheet: its title and what it compares, its legend, the drawing, a note under it,
 * and a switch to read the same numbers as a table.
 */
export function ChartFrame({ title, subtitle, legend, note, table, tableLabels, span = 'wide', class: cls, children }: ChartFrameProps): VNode {
  const [asTable, setAsTable] = useState(false);
  const isNum = (i: number) => (table?.numeric ? !!table.numeric[i] : i > 0);
  const numClass = (i: number, extra = '') => (isNum(i) ? `ds-num${extra}` : undefined);
  const toggle = table && tableLabels ? (
    <Button variant="ghost" size="sm" aria-pressed={asTable} onClick={() => setAsTable(!asTable)}>
      {asTable ? tableLabels.hide : tableLabels.show}
    </Button>
  ) : null;
  return (
    <Sheet title={title} subtitle={subtitle} actions={toggle} class={[`ds-chart-frame ds-span-${span}`, cls ?? ''].filter(Boolean).join(' ')}>
      {asTable && table ? (
        <div class="ds-chart-table-wrap">
          <table class="ds-chart-table">
            <caption class="ds-chart-sr">{title}</caption>
            <thead><tr>{table.columns.map((c, i) => <th key={c} scope="col" class={numClass(i)}>{c}</th>)}</tr></thead>
            <tbody>
              {/* By place, not by the first cell: two rows may share it (two facts on one day). */}
              {table.rows.map((r, k) => (
                <tr key={k}>{r.map((c, i) => (i === 0 ? <th key={i} scope="row" class={numClass(i)}>{c}</th> : <td key={i} class={numClass(i, ' ds-tnum')}>{c}</td>))}</tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <>
          {legend && legend.length > 1 ? (
            <ul class="ds-chart-legend">
              {legend.map((l) => (
                <li key={l.label} class="ds-chart-legend-item">
                  <span class={!l.mark || l.mark === 'dot' ? `ds-chart-swatch ${colorClass(l.color, 'bg')}` : `ds-chart-swatch ds-chart-swatch--${l.mark} ${colorClass(l.color, 'ink')}`} />
                  <span class="ds-chart-legend-name">{l.label}</span>
                  {l.note ? <span class="ds-chart-legend-note">{l.note}</span> : null}
                </li>
              ))}
            </ul>
          ) : null}
          {children}
        </>
      )}
      {note ? <p class="ds-meta ds-chart-note">{note}</p> : null}
    </Sheet>
  );
}

/**
 * The sheets of a panel in rows of twelve columns: `wide` takes them all, `two-thirds` eight, `half`
 * six and `third` four; below 640 px (a phone) every sheet takes the whole row.
 */
export function ChartGrid({ class: cls, children }: { class?: string; children: ComponentChildren }): VNode {
  return <div class={['ds-chart-grid', cls ?? ''].filter(Boolean).join(' ')}>{children}</div>;
}
