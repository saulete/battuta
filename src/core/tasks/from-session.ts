import type { Actor } from '../access.ts';
import { may } from './access.ts';
import { cleanTaskBlock, TaskError, type TaskStore } from './store.ts';
import type { TaskRunner } from './runner.ts';
import type { TaskTexts } from './prompt.ts';
import { TASK_BRIEF_MAX, TASK_CRITERIA_MAX, type TaskStage, type TaskView } from '../../shared/tasks.ts';

/** What «Convertir esta sesión en tarea» takes of the task service. */
export interface FromSessionDeps {
  store: TaskStore;
  runner: TaskRunner;
  tr: TaskTexts;
  personId: string;
  personActor: () => Actor;
  locked: <T>(id: string, fn: () => Promise<T>) => Promise<T>;
  withSession: (task: TaskView) => TaskView;
  watched: Set<string>;
}

/**
 * «Convertir esta sesión en tarea»: the task links the session before it is shown, with the
 * session's project and agent. The session is not started again, and this door is only the
 * person's: a session has no tool that adopts itself.
 */
export async function addFromSessionTask(d: FromSessionDeps, o: {
  sessionId: string; text: string; brief?: string | null; criteria?: string | null;
}, actor: Actor): Promise<TaskView> {
  // «Convertir esta sesión en tarea» is the person's: a session creates its own task with create_task.
  if (actor.kind !== 'person') throw new TaskError('forbidden');
  if (may({ personId: d.personId, actor, task: null, action: 'add' }) !== 'yes') throw new TaskError('forbidden');
  // Two clicks, two tabs or two people's requests at once make one task: the lookup and the
  // insert are under the session's own lock, never only around the write.
  return d.locked(`session:${o.sessionId}`, async () => {
    const s = d.runner.session(o.sessionId);
    if (!s) throw new TaskError('session-not-found');
    // One task per session, also after «Pedir cambios» moved the link to another session: the
    // origin stays and answers for the old one, so converting it again never makes a second task.
    const already = await d.store.bySession(o.sessionId, d.personActor())
      ?? await d.store.byOriginSession(o.sessionId, d.personActor());
    if (already) return d.withSession(already);
    // A session closed before its first turn is a start that failed, not a task «En marcha»:
    // the task goes to Backlog with the named error and no link, as the loop does.
    const startFailed = !!s.startError || (s.status !== 'open' && s.lastTurnOk === null);
    const detail = s.startError ?? 'session-closed';
    const stage: TaskStage = startFailed ? 'backlog' : s.status === 'open' && s.asks > 0 ? 'waiting' : 'running';
    const t = await d.store.add(o.text, {
      project: s.projectPath || s.cwd,
      assistant: s.assistant,
      ...(o.brief ? { brief: cleanTaskBlock(o.brief).slice(0, TASK_BRIEF_MAX) } : {}),
      ...(o.criteria ? { criteria: cleanTaskBlock(o.criteria).slice(0, TASK_CRITERIA_MAX) } : {}),
      originSessionId: s.id,
      ...(startFailed ? { stage, startError: detail } : { sessionId: s.id, stage }),
    }, actor);
    if (startFailed) {
      await d.store.note(t.id, 'start-failed', actor, detail);
    } else {
      d.watched.add(s.id);
      await d.store.note(t.id, 'started', actor, d.tr('tasks.session.fromSession'));
    }
    return d.withSession(t);
  });
}
