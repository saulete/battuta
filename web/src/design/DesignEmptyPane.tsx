import type { VNode } from 'preact';
import { t } from '../store.ts';
import { EmptyPane } from './column.tsx';
import { Sheet } from './sheets.tsx';

/** The detail with nothing chosen, the same in Bandeja, Entregables and Automatizar. */
export function DesignEmptyPane(): VNode {
  const tr = t.value;
  return (
    <Sheet title={tr('design.emptyTitle')} padded={false}>
      <div class="design-empty">
        <EmptyPane icon="automate" title={tr('automate.empty.recipes')} body={tr('automate.emptyBody.recipes')} />
      </div>
    </Sheet>
  );
}
