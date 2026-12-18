import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { WorktreeView } from './worktrees.ts';

/** A session's place, as the worktree lookup needs it. */
export interface WorktreeSession {
  status: string;
  cwd?: string;
}

/**
 * A worktree Battuta made for this task, if it still exists and no open session is inside. It is
 * the one decision for the normal and daughter starting paths; the name is what the session records.
 */
export async function existingTaskWorktree(
  worktrees: ((projectPath: string) => Promise<WorktreeView[]>) | undefined,
  sessions: () => readonly WorktreeSession[],
  projectPath: string,
  name: string,
): Promise<{ cwd: string; name: string } | null> {
  if (!worktrees) return null;
  const list = await worktrees(projectPath).catch(() => [] as WorktreeView[]);
  const found = list.find((w) => basename(w.path) === name && w.owner === 'ours');
  if (!found) return null;
  const root = resolve(found.path);
  const busy = sessions().some((s) => {
    if (s.status !== 'open' || !s.cwd) return false;
    const cwd = resolve(s.cwd);
    return cwd === root || cwd.startsWith(`${root}${sep}`);
  });
  if (busy) return null;
  // The project may be a subfolder of the repository: the worktree holds the same subfolder.
  const rel = relative(found.repo, projectPath);
  return { cwd: rel && !rel.startsWith('..') && !isAbsolute(rel) ? join(found.path, rel) : found.path, name: basename(found.path) };
}
