import type { VNode } from 'preact';
import { t } from '../../store.ts';
import { Button, Sheet, StatusBadge } from '../../design/primitives.tsx';
import { askDrawing, type FlowProposalItem } from './state.ts';

/**
 * The chat's card of a flow proposal whose drawing is beside the chat: the card itself is there
 * (its fichas and «Crear»), so the chat only says so and opens it.
 */
export function FlowCardPointer({ item, sessionId }: { item: FlowProposalItem; sessionId: string }): VNode {
  const tr = t.value;
  return (
    <Sheet
      class="flow-card flow-card--status"
      title={<><span>{item.routine.name}</span> <StatusBadge tone="accent">{tr('flows.flowCard.proposal')}</StatusBadge></>}
    >
      <p class="fd-meta">{tr('flows.draft.inDrawing')}</p>
      <div class="actions">
        <Button size="sm" type="button" onClick={() => askDrawing(sessionId)}>{tr('flows.draft.see')}</Button>
      </div>
    </Sheet>
  );
}
