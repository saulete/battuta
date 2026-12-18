import type { Actor } from '../access.ts';
import { cleanTaskBlock, TaskError, type TaskStore } from './store.ts';
import { changesPrompt, type TaskTexts } from './prompt.ts';
import { changesSite } from './site.ts';
import { TaskRunnerError, type TaskRunner } from './runner.ts';
import { canTransition, TASK_EVENT_NOTE_MAX, taskEventNote, taskWorktreeName, type TaskView } from '../../shared/tasks.ts';

/** What «Pedir cambios» and «Continuar» take of the task service. */
/** The history line of changes a new session takes: the cut leaves room for the note that says so. */
const newSessionNote = (reason: string, said: string): string => `${taskEventNote(reason, TASK_EVENT_NOTE_MAX - said.length - 3)}\n(${said})`;

export interface ChangesDeps {
  store: TaskStore;
  runner: TaskRunner;
  tr: TaskTexts;
  now: () => number;
  personActor: () => Actor;
  assert: (id: string, actor: Actor, action: 'changes' | 'change') => Promise<TaskView>;
  locked: <T>(id: string, fn: () => Promise<T>) => Promise<T>;
  closeTaskSession: (task: Pick<TaskView, 'sessionId'>, actor: Actor) => Promise<void>;
  withSession: (task: TaskView) => TaskView;
  assertSliceRoom: (task: TaskView) => Promise<void>;
  watched: Set<string>;
  log: (e: unknown) => void;
}

/**
 * Pedir cambios: always to the same session; only a failed send opens a new one, with the brief,
 * the previous delivery and the reason. The previous delivery is passed in the message and then
 * cleared: a turn that ends without a new delivery is «Sin entregar».
 */
export async function requestChangesTask(d: ChangesDeps, id: string, note: string, actor: Actor): Promise<TaskView> {
  return d.locked(id, async () => {
    const task = await d.assert(id, actor, 'changes');
    if (!canTransition(task.stage, 'changes')) throw new TaskError('not-in-review');
    const reason = cleanTaskBlock(note ?? '');
    if (!reason) throw new TaskError('note-required');
    const parent = task.parentId ? await d.store.one(task.parentId, d.personActor()) : null;
    const text = changesPrompt(task, reason, d.tr, parent);
    const s = task.sessionId ? d.runner.session(task.sessionId) : null;
    const alive = s ? await d.runner.folderExists(s.cwd) : false;
    if (s && alive) {
      try {
        await d.runner.send(s.id, text, 'after');
        const t = await d.store.update(id, { stage: 'running', done: false, doneAt: null, delivery: null, startError: null }, { actor, action: 'changes', note: reason, placed: true });
        return d.withSession(t);
      } catch {
        // The send failed as planned: a new session takes it below.
      }
    }
    // The old session is closed before the new one opens: also when its folder is already gone.
    if (s) await d.closeTaskSession({ sessionId: s.id }, actor);
    const project = task.project;
    if (!project) {
      await d.store.note(id, 'changes-failed', actor, 'no session and no project');
      throw new TaskError('project-required');
    }
    const previous = task.delivery ? JSON.stringify(task.delivery) : null;
    if (parent) await d.assertSliceRoom(task);
    // A top-level task whose session worked in a worktree keeps it if it is still there and free;
    // otherwise, like a slice that cannot have one, it opens in the project's folder. A new
    // session for a slice gets a worktree of its own when the place rule allows it.
    const site = await changesSite({
      parent: !!parent,
      project,
      name: `${taskWorktreeName(task.text, task.id).slice(0, 32)}-${d.now().toString(36).slice(-6)}`,
      previousWorktree: s?.worktree ?? null,
      ...(d.runner.worktreeReady ? { ready: (path: string) => d.runner.worktreeReady!(path) } : {}),
      ...(d.runner.existingWorktree ? { existing: (projectPath: string, name: string) => d.runner.existingWorktree!(projectPath, name) } : {}),
    });
    let made: string | null = null;
    try {
      await d.runner.start({
        cwd: site.cwd, text, name: d.tr('tasks.session.changesName', { text: task.text }).slice(0, 80), assistant: task.assistant, model: task.model,
        ...(site.existingWorktree ? { existingWorktree: site.existingWorktree } : site.worktree ? { worktree: site.worktree } : {}),
        beforeFirstTurn: async (sessionId) => {
          made = sessionId;
          d.watched.add(sessionId);
          await d.store.update(id, { sessionId, stage: 'running', done: false, doneAt: null, delivery: null, startError: null }, {
            actor, action: 'changes', note: newSessionNote(reason, d.tr('tasks.session.newSession')), placed: true,
          });
        },
      });
    } catch (e) {
      if (made) await d.runner.abandon(made).catch((err: unknown) => d.log(err));
      const detail = e instanceof TaskRunnerError ? e.code : e instanceof Error ? e.name : 'error';
      // Back to the review it came from, with its previous delivery and the error.
      await d.store.update(id, { stage: 'review', done: false, doneAt: null, sessionId: null, delivery: previous, startError: detail }, { actor, action: 'changes-failed', note: detail });
      throw new TaskError('start-failed', detail);
    }
    const t = await d.store.one(id, d.personActor());
    if (!t) throw new TaskError('not-found');
    return d.withSession(t);
  });
}

/** Continuar: the person sends a failed turn on in the same session; the delivery stays empty. */
export async function continueTask(d: ChangesDeps, id: string, actor: Actor): Promise<TaskView> {
  return d.locked(id, async () => {
    const task = await d.assert(id, actor, 'change');
    if (task.stage !== 'running' && task.stage !== 'waiting') throw new TaskError('not-startable');
    const s = task.sessionId ? d.runner.session(task.sessionId) : null;
    if (!s) throw new TaskError('not-found');
    try {
      await d.runner.send(s.id, d.tr('tasks.session.continue'), 'after');
    } catch (e) {
      throw new TaskError('start-failed', e instanceof TaskRunnerError ? e.code : 'unknown');
    }
    const t = await d.store.update(id, { stage: 'running', done: false, doneAt: null, delivery: null, startError: null }, { actor, action: 'stage', note: 'continued', placed: true });
    return d.withSession(t);
  });
}
