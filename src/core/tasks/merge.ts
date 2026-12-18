import { basename } from 'node:path';
import type { Actor } from '../access.ts';
import type { WorktreeView } from '../worktrees.ts';
import type { TaskRunner } from './runner.ts';
import { TaskError, type TaskStore } from './store.ts';
import { taskWorktreeOf, TASK_EVENT_NOTE_MAX, type TaskView } from '../../shared/tasks.ts';
/** The answer of a task's «Juntar con main», the same shape as the worktree route's. */
export interface TaskMergeOutcome {
  status: number;
  body: { ok: true; push: { ahead: number; github: boolean } | null } | { error: string; detail?: string };
}

/** The merge half of a task's service: its worktrees and the one merge path. */
export interface TaskMergePorts {
  worktrees: ((projectPath: string) => Promise<WorktreeView[]>) | null;
  mergeWorktree: ((repo: string, path: string) => Promise<TaskMergeOutcome>) | null;
}

/** What a task's «Juntar con main» needs: its store, its sessions and the merge ports. */
export interface TaskMergeDeps extends TaskMergePorts {
  store: TaskStore;
  runner: TaskRunner;
}

/** The merge half of a task's service, bound to its store and sessions. */
export function mergeDepsOf(
  store: TaskStore, runner: TaskRunner, ports: TaskMergePorts | undefined,
): TaskMergeDeps {
  return {
    store, runner,
    worktrees: ports?.worktrees ?? null,
    mergeWorktree: ports?.mergeWorktree ?? null,
  };
}

/** The door of the service: one lock, the person and the task's own permission. */
export interface TaskMergeServiceDeps extends TaskMergeDeps {
  locked: <T>(id: string, fn: () => Promise<T>) => Promise<T>;
  assert: (id: string, actor: Actor, action: 'change') => Promise<TaskView>;
}

export async function mergeTask(d: TaskMergeServiceDeps, id: string, actor: Actor): Promise<TaskMergeOutcome> {
  if (actor.kind !== 'person') throw new TaskError('forbidden');
  return d.locked(id, async () => {
    const task = await d.assert(id, actor, 'change');
    return taskMerge(d, id, task, actor);
  });
}

/**
 * «Juntar con main» from a task: the worktree is read from the task (its session, or the id in the
 * name of one it had), never from the caller; the merge is the one worktree path, and its result
 * is the task's history event. The caller has already checked the person and the task.
 */
export async function taskMerge(d: TaskMergeDeps, id: string, task: TaskView, actor: Actor): Promise<TaskMergeOutcome> {
  const w = await taskWorktree(d, task);
  if (!w || w.owner !== 'ours' || !d.mergeWorktree) throw new TaskError('not-found');
  // Already joined: a second press answers the same, without a new merge or another event.
  if (w.merged) return { status: 200, body: { ok: true, push: null } };
  const out = await d.mergeWorktree(w.repo, w.path);
  const ok = out.status === 200 && 'ok' in out.body;
  const detail = ok ? w.branch : 'error' in out.body ? out.body.detail ?? out.body.error : null;
  await d.store.note(id, ok ? 'merged' : 'merge-failed', actor, detail?.slice(0, TASK_EVENT_NOTE_MAX) ?? null);
  return out;
}

/** The task's worktree: its session's, or the one named after its id when it no longer has one. */
async function taskWorktree(d: TaskMergeDeps, task: TaskView): Promise<WorktreeView | null> {
  if (!task.project || !d.worktrees) return null;
  const list = await d.worktrees(task.project).catch(() => [] as WorktreeView[]);
  const session = task.sessionId ? d.runner.session(task.sessionId) : null;
  // By name, only a Battuta worktree: another tool's with the same folder name is never the task's.
  if (session?.worktree) return list.find((w) => w.owner === 'ours' && basename(w.path) === session.worktree) ?? null;
  if (session) {
    return list.find((w) => session.cwd === w.path || session.cwd.startsWith(`${w.path}/`) || session.cwd.startsWith(`${w.path}\\`)) ?? null;
  }
  return taskWorktreeOf(task, list);
}
