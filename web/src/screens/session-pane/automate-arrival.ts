import { useEffect, useRef } from 'preact/hooks';
import type { AutomationView, SessionSummary } from '../../../../src/shared/api.ts';
import { automationTab, draftInFront, takeAutomationAsk } from '../../automation.ts';
import { narrowQuery } from '../../breakpoints.ts';
import type { Tab } from '../../store.ts';

/**
 * Brings Automate forward on wide screens: once when the session opens with an active draft (D9),
 * and when a proposal it asked for arrives while the chat is in front (U5).
 */
export function useAutomateArrival(
  s: SessionSummary | undefined,
  autoOn: boolean,
  autoView: AutomationView | null | undefined,
  activeWork: Tab | null,
): void {
  // D9 on wide screens: opening a session with an active automation draft brings Automate forward once.
  const d9 = useRef(new Set<string>());
  useEffect(() => {
    if (!s || !autoOn || !autoView) return;
    if (typeof matchMedia === 'function' && matchMedia(narrowQuery).matches) return;
    if (d9.current.has(s.id)) return;
    d9.current.add(s.id);
    if (automationTab.value?.sessionId === s.id) return;
    if (autoView.draft && draftInFront(autoView.draft)) {
      automationTab.value = { sessionId: s.id, tab: 'automate' };
    }
  }, [s?.id, autoOn, autoView]);

  // U5: Proposal arriving while viewing this session opens Automate if requested or first after send.
  const arrival = useRef<Map<string, string | null>>(new Map());
  useEffect(() => {
    if (!s || !autoOn || !autoView) return;
    const propId = autoView.draft?.proposal?.id ?? autoView.draft?.pieceProposal?.id ?? null;
    if (!arrival.current.has(s.id)) {
      arrival.current.set(s.id, propId);
      return;
    }
    if (!propId || propId === arrival.current.get(s.id)) return;
    arrival.current.set(s.id, propId);
    if (!takeAutomationAsk(s.id)) return;
    if (typeof matchMedia === 'function' && matchMedia(narrowQuery).matches) return;
    if (activeWork && activeWork !== 'chat') return;
    automationTab.value = { sessionId: s.id, tab: 'automate' };
  }, [autoView?.draft?.proposal?.id, autoView?.draft?.pieceProposal?.id, autoView?.sessionId, s?.id, autoOn, activeWork]);
}
