import { useEffect, useRef } from 'preact/hooks';
import type { SessionSummary } from '../../../../src/shared/api.ts';
import { api } from '../../api.ts';
import { attention } from '../../attention.ts';
import { wroteIn } from '../../components/composer/session-state.ts';
import { moveDeliverables, pendingDeliverables } from '../../deliverables-turn.ts';
import { isBusy, sessionById, sessions } from '../../sessions.ts';
import { now } from '../../store.ts';
import { setAsideOnLeave, takeOpenedFromTurn } from '../../turn-blocks.ts';
import { userActed } from '../../user-acted.ts';
import { openedStopped, watchedEnd } from './shared.ts';

/**
 * What leaving the session marks: seen, or set aside in «Para luego» when it was opened from Te toca
 * (spec 6). Also notes a turn watched to its end, for `FinishedCard`.
 *
 * Called on every render, before the screen's early returns: `openedStopped` is written here during
 * the render and read when the effect cleans up.
 */
export function useLeaveMarks(s: SessionSummary | undefined, sessionId: string): void {
  // Mark-seen / unanswered-on-leave: only a chat opened from Te toca goes to «Para luego» (spec 6).
  if (s && !openedStopped.has(s.id)) {
    openedStopped.set(s.id, takeOpenedFromTurn(s.id) && setAsideOnLeave(s, attention(sessions.value, now.value).expired.has(s.id)));
  }
  const lastBusy = useRef<{ id: string; busy: boolean } | null>(null);
  if (s) {
    const busy = isBusy(s);
    if (lastBusy.current?.id === s.id && lastBusy.current.busy && !busy && !document.hidden && s.lastTurnAt) {
      watchedEnd.set(s.id, s.lastTurnAt);
    }
    lastBusy.current = { id: s.id, busy };
  }
  useEffect(() => {
    let viewed = !document.hidden;
    wroteIn.delete(sessionId);
    const look = () => {
      if (!document.hidden) viewed = true;
    };
    document.addEventListener('visibilitychange', look);
    return () => {
      document.removeEventListener('visibilitychange', look);
      const left = openedStopped.get(sessionId) === true && !wroteIn.has(sessionId);
      openedStopped.delete(sessionId);
      // A second click on the row of the chat already open marked it again: forget it on leaving, so
      // it never sends a later visit from elsewhere to «Para luego».
      takeOpenedFromTurn(sessionId);
      const stillUnseen = !!sessionById(sessionId)?.unseen;
      if (viewed && stillUnseen && userActed.value) {
        // What the turn showed goes with it, as «Para luego» and «Ya está» in the chat do: set aside
        // with it, or seen with it (it stays new in Entregables). Never a second row of the same
        // session; the files move first, so the turn never leaves them behind for a moment.
        const shown = pendingDeliverables.value.filter((d) => d.sessionId === sessionId && d.state === 'new').map((d) => d.id);
        const files = shown.length ? (left ? moveDeliverables({ ids: shown }, 'later') : api.deliverableState({ ids: shown }, 'glimpsed')) : Promise.resolve();
        void files.catch(() => {}).then(() => api.markSeen(sessionId, left)).catch(() => {});
      }
    };
  }, [sessionId]);
}
