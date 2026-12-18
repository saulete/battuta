import { applyActivityDelta } from '../../src/shared/activity-delta.ts';
import type { ActivityChanges, ActivityView } from '../../src/shared/activity.ts';

/**
 * Actividad while the session works: the tab asks the server what changed since the revision it
 * holds, grouped, and merges the answer. The live stream only says «something happened in this
 * session» (pokes); nothing is computed here per event.
 */

/**
 * The tab's own clocks: an ask every `heartbeatMs` while the session works (subagents and hooks
 * write without a chat event); one ask at each of `tailMs` after it stops (Stop hooks and
 * background subagents write after the turn); new events said at most every `announceMs`.
 * An object, like the clock below (`liveClock`), so the product's timings live in one place.
 */
export const liveTiming = { heartbeatMs: 5000, tailMs: [2000, 10_000], announceMs: 15_000 };

export interface LiveClock {
  now(): number;
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realClock: LiveClock = {
  now: () => Date.now(),
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/**
 * The clock the Actividad tab runs on (its asks, last asks, heartbeat and news): the real one. An
 * object so a test can move it by hand instead of waiting.
 */
export const liveClock: LiveClock = { ...realClock };

/** `fn` every `ms` on `clock` until the returned function is called. */
export function every(clock: LiveClock, ms: number, fn: () => void): () => void {
  let handle: unknown = null;
  let stopped = false;
  const tick = () => { if (stopped) return; handle = clock.set(tick, ms); fn(); };
  handle = clock.set(tick, ms);
  return () => { stopped = true; clock.clear(handle); };
}

/**
 * Groups pokes into asks: the first goes at once, then at most one every `gapMs()` (read on each
 * ask: the server widens it for a big view), never two at once. A poke while an ask is out is one
 * more ask after it, however many came.
 */
export function liveRefresher(run: () => Promise<void>, opts: { gapMs: () => number; clock?: LiveClock }) {
  const clock = opts.clock ?? realClock;
  let last = Number.NEGATIVE_INFINITY;
  let busy = false;
  let dirty = false;
  /** An ask for «now» came while one was out: it goes as soon as that one is in. */
  let urgent = false;
  let stopped = false;
  let timer: unknown = null;
  const fire = () => {
    timer = null;
    if (stopped || busy || !dirty) return;
    dirty = false;
    urgent = false;
    busy = true;
    last = clock.now();
    void run().catch(() => {}).finally(() => { busy = false; schedule(); });
  };
  const schedule = () => {
    if (stopped || busy || timer !== null || !dirty) return;
    timer = clock.set(fire, urgent ? 0 : Math.max(0, last + opts.gapMs() - clock.now()));
  };
  return {
    /**
     * Something happened. `now` (the first read, «Actualizar») skips the gap but still waits for an
     * ask that is out.
     */
    poke(now = false): void {
      if (stopped) return;
      dirty = true;
      if (now) urgent = true;
      if (now && !busy) {
        if (timer !== null) clock.clear(timer);
        fire();
        return;
      }
      schedule();
    },
    stop(): void {
      stopped = true;
      if (timer !== null) clock.clear(timer);
      timer = null;
    },
  };
}

/**
 * The view after an answer: the same one when nothing changed, the delta applied to it, or the
 * whole new view. Null when the delta was made for another revision: ask for the whole view.
 */
export function nextActivity(prev: ActivityView | null, answer: ActivityChanges): ActivityView | null {
  if ('unchanged' in answer) return prev;
  if ('delta' in answer) return prev ? applyActivityDelta(prev, answer) : null;
  return answer;
}
