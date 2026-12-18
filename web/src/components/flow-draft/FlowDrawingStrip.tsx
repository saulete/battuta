import type { VNode } from 'preact';
import type { SessionSummary } from '../../../../src/shared/api.ts';
import { t } from '../../store.ts';
import { BannerBar, Button } from '../../design/primitives.tsx';
import { useIsMobile } from '../../shell/WorkspaceSplit.tsx';
import { askDrawing, drawnSession } from './state.ts';

/** On a phone, right above the box: the flow's drawing is a sheet, and this is its door. */
export function FlowDrawingStrip({ s }: { s: SessionSummary }): VNode | null {
  const tr = t.value;
  const isMobile = useIsMobile();
  if (!isMobile || drawnSession.value !== s.id) return null;
  return (
    <BannerBar tone="accent" action={<Button size="sm" type="button" onClick={() => askDrawing(s.id)}>{tr('flows.draft.see')}</Button>}>
      {tr('flows.draft.strip')}
    </BannerBar>
  );
}
