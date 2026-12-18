import { useEffect, useState } from 'preact/hooks';
import type { ComponentChildren, VNode } from 'preact';
import type { FlowDraftView, SessionSummary } from '../../../../src/shared/api.ts';
import { api } from '../../api.ts';
import { t } from '../../store.ts';
import { StatusBadge } from '../../design/primitives.tsx';
import { FlowDrawing } from '../flow-drawing/index.ts';
import { drawnProposal, type FlowProposalItem } from './state.ts';
import './flow-draft.css';

/** How often the drawing reads the flow again while the session writes it, with the page in view. */
export const DRAFT_POLL_MS = 1000;

/** What the column shows before the session writes anything: what will appear here, and that nothing is to be filled in. */
export function FlowDraftEmpty(): VNode {
  const tr = t.value;
  return (
    <div class="fd-empty">
      <h2 class="fd-empty-title">{tr('flows.draft.emptyTitle')}</h2>
      <p>{tr('flows.draft.emptyBody')}</p>
      <p class="fd-meta">{tr('flows.draft.emptyNote')}</p>
    </div>
  );
}

/**
 * The column of a session that writes a flow: its steps drawn from the disk as it writes them, and,
 * once it proposes the flow, the proposal's card itself (`card`), with its fichas and «Crear».
 * Battuta only reads the flow; nothing of it runs here.
 */
export function FlowDraftColumn({ session, card }: { session: SessionSummary; card: (item: FlowProposalItem) => ComponentChildren }): VNode {
  const tr = t.value;
  const item = drawnProposal(session.id);
  const [view, setView] = useState<FlowDraftView | null>(null);
  const [failed, setFailed] = useState(false);
  // Once proposed, the card reads the flow itself; a closed session writes nothing more: read once.
  const reading = !item;
  const live = session.status === 'open';
  useEffect(() => {
    if (!reading) return;
    let on = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      clearTimeout(timer);
      if (document.hidden) return;
      try {
        const next = await api.sessionFlowDraft(session.id);
        if (!on) return;
        setView(next);
        setFailed(false);
      } catch {
        if (on) setFailed(true);
      }
      if (on && live) timer = setTimeout(() => void read(), DRAFT_POLL_MS);
    };
    // A hidden page reads nothing; back in view, it reads at once.
    const onVisible = () => { if (!document.hidden) void read(); };
    document.addEventListener('visibilitychange', onVisible);
    void read();
    return () => {
      on = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [session.id, reading, live]);

  if (item) return <div class="fd-column fd-column--card">{card(item)}</div>;
  const sketch = view?.sketch ?? null;
  if (!sketch) {
    return (
      <div class="fd-column">
        {view || failed ? <FlowDraftEmpty /> : <p class="fd-meta" role="status">{tr('flows.flowCard.loading')}</p>}
        {failed && <p class="fd-meta" role="status">{tr('flows.draft.loadFailed')}</p>}
      </div>
    );
  }
  const noun = sketch.noun ?? { one: tr('flows.draft.caseOne'), many: tr('flows.draft.caseMany') };
  return (
    <div class="fd-column">
      <div class="fd-head">
        <StatusBadge tone="neutral">{tr('flows.draft.draft')}</StatusBadge>
        <span class="fd-name">{sketch.flow}</span>
      </div>
      <p class={sketch.ready ? 'fd-meta' : 'fd-meta fd-writing'} role="status">
        {tr(sketch.ready ? 'flows.draft.ready' : sketch.steps.length ? 'flows.draft.writing' : 'flows.draft.writingNone')}
      </p>
      {sketch.steps.length > 0 && <FlowDrawing steps={sketch.steps} noun={noun} place="sheet" />}
      {failed && <p class="fd-meta" role="status">{tr('flows.draft.loadFailed')}</p>}
    </div>
  );
}
