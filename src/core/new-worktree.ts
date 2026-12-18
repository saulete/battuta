import { isAbsolute, join, relative, resolve } from 'node:path';
import { gitRun, mainCheckout } from '../system/git.ts';
import { isDirectory } from '../system/fsinfo.ts';
import { add, commitOf, realFolder, remoteDefaultBase, removeNew } from '../system/worktrees.ts';
import { excludeInRepo } from '../system/tmp-dir.ts';
import { cloneNodeModules } from './worktree-node-modules.ts';
import { WORKTREE_BRANCH_PREFIX, WORKTREE_DIR } from '../shared/worktree-dirs.ts';

/**
 * A worktree Battuta makes itself (spec 6): a routine's run's, and a new session's of any assistant,
 * which then starts already inside (no assistant is asked to make one, nor let move there). One way
 * for all: the same checks, Battuta's own neutral place (`<repo>/.battuta-worktrees/<name>`, branch
 * `battuta/<name>`, kept out of git by the repository's private exclude file), and Battuta's mark on
 * it, so the sweep, the trash and Worktrees treat it as one of its sessions'.
 */
export interface NewWorktreeDeps {
  /** In or under a forbidden place, as given or through its links. */
  forbidden: (path: string) => Promise<boolean>;
  /** Making it runs the repository's post-checkout hook and filters: only where its person trusts them. */
  repoTrusted: (root: string) => Promise<boolean>;
  /** Battuta's list of its own worktrees (worktree-owners). */
  owners: { record(path: string): unknown; forget(path: string): unknown };
  /** It now exists (a worktree of that path in the trash comes out of it). */
  made?: (path: string) => Promise<void>;
  /** For tests: how its `node_modules` is cloned from the main checkout's (cloneNodeModules). */
  cloneModules?: (mainFolder: string, folder: string) => Promise<boolean>;
}

/**
 * Where it starts: a routine's run from the main checkout's HEAD, as always; a session's from
 * origin's default branch as the repository knows it, no fetch (remoteDefaultBase).
 */
export type WorktreeBase = 'head' | 'remote-default';

export interface NewWorktree {
  /** The repository's main checkout. */
  repo: string;
  /** The new worktree's folder. */
  root: string;
  /** Where the work goes: the project's same subfolder inside it, or the root. */
  cwd: string;
  branch: string;
  /** The commit it was made at. */
  head: string;
}

/** Where it goes and its branch's prefix: Battuta's own unless given. */
export interface WorktreePlace { dir?: string; branchPrefix?: string }

/**
 * Makes it, or throws `forbidden`, `not-a-repo`, `repo-untrusted`, `branch-taken`, `no-permission` (nothing made for
 * any of them), `bad-name`, git's own words, or `worktree-no-folder` (the project's subfolder is not in
 * it; undone).
 */
export async function makeWorktree(d: NewWorktreeDeps, projectPath: string, name: string, base: WorktreeBase, place: WorktreePlace = {}): Promise<NewWorktree> {
  const dir = place.dir ?? WORKTREE_DIR;
  const branchPrefix = place.branchPrefix ?? WORKTREE_BRANCH_PREFIX;
  // Never git in a forbidden place: the project or its repository there.
  if (await d.forbidden(projectPath)) throw new Error('forbidden');
  const repo = await mainCheckout(projectPath);
  if (!repo) throw new Error('not-a-repo');
  if (await d.forbidden(repo)) throw new Error('forbidden');
  // Nor its new folder there.
  if (await d.forbidden(join(repo, ...dir.split('/'), name))) throw new Error('forbidden');
  if (!await d.repoTrusted(repo)) throw new Error('repo-untrusted');
  // In the repository's top folder, also when the project is a subfolder of it (a package of a
  // monorepo); the work then goes on in that same subfolder of the new worktree.
  const from = base === 'remote-default' ? await remoteDefaultBase(repo) : 'HEAD';
  // The subfolder as seen from its own checkout's top: asked from inside another worktree, the same
  // subfolder of that one (its root: the new one's root).
  const top = await gitRun(projectPath, ['rev-parse', '--show-toplevel']);
  const rel = top ? relative(await realFolder(resolve(top)), await realFolder(projectPath)) : '';
  const root = await add(repo, name, from, { dir, branchPrefix });
  const w: NewWorktree = { repo, root, cwd: root, branch: `${branchPrefix}${name}`, head: '' };
  try {
    // Out of git, once it is made: the main checkout never shows it as a change.
    await excludeInRepo(repo, `/${dir}/`);
    await d.owners.record(root);
    w.head = await commitOf(root) ?? '';
    await d.made?.(root);
    if (rel && !rel.startsWith('..') && !isAbsolute(rel)) w.cwd = join(root, rel);
    // A subfolder its starting point does not have (a package never pushed): never a session in a
    // folder that is not there.
    if (!await isDirectory(w.cwd)) throw new Error('worktree-no-folder');
    // Its packages from the main checkout's, by cloning, when nothing differs: bounded in time,
    // and without it the assistant installs as before.
    await (d.cloneModules ?? cloneNodeModules)(join(repo, w.cwd === root ? '' : rel), w.cwd).catch(() => false);
  } catch (e) {
    // Nothing of it stays: what was made is undone as for a session not made.
    await dropWorktree(d, w).catch(() => false);
    throw e;
  }
  return w;
}


/**
 * Undoes one just made, for a session that was not made after all: its folder if nothing is in it,
 * its branch if it has not moved, and Battuta's mark. False when the folder stays (a hook wrote in it,
 * say): it is then Battuta's like any other, for the sweep to look at.
 */
export async function dropWorktree(d: NewWorktreeDeps, w: NewWorktree): Promise<boolean> {
  if (!await removeNew(w.repo, w.root, w.branch, w.head)) return false;
  await d.owners.forget(w.root);
  return true;
}
