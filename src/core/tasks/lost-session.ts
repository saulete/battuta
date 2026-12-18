import type { Actor } from '../access.ts';
import type { TaskRunner } from './runner.ts';
import { keepDeliveryForReview } from './review.ts';
import type { TaskStore } from './store.ts';
import type { TaskView } from '../../shared/tasks.ts';

/** What a lost-session path takes of the task service: its store, its sessions and its lock. */
export interface LostSessionDeps {
  store: TaskStore;
  runner: TaskRunner;
  personActor: () => Actor;
  locked: <T>(id: string, fn: () => Promise<T>) => Promise<T>;
}

/**
 * The work is never lost: a delivery goes to review with its reason; without one, the task goes
 * back to Backlog with the reason that failed it.
 */
async function keepOrBacklog(d: LostSessionDeps, task: TaskView, detail: string, actor: Actor): Promise<boolean> {
  if (task.delivery) {
    await keepDeliveryForReview(d.store, task.id, detail, actor);
    return true;
  }
  await d.store.update(task.id, {
    stage: 'backlog', done: false, doneAt: null, sessionId: null, delivery: null, startError: detail,
  }, { actor, action: 'start-failed', note: detail });
  return true;
}

/**
 * A task whose linked session is no longer known: Backlog with why, not a ghost with no card.
 * If it had delivered, it goes to review with the delivery, so the work is never lost.
 */
export async function missingSession(d: LostSessionDeps, task: TaskView): Promise<boolean> {
  if (task.stage !== 'running' && task.stage !== 'waiting') return false;
  return d.locked(task.id, async () => {
    const now = await d.store.one(task.id, d.personActor());
    if (!now || !now.sessionId || now.stage !== 'running' && now.stage !== 'waiting') return false;
    if (d.runner.session(now.sessionId)) return false;
    return keepOrBacklog(d, now, 'session-missing', d.personActor());
  });
}

/**
 * Its session was removed: a task that was running comes back to Backlog with why, or to review
 * with its delivery when it had already delivered.
 */
export async function sessionRemoved(d: LostSessionDeps, sessionId: string): Promise<boolean> {
  const found = await d.store.bySession(sessionId, d.personActor());
  if (!found) return false;
  return d.locked(found.id, async () => {
    const task = await d.store.bySession(sessionId, d.personActor());
    if (!task || task.stage !== 'running' && task.stage !== 'waiting') return false;
    return keepOrBacklog(d, task, 'session-removed', d.personActor());
  });
}

/**
 * A start that failed after being linked, or a session closed before its first turn: the same
 * delivery-or-Backlog rule, with the session as the actor.
 */
export async function sessionStartFailed(d: LostSessionDeps, task: TaskView, actor: Actor, detail: string): Promise<boolean> {
  return keepOrBacklog(d, task, detail, actor);
}
