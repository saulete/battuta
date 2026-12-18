import type { Actor } from '../access.ts';
import type { TaskEventView } from '../../shared/tasks.ts';
import type { TaskStore } from './store.ts';

/**
 * Whether a delivery asks the person for review, from the task's last start: the person's
 * «Empezar» (`started` with the person as actor) or a return from review with «Pedir cambios».
 * A task started or taken by a session keeps its stage. With no start in the history — an old row,
 * or a history trimmed to its last events — the answer is review, as it always was.
 */
export function deliveryAsksReview(lastStart: TaskEventView | null): boolean {
  if (!lastStart) return true;
  if (lastStart.action === 'changes') return true;
  return lastStart.action === 'started' && lastStart.actor.kind === 'person';
}

/**
 * A start that failed after the task had delivered does not lose the delivery: the task goes to
 * review, which is where the person can see and close the work nobody else will finish.
 */
export async function keepDeliveryForReview(store: TaskStore, id: string, detail: string, actor: Actor): Promise<void> {
  await store.update(id, { stage: 'review', done: false, doneAt: null, startError: null }, { actor, action: 'stage', note: detail });
}
