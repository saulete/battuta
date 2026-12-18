import { useEffect, useRef } from 'preact/hooks';
import type { SessionSummary } from '../../../../src/shared/api.ts';
import type { ChatItem } from '../../../../src/shared/chat.ts';
import { automationLocked, automationLockedAt, automationLockedBefore, unlockAutomation } from '../../automation.ts';
import { isBusy } from '../../sessions.ts';

/**
 * Frees the automation form of the session on screen once the turn that reads its message ends.
 *
 * The form waits for the turn that reads the message it went with. A message written «Ahora»
 * into a turn already running stays on its way until the engine takes it, maybe only after that
 * turn ends: until then no turn counts, and once taken only one that ends after it. A message that
 * failed (its process closed) is read by no turn: the form is free.
 */
export function useAutomationLock(s: SessionSummary | undefined, sessionId: string, items: ChatItem[] | undefined): void {
  const sawBusy = useRef(new Set<string>());
  // Only the person's messages sent since the lock (the one with the form): an older one that failed
  // or was left on its way says nothing of this turn. Looked at only while the form waits: a long
  // chat is not walked on every render.
  const before = automationLockedBefore[sessionId];
  const mine = automationLocked.value[sessionId]
    ? (items ?? []).filter((x): x is Extract<ChatItem, { kind: 'user' }> => x.kind === 'user' && x.origin === 'human' && !before?.has(x.id))
    : [];
  // Taken by the engine (with a queue it echoed as one): no longer on its way.
  const onItsWay = mine.some((x) => x.pending && !x.taken && !x.failed);
  const lastFailed = !!mine.at(-1)?.failed;
  const waitedTake = useRef(new Set<string>());
  useEffect(() => {
    if (!s) return;
    if (!automationLocked.value[s.id]) {
      sawBusy.current.delete(s.id);
      waitedTake.current.delete(s.id);
      return;
    }
    if (s.status !== 'open' || lastFailed) {
      sawBusy.current.delete(s.id);
      waitedTake.current.delete(s.id);
      unlockAutomation(s.id);
      return;
    }
    if (onItsWay) {
      sawBusy.current.delete(s.id);
      waitedTake.current.add(s.id);
      return;
    }
    if (waitedTake.current.delete(s.id)) automationLockedAt[s.id] = Math.max(automationLockedAt[s.id] ?? 0, s.lastTurnAt ?? 0);
    if (isBusy(s)) {
      sawBusy.current.add(s.id);
      return;
    }
    const ended = (s.lastTurnAt ?? 0) > (automationLockedAt[s.id] ?? Infinity);
    if (sawBusy.current.has(s.id) || ended) {
      sawBusy.current.delete(s.id);
      unlockAutomation(s.id);
    }
  }, [s?.id, s?.state, s?.status, s?.lastTurnAt, automationLocked.value[sessionId], onItsWay, lastFailed]);
}
