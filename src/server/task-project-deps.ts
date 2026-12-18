import type { Projects } from '../core/projects.ts';
import type { Worktrees } from '../core/worktrees.ts';
import type { TaskMergeOutcome } from '../core/tasks/index.ts';
import { systemFolder } from '../system/system-folders.ts';
import { mainCheckout } from '../system/git.ts';
import { taskMergeWiring } from './worktree-merge.ts';

/** The worktree door a task's merge needs: the store (read lazily), the parked fold and Estado's author check. */
export interface TaskMergeDoor {
  worktrees: () => Worktrees;
  refreshParked: () => Promise<unknown>;
  refreshStartup: () => Promise<void>;
}

/**
 * The checks a session's task tools use to choose a project: a project the person has, by id or
 * path (never a hidden one), and never a folder of the system (the home, its Library…). With the
 * worktree door, it also brings «Juntar con main» for a task: the same merge path as the panel.
 */
export function taskProjectDeps(
  projects: Projects, userHome: string, modules: { on: (id: string) => boolean }, mergeDoor?: TaskMergeDoor,
): {
  resolveProject: (ref: string) => Promise<string | null>;
  isSystemFolder: (path: string) => boolean;
  isRepo: (path: string) => Promise<boolean>;
  worktreeReady: (path: string) => Promise<boolean>;
  mergeWorktree?: (repo: string, path: string) => Promise<TaskMergeOutcome>;
} {
  const isRepo = async (path: string) => (await mainCheckout(path).catch(() => null)) !== null;
  return {
    resolveProject: async (ref) => {
      const all = await projects.list();
      const p = all.find((x) => x.id === ref || x.path === ref);
      return p && p.exists && !p.hidden ? p.path : null;
    },
    isSystemFolder: (path) => systemFolder(path, { homes: [userHome] }),
    isRepo,
    // A daughter works in a worktree only when Battuta can make one: git, and both modules on.
    worktreeReady: async (path) => modules.on('worktrees') && modules.on('vcs') && await isRepo(path),
    ...(mergeDoor ? {
      mergeWorktree: taskMergeWiring({
        worktrees: mergeDoor.worktrees,
        projects,
        refreshParked: mergeDoor.refreshParked,
        refreshStartup: mergeDoor.refreshStartup,
      }),
    } : {}),
  };
}
