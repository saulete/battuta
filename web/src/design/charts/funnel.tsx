import type { VNode } from 'preact';
import { colorClass, type ChartColor } from './scale.ts';

export interface FunnelStep {
  label: string;
  value: number;
}

export interface FunnelChartProps {
  /** Its name for a screen reader (the sheet's title already says it on screen). */
  label: string;
  /** Each step, the widest first; every one no more than the one before (a funnel that grows is not one). */
  steps: readonly FunnelStep[];
  format: (n: number) => string;
  /** A step's share of the one before («24,3 %»). */
  formatRate: (share: number) => string;
  /** The words beside that share («del paso anterior»). */
  rateLabel: string;
  color?: ChartColor;
  /** For a test to find it or a screen to place it; never to change its size or colour. */
  class?: string;
}

/**
 * A funnel: steps of one path, each a bar as long as its share of the first, with its figure, and
 * between two steps how much of the one before goes on. A list a screen reader reads in order; the
 * bars are only drawing. It draws only steps that narrow: whoever gives it steps that grow shows
 * them another way.
 */
export function FunnelChart({ label, steps, format, formatRate, rateLabel, color = 1, class: cls }: FunnelChartProps): VNode {
  const first = Math.max(...steps.map((s) => s.value), 0);
  return (
    <ol class={['ds-funnel', cls ?? ''].filter(Boolean).join(' ')} aria-label={label}>
      {steps.map((s, i) => {
        const before = i > 0 ? steps[i - 1]!.value : null;
        const share = first > 0 ? Math.max(0, Math.min(1, s.value / first)) : 0;
        return (
          <li key={s.label} class="ds-funnel-step">
            {before !== null ? (
              <span class="ds-funnel-rate ds-meta">{before > 0 ? `${formatRate(s.value / before)} ${rateLabel}` : '—'}</span>
            ) : null}
            <span class="ds-funnel-row">
              <span class="ds-funnel-name">{s.label}</span>
              <span class="ds-funnel-track" aria-hidden="true">
                <span class={`ds-funnel-fill ${colorClass(color, 'bg')}`} style={{ width: `${Math.max(share * 100, s.value > 0 ? 1 : 0).toFixed(1)}%` }} />
              </span>
              <span class="ds-funnel-value ds-tnum">{format(s.value)}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}
