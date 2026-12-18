import { useEffect, useState } from 'preact/hooks';
import { api, type WorktreeView } from '../../api.ts';
import { projects } from '../../sessions.ts';
import { worktreeEpoch } from '../../worktree-facts.ts';
import { taskWorktreeOf, type TaskView } from '../../../../src/shared/tasks.ts';

/**
 * The worktree a task works in: its session's, or the one whose name carries the task's id when the
 * session is gone (a done or reopened task). Undefined while it loads, null when it is not one of
 * Battuta's worktrees or the task works in the project's folder.
 */
export function useTaskWorktree(
  task: Pick<TaskView, 'id' | 'text' | 'project' | 'session'> | null | undefined,
  enabled: boolean,
): WorktreeView | null | undefined {
  const [w, setW] = useState<WorktreeView | null | undefined>(undefined);
  const pid = task?.project ? projects.value.find((p) => p.path === task.project)?.id : undefined;
  const session = task?.session;
  const inWorktree = !!session && session.cwd !== session.projectPath;
  const key = `${task?.id ?? ''}:${task?.project ?? ''}:${session?.cwd ?? ''}`;
  useEffect(() => {
    if (!enabled || !pid || !task) { setW(undefined); return; }
    let live = true;
    if (session) {
      if (!inWorktree) { setW(null); return; }
      void api.sessionWorktree(pid, session.cwd).then((v) => { if (live) setW(v); }, () => { if (live) setW(null); });
    } else {
      // No session left: the id in the name, also when the title changed after the start.
      void api.worktrees(pid).then((list) => { if (live) setW(taskWorktreeOf(task, list)); }, () => { if (live) setW(null); });
    }
    return () => { live = false; };
  }, [enabled, pid, key, inWorktree, worktreeEpoch.value]);
  return w;
}
