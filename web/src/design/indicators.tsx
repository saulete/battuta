import type { ComponentChildren, VNode } from 'preact';
import { DesignIcon } from './Icon.tsx';
import { Sparkline } from './charts/lines.tsx';
import type { ChartColor } from './charts/scale.ts';

export interface IndicatorProps {
  /** What the figure is («Ventas»); up to two lines, so the figures of a row stay aligned. */
  label: string;
  /** The figure, already written as the page writes it («504.811 €»), with a non-breaking space before its sign. */
  value: string;
  /**
   * The change against another period: its text («+16,2 %»), which way it went, and whether that is
   * good news (a fall in days to collect is). The arrow and the colour are never all it says. `muted`:
   * a change to take with care (against a period with little data), in the colour of the note, which says why.
   */
  delta?: { text: string; direction: 'up' | 'down' | 'flat'; good: boolean | null; muted?: boolean };
  /** What it is compared with, or what the figure counts («frente a 2025», «en el periodo elegido»). */
  note?: string;
  /** Its shape over time, under it; the last stretch dashed if that period is still running. */
  spark?: { values: readonly (number | null)[]; color: ChartColor; partialLast?: boolean; inverted?: boolean };
  /** The value is a name (a month, a client), not a number: written at heading size, on two lines if it must. */
  name?: boolean;
  /** For a test to find it or a screen to place it; never to change its size or colour. */
  class?: string;
}

/** A figure that opens a panel: its name, the figure big, its change and its small line. */
export function Indicator({ label, value, delta, note, spark, name = false, class: cls }: IndicatorProps): VNode {
  const tone = delta?.muted ? 'muted' : !delta || delta.direction === 'flat' || delta.good === null ? 'flat' : delta.good ? 'good' : 'bad';
  return (
    <div class={['ds-indicator', cls ?? ''].filter(Boolean).join(' ')}>
      <div class="ds-indicator-label">{label}</div>
      <div class={name ? 'ds-indicator-value ds-indicator-value--name' : 'ds-indicator-value ds-tnum'}>{value}</div>
      {delta || note ? (
        <div class="ds-indicator-note">
          {delta ? (
            <span class={`ds-indicator-delta ds-indicator-delta--${tone}`}>
              {delta.direction !== 'flat' ? <DesignIcon name={delta.direction === 'up' ? 'chevron-up' : 'chevron-down'} size={12} /> : null}
              <span class="ds-tnum">{delta.text}</span>
            </span>
          ) : null}
          {note ? <span> {note}</span> : null}
        </div>
      ) : null}
      {spark ? <div class="ds-indicator-spark"><Sparkline {...spark} /></div> : null}
    </div>
  );
}

/**
 * A row of figures on one sheet: two to five across, never one left alone on a last row; two
 * across on a phone (below 640 px). A thin rule between them, as columns of the same table.
 */
export function IndicatorRow({ label, class: cls, children }: { label?: string; class?: string; children: ComponentChildren }): VNode {
  const n = Array.isArray(children) ? children.filter(Boolean).length : 1;
  return (
    <section class={[`ds-indicators ds-indicators--${Math.min(5, Math.max(1, n))}`, cls ?? ''].filter(Boolean).join(' ')} aria-label={label}>
      {children}
    </section>
  );
}
