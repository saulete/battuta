/**
 * «Something happened in this session»: the live stream (events.ts) pulses a session for each of
 * its chat events and summaries, and every session after a reconnection or a restart (the stream
 * may have missed some). A view that follows a session, like Actividad, listens here instead of
 * opening a stream of its own; with nobody listening, a pulse costs a map lookup.
 */
const listeners = new Map<string, Set<() => void>>();
const everyone = new Set<() => void>();

export function onSessionPulse(sessionId: string, fn: () => void): () => void {
  const set = listeners.get(sessionId) ?? new Set();
  set.add(fn);
  listeners.set(sessionId, set);
  everyone.add(fn);
  return () => {
    set.delete(fn);
    everyone.delete(fn);
    if (!set.size) listeners.delete(sessionId);
  };
}

export function pulse(sessionId: string): void {
  for (const fn of listeners.get(sessionId) ?? []) fn();
}

export function pulseAll(): void {
  for (const fn of everyone) fn();
}
