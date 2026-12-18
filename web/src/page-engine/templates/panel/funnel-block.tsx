import type { VNode } from 'preact';
import { ChartFrame, EmptyNotice, FunnelChart, Indicator, IndicatorRow } from '../../../design/primitives.tsx';
import type { FunnelBlock } from '../../../../../src/shared/pages/templates/panel/index.ts';
import { scoped } from '../../../../../src/shared/pages/templates/panel/chart-data.ts';
import type { PanelCtx } from './context.ts';

/**
 * A funnel: steps of one path, each no more than the one before, with how much goes on. With the
 * filters chosen a step can grow; then it is not drawn as a funnel but as figures with their rates,
 * and says why.
 */
export function FunnelBlockView({ b, c: outer }: { b: FunnelBlock; c: PanelCtx }): VNode {
  const c = { ...outer, chosen: scoped(outer.chosen, b.period) };
  const tr = c.tr;
  const values = b.steps.map((s) => c.q.value(s.measure, c.chosen, 'current', c.tab));
  const frame = { title: b.title, subtitle: b.subtitle, note: b.note, span: b.span ?? 'half' } as const;
  if (values.some((v) => v === null)) return <ChartFrame {...frame}><EmptyNotice status>{tr('pages.engine.noData')}</EmptyNotice></ChartFrame>;
  const nums = values as number[];
  const rate = (i: number) => (i > 0 && nums[i - 1]! > 0 ? `${c.fmt.value(nums[i]! / nums[i - 1]!, 'percent')} ${tr('pages.engine.funnelRate')}` : undefined);
  const grows = nums.some((v, i) => i > 0 && v > nums[i - 1]!);
  const table = { columns: [tr('pages.engine.category'), b.title], rows: b.steps.map((s, i) => [s.label, c.fmt.value(nums[i]!, b.format)]) };
  if (grows) {
    return (
      <ChartFrame {...frame} note={[b.note, tr('pages.engine.funnelBroken')].filter(Boolean).join(' ')}>
        <IndicatorRow label={b.title}>
          {b.steps.map((s, i) => <Indicator key={s.label} label={s.label} value={c.fmt.value(nums[i]!, b.format)} note={rate(i)} />)}
        </IndicatorRow>
      </ChartFrame>
    );
  }
  return (
    <ChartFrame {...frame} table={table} tableLabels={{ show: tr('pages.engine.showTable'), hide: tr('pages.engine.showChart') }}>
      <FunnelChart
        label={b.title}
        steps={b.steps.map((s, i) => ({ label: s.label, value: nums[i]! }))}
        format={(n) => c.fmt.value(n, b.format)}
        formatRate={(x) => c.fmt.value(x, 'percent')}
        rateLabel={tr('pages.engine.funnelRate')}
      />
    </ChartFrame>
  );
}
