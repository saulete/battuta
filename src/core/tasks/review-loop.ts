import type { Actor } from '../access.ts';
import { cleanTaskBlock, filesOf, TaskError, type TaskStore } from './store.ts';
import { deliveryAsksReview } from './review.ts';
import type { TaskTexts } from './prompt.ts';
import { canTransition, stageAfter, TASK_SUMMARY_MAX, type TaskDeliveryFile, type TaskView } from '../../shared/tasks.ts';

/** What the delivery and the review loop take of the task service. */
export interface ReviewLoopDeps {
  store: TaskStore;
  tr: TaskTexts;
  now: () => number;
  handOver: (sessionId: string) => Promise<TaskDeliveryFile[]>;
  personActor: () => Actor;
  assert: (id: string, actor: Actor, action: 'deliver' | 'accept' | 'complete') => Promise<TaskView>;
  locked: <T>(id: string, fn: () => Promise<T>) => Promise<T>;
  mayClose: (task: Pick<TaskView, 'sessionId'>, actor: Actor) => void;
  daughterOf: (task: Pick<TaskView, 'sessionId'>, actor: Actor) => boolean;
  closeTaskSession: (task: Pick<TaskView, 'sessionId'>, actor: Actor) => Promise<void>;
  withSession: (task: TaskView) => TaskView;
}

/**
 * Delivered: the agent's `deliver_task`, or the person's «Pasar a revisión». The files are never a
 * list of paths the caller names: they are what the task's session handed over, in the register.
 * It asks for review when the person sent it, when the session asked with `review: true`, or when
 * the task's last start was the person's «Empezar» (or a return with «Pedir cambios»); otherwise
 * the delivery stays in its stage, visible in the table and the panel.
 */
export async function deliverTask(d: ReviewLoopDeps, id: string, o: { summary?: string; review?: boolean }, actor: Actor): Promise<TaskView> {
  return d.locked(id, async () => {
    const task = await d.assert(id, actor, 'deliver');
    if (!canTransition(task.stage, 'deliver')) throw new TaskError('not-in-review');
    const review = actor.kind === 'person' || o.review === true
      || deliveryAsksReview(await d.store.lastStart(id, d.personActor()));
    const given = cleanTaskBlock(o.summary ?? '');
    // «Pasar a revisión» without a new summary keeps what the session delivered.
    const kept = task.delivery && !given ? task.delivery : null;
    const summary = (kept ? kept.summary : given) || d.tr('tasks.session.deliveredFromTask');
    const files = kept ? kept.files : filesOf(task.sessionId ? await d.handOver(task.sessionId).catch(() => []) : []);
    const at = d.now();
    const delivery = JSON.stringify({ summary: summary.slice(0, TASK_SUMMARY_MAX), files, at });
    const t = await d.store.update(id, { stage: review ? 'review' : task.stage, done: false, doneAt: null, delivery, startError: null }, {
      actor, action: 'delivered', note: summary, placed: true,
    });
    return d.withSession(t);
  });
}

/** Aceptar: the task is Hecha and its session closes with it. */
export async function acceptTask(d: ReviewLoopDeps, id: string, actor: Actor): Promise<TaskView> {
  return d.locked(id, async () => {
    const task = await d.assert(id, actor, 'accept');
    const next = stageAfter(task.stage, 'accept');
    if (!next) throw new TaskError('not-in-review');
    const t = await d.store.update(id, { stage: next, done: true, doneAt: d.now() }, { actor, action: 'accepted', note: task.delivery?.summary ?? null, placed: true });
    await d.closeTaskSession(task, actor);
    return d.withSession(t);
  });
}

/**
 * Completar: the task is done, with no review in between. A delivery, if there is one, stays as
 * what it returned. The person's completion closes the task's session; a session completing its
 * own task does not close itself; the coordinator that answers for an open daughter may close it
 * only while its team is on.
 */
export async function completeTask(d: ReviewLoopDeps, id: string, actor: Actor): Promise<TaskView> {
  return d.locked(id, async () => {
    const task = await d.assert(id, actor, 'complete');
    const next = stageAfter(task.stage, 'complete');
    if (!next) throw new TaskError('not-startable');
    d.mayClose(task, actor);
    const t = await d.store.update(id, { stage: next, done: true, doneAt: d.now() }, {
      actor, action: 'completed', note: task.delivery?.summary ?? null, placed: true,
    });
    // The person, or the coordinator that handed the task to a daughter, closes it: it stops
    // counting in the team's brakes. A daughter completing its own task does not close itself.
    if (actor.kind === 'person' || d.daughterOf(task, actor)) await d.closeTaskSession(task, actor);
    return d.withSession(t);
  });
}
