import { useEffect } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import type { SessionSummary } from '../../../../src/shared/api.ts';
import type { SessionOrigin } from '../../origin.ts';
import type { SessionCanvas } from '../../screens/SessionView.tsx';
import { useIsMobile } from '../../shell/WorkspaceSplit.tsx';
import { t } from '../../store.ts';
import { FlowDraftColumn } from './FlowDraftColumn.tsx';
import { drawingAsked, drawnSession, type FlowProposalItem } from './state.ts';

/**
 * The drawing of a session opened from «Nuevo flujo» (`from=flows`): beside the chat on a desk, a
 * sheet from the bottom behind «Ver el dibujo» on a phone. `card` draws the proposal's own card,
 * which the column shows once the session proposes the flow. Null for any other session.
 */
export function useFlowDraftCanvas(session: SessionSummary | undefined, from: SessionOrigin | null, card: (item: FlowProposalItem) => ComponentChildren): SessionCanvas | null {
  const isMobile = useIsMobile();
  const id = session && from?.kind === 'flows' ? session.id : null;
  useEffect(() => {
    if (!id) return;
    drawnSession.value = id;
    return () => { if (drawnSession.value === id) drawnSession.value = null; };
  }, [id]);
  if (!session || !id) return null;
  const tr = t.value;
  const asked = drawingAsked.value;
  return {
    tabs: [{ value: 'drawing', label: tr(isMobile ? 'flows.draft.see' : 'flows.draft.tab') }],
    active: 'drawing',
    onSelect: () => {},
    render: () => <FlowDraftColumn session={session} card={card} />,
    sheet: { title: tr('flows.draft.title') },
    ask: asked.sessionId === id ? asked.seq : 0,
  };
}
