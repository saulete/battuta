import type { VNode } from 'preact';
import { t } from '../store.ts';
import { Button } from './buttons.tsx';
import { EmptyNotice } from './notice.tsx';
import { Sheet } from './sheets.tsx';

/** EmptyNotice: a line, one with a link action, and one that answers a filter (role=status). */
export function DesignEmptyNotice(): VNode {
  const tr = t.value;
  return (
    <Sheet title={tr('design.noticeTitle')} subtitle={tr('design.noticeSub')}>
      <div class="design-stack">
        <EmptyNotice>{tr('design.noticeSample')}</EmptyNotice>
        <EmptyNotice action={<Button variant="link">{tr('design.sampleFiltersClear')}</Button>}>
          {tr('design.noticeSampleAction')}
        </EmptyNotice>
        <EmptyNotice status>{tr('design.noticeStatus')}</EmptyNotice>
      </div>
    </Sheet>
  );
}
