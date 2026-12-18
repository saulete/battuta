/**
 * Where worktrees live inside a repository (spec 6). Battuta makes every new one itself, for any
 * assistant and for a routine's run, in its own neutral folder at the repository's top, on a branch of
 * its own; the folder Claude Code used for its own (and older routine runs) is still recognised
 * everywhere: what is there is listed, chosen, swept and cleaned as before, never moved.
 */

/** The folder of Battuta's worktrees, from the repository's top: `<repo>/.battuta-worktrees/<name>`. */
export const WORKTREE_DIR = '.battuta-worktrees';

/** The branch of a worktree Battuta makes: `battuta/<name>`. */
export const WORKTREE_BRANCH_PREFIX = 'battuta/';

/** Every folder of worktrees inside a repository, Battuta's first, with `/`, from the repository's top. */
export const WORKTREE_DIRS = [WORKTREE_DIR, '.claude/worktrees'] as const;

/**
 * The folder of worktrees a path relative to a repository's top starts with, and the worktree's name
 * there; null when it is not under one. `rel` with `/`.
 */
export function worktreeDirOf(rel: string): { dir: (typeof WORKTREE_DIRS)[number]; name: string } | null {
  for (const dir of WORKTREE_DIRS) {
    if (!rel.startsWith(`${dir}/`)) continue;
    const name = rel.slice(dir.length + 1).split('/')[0];
    if (name) return { dir, name };
  }
  return null;
}

/**
 * Whether a path relative to a project goes through a folder of worktrees: one of WORKTREE_DIRS, or
 * a plain `.worktrees` (a common place for them by hand), with a name after it. `/` or `\`.
 */
export function throughWorktreeDir(rel: string): boolean {
  const parts = rel.split(/[\\/]/);
  return [...WORKTREE_DIRS, '.worktrees'].some((d) => {
    const segs = d.split('/');
    return parts.some((_, i) => parts.length > i + segs.length && segs.every((x, k) => parts[i + k] === x));
  });
}

/** The branch a worktree in that folder was made on: `battuta/<name>` in Battuta's, `worktree-<name>` in Claude Code's. */
export function worktreeBranchOf(dir: (typeof WORKTREE_DIRS)[number], name: string): string {
  return dir === WORKTREE_DIR ? `${WORKTREE_BRANCH_PREFIX}${name}` : `worktree-${name}`;
}
