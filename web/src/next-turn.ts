import { buildTurnRows } from './inbox/index.ts';
import { hasBlockingOverlay, isTypingEvent } from './list-keys.ts';
import { openSession, route, routeId, t } from './store.ts';
import { showToast } from './toast.ts';

/**
 * Alt+J, from any screen, goes to the next session that waits for the person, in Te toca's
 * order (the ones who ask, then the finished ones not seen yet). Pressing it again goes on, and
 * from the last one it wraps to the first. It is a combination, not a letter, so it still works
 * with the one-letter shortcuts off; it never acts while typing or under a dialog.
 *
 * `e.code` is the physical key: on a Mac or a Spanish keyboard, Option+J writes another character,
 * but the key is still KeyJ.
 */
export function waitingSessionIds(rows: ReturnType<typeof buildTurnRows> = buildTurnRows(null)): string[] {
  const ids: string[] = [];
  for (const entry of [...rows.waitingEntries, ...rows.seeEntriesList]) {
    if (entry.target.kind === 'session' && !ids.includes(entry.target.sessionId)) ids.push(entry.target.sessionId);
  }
  return ids;
}

/** The next session in that order: after the one on screen, or the first; null when there is no other. */
export function nextTurnTarget(ids: readonly string[], current: string | null): string | null {
  if (!ids.length) return null;
  const at = current ? ids.indexOf(current) : -1;
  if (at < 0) return ids[0]!;
  if (ids.length === 1) return null;
  return ids[(at + 1) % ids.length]!;
}

export type NextTurnAction = { kind: 'open'; id: string } | { kind: 'only' } | { kind: 'none' };

/** What Alt+J does, or null when the key is not its own or the person is typing/under an overlay. */
export function nextTurnFor(e: Pick<KeyboardEvent, 'code' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'repeat' | 'defaultPrevented'>, ids: readonly string[], current: string | null): NextTurnAction | null {
  if (e.defaultPrevented || e.repeat || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.code !== 'KeyJ') return null;
  if (isTypingEvent(e as KeyboardEvent) || hasBlockingOverlay()) return null;
  const id = nextTurnTarget(ids, current);
  if (id) return { kind: 'open', id };
  return current && ids.length === 1 && ids[0] === current ? { kind: 'only' } : { kind: 'none' };
}

/** Installs the shortcut for the life of the page; returns how to take it out (tests). */
export function installNextTurnShortcut(): () => void {
  const onKey = (e: KeyboardEvent) => {
    const action = nextTurnFor(e, waitingSessionIds(), route.value === 'session' ? routeId.value : null);
    if (!action) return;
    e.preventDefault();
    if (action.kind === 'none') { showToast(t.value('nextTurn.none')); return; }
    if (action.kind === 'only') { showToast(t.value('nextTurn.only')); return; }
    openSession(action.id);
  };
  window.addEventListener('keydown', onKey);
  return () => window.removeEventListener('keydown', onKey);
}
