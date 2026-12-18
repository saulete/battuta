import type { Actor } from '../access.ts';
import type { PermissionMode } from '../../shared/events.ts';
import { cleanTaskBlock, TaskError, type TaskStore } from './store.ts';
import { startPrompt, type TaskTexts } from './prompt.ts';
import { TaskRunnerError, type TaskRunner, type TaskSessionInfo, type TaskTeam } from './runner.ts';
import { canTransition, taskWorktreeName, TASK_MODEL_MAX, type TaskView } from '../../shared/tasks.ts';
import { taskWorktreeSite } from './site.ts';

/** What Empezar uses of the facade: the store, the sessions and the rules it shares with it. */
export interface StartDeps {
  store: TaskStore;
  runner: TaskRunner;
  tr: TaskTexts;
  /** The team's door: a daughter when the caller's team is on. */
  team?: TaskTeam;
  personActor: () => Actor;
  assert: (id: string, actor: Actor, action: 'start') => Promise<TaskView>;
  checkedProject: (project: string | null | undefined, actor: Actor) => Promise<string | null>;
  checkedExistingProject: (project: string | null | undefined) => string | null;
  projectOf: (actor: Actor) => string | null;
  locked: <T>(id: string, fn: () => Promise<T>) => Promise<T>;
  withSession: (task: TaskView) => TaskView;
  sessionActor: (id: string) => Actor;
  assertSliceRoom: (task: TaskView) => Promise<void>;
  assertOpenRoom: () => Promise<void>;
  watched: Set<string>;
  log: (e: unknown) => void;
}

export interface StartOptions {
  project: string;
  assistant?: string | null;
  model?: string | null;
  key?: string;
  /** A daughter of the calling session, when its team is on. */
  parentSession?: boolean;
  /**
   * The daughter's mode; without it, the calling session's own. Bypass only from a session in it
   * (the team's `bypass-limit`). A session that is not a daughter ignores it and starts in Manual.
   */
  permissionMode?: PermissionMode;
}

/** Empezar's answer: the task, whether it opened a session, and why it was not a daughter when asked. */
export interface TaskStartView extends TaskView {
  /** False when the call answered a session already linked instead of opening one. */
  createdSession?: boolean;
  /** True only when this call opened the session as a daughter of the caller. */
  daughter?: boolean;
  startNotice?: 'team-off';
}

/**
 * Empezar: one session for the task, linked before its first turn. The key settles a lost answer:
 * the same key on the same task answers the session already made, never a second one.
 */
export async function startTask(d: StartDeps, id: string, o: StartOptions, actor: Actor): Promise<TaskStartView> {
  return d.locked(id, async () => {
    const key = o.key ? o.key.slice(0, 100) : null;
    // The same key answers the session already made, also when the task now points to a daughter
    // that is not this caller: a lost answer must not open a second session.
    const personId = d.personActor().id;
    const samePerson = actor.kind === 'person' ? actor.id === personId : actor.for === personId;
    if (key && samePerson) {
      const known = await d.store.one(id, d.personActor());
      const alreadyLinked = known && known.sessionId && (known.stage === 'running' || known.stage === 'waiting' || known.stage === 'review');
      if (known && alreadyLinked && await d.store.startKey(id, d.personActor()) === key) {
        return { ...d.withSession(known), createdSession: false, daughter: false };
      }
    }
    const task = await d.assert(id, actor, 'start');
    // A feature is a container: it has no session of its own, only its slices do.
    if (task.isParent) throw new TaskError('has-children');
    const linked = task.sessionId && (task.stage === 'running' || task.stage === 'waiting' || task.stage === 'review');
    if (linked) return { ...d.withSession(task), createdSession: false, daughter: false };
    if (!canTransition(task.stage, 'start')) throw new TaskError('not-startable');
    const parent = task.parentId ? await d.store.one(task.parentId, d.personActor()) : null;
    if (task.parentId && !parent) throw new TaskError('not-found');
    // A slice works in its feature's project; a task with a project keeps it. Only a project the
    // person chooses here (a task with none) goes through the strict choice; a project already
    // saved in the task may be one that is no longer registered (old data).
    const savedProject = parent?.project ?? task.project ?? null;
    const chosen = savedProject ?? (actor.kind === 'session' ? d.projectOf(actor) : o.project);
    const project = savedProject
      ? (actor.kind === 'session' ? await d.checkedProject(savedProject, actor) : d.checkedExistingProject(savedProject))
      : await d.checkedProject(chosen ?? '', actor);
    if (!project) throw new TaskError('project-required');
    // A daughter only exists with the caller's team on. Off, the task starts as any other session
    // and the answer says why it is not a daughter; the brakes that refuse are not fallen back from.
    const askedDaughter = !!o.parentSession && actor.kind === 'session' && !!d.team;
    let daughter = askedDaughter && d.team!.enabled(actor.id);
    let notice: 'team-off' | undefined = askedDaughter && !daughter ? 'team-off' : undefined;
    // A slice's own cap and the open-daughters brake apply on every start. A top-level daughter
    // also passes the open brake; a normal top-level session is not part of it. A brake that
    // refuses leaves the task in Backlog with its named error, like a brake of the team.
    const assertRoom = async (recordFailure = true): Promise<void> => {
      try {
        if (parent) await d.assertSliceRoom(task);
        else if (daughter) await d.assertOpenRoom();
      } catch (e) {
        if (recordFailure && e instanceof TaskError && e.code === 'open-children') {
          await d.store.update(id, { stage: 'backlog', done: false, doneAt: null, startError: 'open-children', sessionId: null, delivery: null }, { actor, action: 'start-failed', note: 'open-children' });
        }
        throw e;
      }
    };
    await assertRoom();
    const brief = task.brief;
    const criteria = task.criteria;
    const assistant = o.assistant ? cleanTaskBlock(o.assistant).slice(0, 40) : task.assistant;
    const model = o.model ? cleanTaskBlock(o.model).slice(0, TASK_MODEL_MAX) : task.model;
    const fields: Record<string, string | number | boolean | null> = { project, startError: null, startKey: key };
    if (brief) fields.brief = brief;
    if (criteria) fields.criteria = criteria;
    if (assistant) fields.assistant = assistant;
    if (model) fields.model = model;
    await d.store.update(id, fields, { actor });
    // A slice and a daughter need their own space: a Battuta worktree when the project is git and
    // the Worktrees and Control de versiones modules are on, and the project's folder otherwise.
    // A task of its own works in the project's folder.
    const baseName = taskWorktreeName(task.text, task.id);
    const site = await taskWorktreeSite({
      needsSpace: !!parent || daughter,
      project,
      name: baseName,
      ...(d.runner.worktreeReady ? { ready: (path: string) => d.runner.worktreeReady!(path) } : {}),
    });
    const worktree = site.worktree;
    const reuseWorktree = !!worktree && daughter;
    const text = startPrompt({ text: task.text, brief, criteria }, d.tr, parent);
    const name = task.text.slice(0, 80);
    let made: string | null = null;
    const beforeFirstTurn = async (sessionId: string): Promise<void> => {
      made = sessionId;
      // Watched before the first turn: an event published while it starts is not lost.
      d.watched.add(sessionId);
      await d.store.update(id, { sessionId, stage: 'running', done: false, doneAt: null, delivery: null, startError: null }, {
        actor, action: 'started', note: project, placed: true,
      });
    };
    try {
      if (daughter) {
        try {
          let attempt = 1;
          for (;;) {
            try {
              await d.team!.create({
                parentId: actor.id, cwd: project, text, name, assistant, model,
                ...(o.permissionMode ? { permissionMode: o.permissionMode } : {}),
                ...(worktree ? { worktree: attemptName(worktree, attempt), reuseWorktree } : {}), beforeFirstTurn,
              });
              break;
            } catch (e) {
              // The branch of the first attempt can stay after its worktree is gone: a new name.
              const code = codeOf(e);
              const message = e instanceof Error ? e.message : '';
              const taken = code === 'worktree-name-taken' || code === 'name-taken' || message === 'name-taken' || message === 'branch-taken';
              if (!made && worktree && taken && attempt < 3) { attempt++; continue; }
              throw e;
            }
          }
        } catch (e) {
          // Off between the check and the launch: it still starts, alone, and the answer says so.
          if (codeOf(e) !== 'team-off') throw e;
          daughter = false;
          notice = 'team-off';
          await assertRoom(false);
          await d.runner.start({
            cwd: project, text, name, assistant, model,
            ...(worktree ? { worktree } : {}), beforeFirstTurn,
          });
        }
      } else {
        let attempt = 1;
        for (;;) {
          const named = worktree ? attemptName(worktree, attempt) : undefined;
          const reuse = named
            ? await d.runner.existingWorktree?.(project, named).catch(() => null) ?? null
            : null;
          try {
            await d.runner.start({
              cwd: reuse?.cwd ?? project, text, name, assistant, model,
              ...(reuse ? { existingWorktree: reuse.name } : named ? { worktree: named } : {}),
              beforeFirstTurn,
            });
            break;
          } catch (e) {
            const code = codeOf(e);
            const message = e instanceof Error ? e.message : '';
            const taken = code === 'worktree-name-taken' || code === 'name-taken' || message === 'name-taken' || message === 'branch-taken';
            if (!made && !reuse && named && taken && attempt < 3) { attempt++; continue; }
            throw e;
          }
        }
      }
    } catch (e) {
      if (made) await d.runner.abandon(made).catch((err: unknown) => d.log(err));
      const detail = codeOf(e) ?? (e instanceof TaskRunnerError ? e.code : e instanceof Error ? e.name : 'error');
      await d.store.update(id, { stage: 'backlog', done: false, doneAt: null, startError: detail, sessionId: null, delivery: null }, { actor, action: 'start-failed', note: detail });
      if (detail === 'open-children') throw new TaskError('open-children');
      throw new TaskError('start-failed', detail);
    }
    if (made) {
      d.watched.add(made);
      // It may have failed before the first turn while `start` was returning: read it now.
      const s = d.runner.session(made);
      if (s && startFailure({ ...task, sessionId: made, stage: 'running' }, s)) {
        const detail = s.startError ?? 'session-closed';
        await d.store.update(id, { stage: 'backlog', done: false, doneAt: null, sessionId: null, delivery: null, startError: detail }, { actor: d.sessionActor(made), action: 'start-failed', note: detail });
      }
    }
    const t = await d.store.one(id, d.personActor());
    if (!t) throw new TaskError('not-found');
    const created = !!made;
    return { ...d.withSession(t), createdSession: created, daughter: created && daughter, ...(notice ? { startNotice: notice } : {}) };
  });
}

/** A new name for another attempt, within the worktree name's 41 characters. */
function attemptName(name: string, attempt: number): string {
  if (attempt <= 1) return name;
  const suffix = `-${attempt}`;
  return `${name.slice(0, 41 - suffix.length).replace(/-+$/, '')}${suffix}`;
}

/** The named error of a session or of the team, when it has one. */
function codeOf(e: unknown): string | null {
  return e !== null && typeof e === 'object' && 'code' in e && typeof (e as { code?: unknown }).code === 'string'
    ? (e as { code: string }).code : null;
}

/** A session that failed to start: named, or closed before its first turn. */
function startFailure(task: Pick<TaskView, 'sessionId' | 'stage'>, s: TaskSessionInfo | null): boolean {
  if (!task.sessionId || !s) return false;
  if (task.stage !== 'running' && task.stage !== 'waiting') return false;
  return !!s.startError || (s.status !== 'open' && s.lastTurnOk === null);
}
