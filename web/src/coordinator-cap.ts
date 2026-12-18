import { signal } from '@preact/signals';
import { api } from './api.ts';
import { showToast } from './toast.ts';
import type { SessionSummary } from '../../src/shared/api.ts';
import type { Key, T } from '../../src/shared/i18n/t.ts';
import { officeKey } from './modules.ts';

/** The cap on each coordinator session (spec 6): messages counted since the user last took part. */
export type CapView = Record<string, { sent: number; max: number; reached: boolean }>;
export const coordinatorCap = signal<CapView>({});

export async function loadCoordinatorCap(): Promise<void> {
  coordinatorCap.value = await api.coordination.view();
}

/** A coordinator that waits for «Seguir», with what it holds and how far it counted. */
export type CapWait = { s: SessionSummary; held: number; sent: number; max: number };

/**
 * The coordinator, if it waits for «Seguir»: at the cap, or with answers the cap held in its queue.
 * From the queue too, so after a restart (the counter starts at zero, the held answers stay) the card
 * still shows and nothing waits unseen.
 */
export function capWaitOf(s: SessionSummary, cap: CapView): CapWait | null {
  if (s.status !== 'open') return null;
  const held = s.queue.filter((q) => q.heldBy === 'cap').length;
  if (!cap[s.id]?.reached && !held) return null;
  return { s, held, sent: cap[s.id]?.sent ?? 0, max: cap[s.id]?.max ?? 0 };
}

/** The coordinators that wait for «Seguir» (see `capWaitOf`). */
export function waitingForSeguir(all: readonly SessionSummary[], cap: CapView): CapWait[] {
  return all.map((s) => capWaitOf(s, cap)).filter((w): w is CapWait => w !== null);
}

/**
 * Why «Seguir» cannot deliver now, or null: finishing outside Battuta, or also open there. The
 * server would let the held answers out of the hold but not send them now: maybe later (when that
 * process ends and Battuta's starts again), maybe not until something else wakes the session, and
 * meanwhile they would wait in its queue with no card saying so. So it stays off and says why;
 * once the session can be written to again, «Seguir» sends them.
 */
export function capOffReason(s: Pick<SessionSummary, 'state' | 'alsoOutside'>): Key | null {
  return s.state === 'orphan' ? 'cap.offOrphan' : s.alsoOutside ? officeKey('cap.offAlsoOutside', 'cap.offAlsoOutsideOffice') : null;
}

/** What it says: the cap reached, or only answers held (after a restart the count is back to zero). */
export function capPhrase(tr: T, w: CapWait): string {
  return w.sent >= w.max && w.max > 0 ? tr('cap.phrase', { n: w.max }) : tr('cap.phraseHeld');
}

/**
 * «Seguir»: the count starts again and what it held goes. Nothing is taken off the screen here: the
 * server's update does that; a failure is said in a toast.
 */
export async function continueCoordinator(tr: T, s: SessionSummary): Promise<void> {
  try {
    await api.coordination.continue(s.id);
    showToast(tr('cap.continued', { name: s.name }));
  } catch (e) {
    showToast(tr('files.failed', { detail: e instanceof Error ? e.message : '' }));
  }
}
