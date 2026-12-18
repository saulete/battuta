import { lstat, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { inside } from './changed-files.ts';
import { gitRead, inOnePass, submodulesState } from './git-ops.ts';
import { list as listWorktrees } from './worktrees.ts';
import { WORKTREE_DIRS } from '../shared/worktree-dirs.ts';

/**
 * What «Borrar el proyecto…» reads of a project's folder (spec 6): how it is now
 * (a folder, a link or nothing; its real path and identity) and what git would lose with it.
 */

/** A path's identity through its links (dev:ino), or null when it is not there. */
export const idOf = (p: string) => stat(p, { bigint: true }).then((s) => `${s.dev}:${s.ino}`, () => null);
/** The identity of the path itself, never through a link at its last name (null for a link or nothing). */
export const ownIdOf = (p: string) => lstat(p, { bigint: true }).then((s) => (s.isSymbolicLink() ? null : `${s.dev}:${s.ino}`), () => null);
/** Nothing at all at `p` any more (not even a link). */
export const gone = (p: string) => lstat(p).then(() => false, (e: NodeJS.ErrnoException) => e.code === 'ENOENT');
/** Its real path, or '' when it cannot be resolved. */
export const realOf = (p: string) => realpath(p).catch(() => '');

/** The folder as it is now: a folder (its real path and own identity), a link, or not one. */
export async function folderNow(path: string): Promise<{ kind: 'folder'; real: string; id: string } | { kind: 'link' | 'missing' }> {
  const st = await lstat(path).catch(() => null);
  if (!st) return { kind: 'missing' };
  if (st.isSymbolicLink()) return { kind: 'link' };
  if (!st.isDirectory()) return { kind: 'missing' };
  const real = await realOf(path);
  const id = real ? await ownIdOf(real) : null;
  return real && id ? { kind: 'folder', real, id } : { kind: 'missing' };
}

/** A part of what would be lost that could not be looked at: the dialog says so, never «nothing». */
export type Unchecked = 'git' | 'dirty' | 'unpushed' | 'stashes';

export interface GitLosses {
  git: boolean;
  dirty: { path: string; files: number }[];
  unpushed: { branch: string; commits: number; upstream: string | null }[];
  /** A checkout on no branch (detached HEAD) with commits no branch nor remote has. */
  detached: { path: string; commits: number }[];
  worktrees: { path: string; branch: string | null; inside: boolean }[];
  stashes: number;
  /** More branches than were looked at (BRANCHES_MAX). */
  branchesCut: boolean;
  unchecked: Unchecked[];
}

/** The branches looked at for commits not pushed, and the checkouts for changes. */
export const BRANCHES_MAX = 100;
const CHECKOUTS_MAX = 30;
/** Each git call: a slow one (a huge folder) is not waited for; that part is said as unchecked. */
const GIT_MS = 30_000;

/**
 * Git's view of what would be lost (read only): changes per checkout (untracked folders count once,
 * so a node_modules without a .gitignore is one line, not a walk of it), commits not pushed per
 * branch (against its upstream; without one, or one gone, those no remote has), detached checkouts,
 * stashes and the other worktrees. Whatever git could not answer (missing, a corrupt repository, a
 * lock, too slow) is in `unchecked`: never taken for «nothing to lose». Only for a folder that is
 * its repository's main checkout; inside another's, nothing of git.
 */
export function gitLosses(real: string): Promise<GitLosses> {
  // One pass: the config of each checkout is read once, not once per call below.
  return inOnePass(() => gitLossesPass(real));
}

async function gitLossesPass(real: string): Promise<GitLosses> {
  const out: GitLosses = { git: false, dirty: [], unpushed: [], detached: [], worktrees: [], stashes: 0, branchesCut: false, unchecked: [] };
  const probe = await gitRead(real, ['rev-parse', '--git-dir'], { timeoutMs: GIT_MS });
  if (!probe.ok) {
    // No git to ask, or a .git that git cannot read: it may well be a repository.
    if (probe.err === 'git-missing' || !(await gone(join(real, '.git')))) out.unchecked.push('git');
    return out;
  }
  const all = await listWorktrees(real).catch(() => []);
  const main = all[0];
  if (!main) { out.unchecked.push('git'); return out; }
  // Inside another one's repository: no git of its own to lose.
  if ((await realOf(main.path)) !== real) return out;
  out.git = true;
  const others = all.filter((w) => !w.main && !w.prunable).sort((a, b) => a.path.localeCompare(b.path));
  out.worktrees = await Promise.all(others.map(async (w) => ({ path: w.path, branch: w.branch, inside: inside((await realOf(w.path)) || w.path, real) })));
  const checkouts = [{ path: real, own: true, detached: !main.branch }, ...others.map((w) => ({ path: w.path, own: false, detached: !w.branch }))];
  if (checkouts.length > CHECKOUTS_MAX) out.unchecked.push('dirty');
  for (const c of checkouts.slice(0, CHECKOUTS_MAX)) {
    // The worktrees inside the main checkout are not changes of it.
    const r = await gitRead(c.path, ['status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=dirty', '--', '.', ...(c.own ? WORKTREE_DIRS.map((d) => `:(exclude)${d}`) : [])], { timeoutMs: GIT_MS, literal: false });
    if (!r.ok) { if (!out.unchecked.includes('dirty')) out.unchecked.push('dirty'); continue; }
    // Work inside a submodule is not in that status (`--ignore-submodules=dirty`): counted here, so
    // deleting the project warns about it.
    const inSubmodules = (await submodulesState(c.path)) === 'clean' ? 0 : 1;
    const files = r.out.split('\n').filter(Boolean).length + inSubmodules;
    if (files) out.dirty.push({ path: c.path, files });
    if (!c.detached) continue;
    const d = await gitRead(c.path, ['rev-list', '--count', 'HEAD', '--not', '--branches', '--remotes', '--tags'], { timeoutMs: GIT_MS });
    if (!d.ok) { if (!out.unchecked.includes('unpushed')) out.unchecked.push('unpushed'); continue; }
    const commits = Number(d.out.trim()) || 0;
    if (commits) out.detached.push({ path: c.path, commits });
  }
  const refs = await gitRead(real, ['for-each-ref', '--format=%(refname:short)%00%(upstream:short)', 'refs/heads'], { timeoutMs: GIT_MS });
  if (!refs.ok && !out.unchecked.includes('unpushed')) out.unchecked.push('unpushed');
  const lines = refs.ok ? refs.out.split('\n').filter(Boolean) : [];
  out.branchesCut = lines.length > BRANCHES_MAX;
  for (const line of lines.slice(0, BRANCHES_MAX)) {
    const [branch, up] = line.split('\0') as [string, string | undefined];
    const upstream = up && (await gitRead(real, ['rev-parse', '--verify', '--quiet', `${up}^{commit}`], { timeoutMs: GIT_MS })).ok ? up : null;
    const r = upstream
      ? await gitRead(real, ['rev-list', '--count', `refs/heads/${branch}`, '--not', upstream], { timeoutMs: GIT_MS })
      : await gitRead(real, ['rev-list', '--count', `refs/heads/${branch}`, '--not', '--remotes'], { timeoutMs: GIT_MS });
    if (!r.ok) { if (!out.unchecked.includes('unpushed')) out.unchecked.push('unpushed'); continue; }
    const commits = Number(r.out.trim()) || 0;
    if (commits) out.unpushed.push({ branch, commits, upstream });
  }
  const stash = await gitRead(real, ['stash', 'list'], { timeoutMs: GIT_MS });
  if (stash.ok) out.stashes = stash.out.split('\n').filter(Boolean).length;
  else out.unchecked.push('stashes');
  return out;
}
