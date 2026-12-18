/**
 * Where a task's session works: its own Battuta worktree when the project is a git checkout and the
 * Worktrees and Control de versiones modules are on, and the project's folder otherwise. Only a
 * slice or a daughter needs its own space; a task of its own works in the project's folder. The
 * name is the worktree's, and undefined means the project's folder.
 */
export async function taskWorktreeSite(o: {
  needsSpace: boolean;
  project: string;
  name: string;
  ready?: (path: string) => Promise<boolean>;
}): Promise<{ worktree?: string }> {
  if (!o.needsSpace || !o.ready) return {};
  const ready = await o.ready(o.project).catch(() => false);
  return ready ? { worktree: o.name } : {};
}

/**
 * Where a new session for «Pedir cambios» works: a top-level task keeps the worktree its session
 * had if it is still there and free, and otherwise the project's folder; a slice takes a new
 * worktree by the place rule, or the folder. The same helper decides both.
 */
export async function changesSite(o: {
  parent: boolean;
  project: string;
  name: string;
  previousWorktree: string | null;
  ready?: (path: string) => Promise<boolean>;
  existing?: (projectPath: string, name: string) => Promise<{ cwd: string; name: string } | null>;
}): Promise<{ cwd: string; worktree?: string; existingWorktree?: string }> {
  const reuse = !o.parent && o.previousWorktree && o.existing
    ? await o.existing(o.project, o.previousWorktree).catch(() => null) ?? null
    : null;
  if (reuse) return { cwd: reuse.cwd, existingWorktree: reuse.name };
  const site = await taskWorktreeSite({
    needsSpace: o.parent, project: o.project, name: o.name, ...(o.ready ? { ready: o.ready } : {}),
  });
  return { cwd: o.project, ...(site.worktree ? { worktree: site.worktree } : {}) };
}
