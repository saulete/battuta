import { access, constants as fsConstants, cp, lstat, mkdir, readdir, realpath, stat } from 'node:fs/promises';
import { folderSize } from './fsinfo.ts';
import { TMP_DIR } from './tmp-dir.ts';
import { execFile } from 'node:child_process';
import { isAbsolute, join, resolve } from 'node:path';
import { gitIn, gitNetwork, gitRead, hasAuthor, submodulesState, type GitResult } from './git-ops.ts';
import { SAFE_REF } from '../shared/git-ref.ts';
import { CONFIG_ONLY, NO_IDENTITY } from './git-author.ts';
import { squashedInto } from './git-squash.ts';
import { which } from './exec.ts';
import { WORKTREE_BRANCH_PREFIX, WORKTREE_DIR, WORKTREE_DIRS } from '../shared/worktree-dirs.ts';
import { withoutSecrets } from './exec.ts';

/** Worktrees of a repository and the git facts the cleanup rules need (spec 6). */
export interface Worktree {
  path: string; branch: string | null; head: string | null; locked: boolean; main: boolean;
  /** Its folder is gone (removed by hand): git lists it until `git worktree prune`. */
  prunable?: boolean;
}

export async function list(repo: string): Promise<Worktree[]> {
  const r = await gitRead(repo, ['worktree', 'list', '--porcelain']);
  if (!r.ok) return [];
  const out: Worktree[] = [];
  let cur: Worktree | null = null;
  for (const line of r.out.split('\n')) {
    if (line.startsWith('worktree ')) {
      if (cur) out.push(cur);
      // git writes «C:/…» on Windows: native paths, so they compare with the others.
      cur = { path: resolve(line.slice(9)), branch: null, head: null, locked: false, main: out.length === 0 && !cur };
    } else if (cur && line.startsWith('branch ')) cur.branch = line.slice(7).replace(/^refs\/heads\//, '');
    else if (cur && line.startsWith('HEAD ')) cur.head = line.slice(5);
    else if (cur && (line === 'locked' || line.startsWith('locked '))) cur.locked = true;
    else if (cur && (line === 'prunable' || line.startsWith('prunable '))) cur.prunable = true;
  }
  if (cur) out.push(cur);
  if (out[0]) out[0].main = true;
  return out;
}

/** The branch a worktree has to be in to count as merged: origin's after a fetch, else the local one. */
export async function mainBranch(repo: string): Promise<string> {
  const remoteHead = await gitRead(repo, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  if (remoteHead.ok && remoteHead.out.trim()) return remoteHead.out.trim();
  for (const b of ['origin/main', 'origin/master', 'main', 'master']) {
    if ((await gitRead(repo, ['rev-parse', '--verify', '--quiet', b])).ok) return b;
  }
  return 'HEAD';
}

/**
 * Nothing to lose in git: no changes, untracked files included. The worktrees folder inside a main
 * checkout does not count as a change of the main checkout. Ignored files are handled apart: they are
 * kept in Battuta's trash before a removal (spec 6, «papelera ligera»).
 */
export async function isClean(path: string): Promise<boolean> {
  return (await cleanAndChanged(path)).clean;
}

/**
 * `isClean` and `changedFiles` from one status (the worktree list asks both, for every worktree):
 * the same answers as each alone.
 */
export async function cleanAndChanged(path: string): Promise<{ clean: boolean; changed: number }> {
  const r = await statusOf(path);
  const changed = r.ok ? r.out.split('\n').filter((l) => l.trim()).length : 0;
  if (!r.ok || changed > 0) return { clean: false, changed };
  // What is inside a submodule is not looked at by that status: each one is read with the same
  // hardening (its own config neutralised). Not known is never clean.
  return { clean: (await submodulesState(path)) === 'clean', changed };
}

const statusOf = (path: string) => gitRead(path, ['status', '--porcelain', '--untracked-files=all', '--ignore-submodules=dirty', '--', '.', ...WORKTREE_DIRS.map((d) => `:(exclude)${d}`)], { literal: false });

/**
 * Its HEAD is in the main branch, or every commit of it has an equivalent there (rebased or
 * cherry-picked), or it was squashed: merging it would leave main exactly as it is, or its whole
 * change is one commit of main (git-squash.ts). Anything not known says no, and it stays «parado»,
 * the safe side. A squashed branch is not in main for git, so removing its worktree keeps the branch
 * (`branch -d` refuses it).
 */
export async function isMerged(repo: string, path: string, main: string): Promise<boolean> {
  const head = await gitRead(path, ['rev-parse', 'HEAD']);
  if (!head.ok) return false;
  // In origin's main branch, or in the local one (after «Juntar con main», before any push).
  const targets = [...new Set([main, main.replace(/^origin\//, '')])];
  for (const t of targets) {
    if (!(await gitRead(repo, ['rev-parse', '--verify', '--quiet', t])).ok) continue;
    if ((await gitRead(repo, ['merge-base', '--is-ancestor', head.out.trim(), t])).ok) return true;
    const cherry = await gitRead(repo, ['cherry', t, head.out.trim()]);
    if (cherry.ok && cherry.out.split('\n').filter(Boolean).every((l) => l.startsWith('-'))) return true;
    // Squashed (or otherwise rewritten): merging it would leave main exactly as it is, so nothing of
    // it is missing there. A conflict or an older git without `merge-tree --write-tree` says no.
    if (SAFE_REF.test(t) && (await addsNothingTo(repo, head.out.trim(), t))) return true;
    // Squashed, and main changed the same lines afterwards: the branch's whole change is one commit of main.
    if (await squashedInto(repo, head.out.trim(), t)) return true;
  }
  return false;
}

async function addsNothingTo(repo: string, head: string, target: string): Promise<boolean> {
  const [merged, tree] = await Promise.all([
    gitRead(repo, ['merge-tree', '--write-tree', target, head]),
    gitRead(repo, ['rev-parse', '--verify', '--quiet', `${target}^{tree}`]),
  ]);
  const t = tree.out.trim();
  return merged.ok && tree.ok && !!t && merged.out.split('\n')[0]!.trim() === t;
}

/**
 * The messages of the repository's stash entries («WIP on <branch>: …», «On <branch>: …»). The
 * stash is one for the whole repository and outlives any worktree and its branch, so it is never part
 * of «clean» (spec 6): it is only shown, as information.
 */
export async function stashMessages(repo: string): Promise<string[]> {
  const r = await gitRead(repo, ['stash', 'list', '--format=%gs']);
  return r.ok ? r.out.split('\n').filter(Boolean) : [];
}

/** How many of those entries were made on `branch`. */
export function stashesOf(messages: string[], branch: string): number {
  return messages.filter((m) => m.startsWith(`On ${branch}: `) || m.startsWith(`WIP on ${branch}: `)).length;
}

/** How many files have changes (untracked ones included): «2 ficheros sin commit». */
export async function changedFiles(path: string): Promise<number> {
  const r = await statusOf(path);
  return r.ok ? r.out.split('\n').filter((l) => l.trim()).length : 0;
}

/** Commits of the worktree that are not in the main branch: «3 commits fuera de main». */
export async function aheadOf(path: string, main: string): Promise<number> {
  const r = await gitRead(path, ['rev-list', '--count', `${main}..HEAD`]);
  return r.ok ? Number(r.out.trim()) || 0 : 0;
}

export async function headOf(path: string): Promise<string | null> {
  const r = await gitRead(path, ['rev-parse', 'HEAD']);
  return r.ok ? r.out.trim() : null;
}

/**
 * Its branch never moved since it was made: one entry in the branch's reflog, at its HEAD now. No
 * branch, no reflog or a name that could read as an option: false, so nothing is taken for unused.
 */
export async function neverMoved(path: string, branch: string | null): Promise<boolean> {
  if (!branch || !SAFE_REF.test(branch)) return false;
  const [log, head] = await Promise.all([gitRead(path, ['reflog', 'show', '--format=%H', `refs/heads/${branch}`]), headOf(path)]);
  if (!log.ok || !head) return false;
  const lines = log.out.split('\n').filter(Boolean);
  return lines.length === 1 && lines[0] === head;
}

/**
 * Seconds since its HEAD last moved: the time of its reflog file (a commit's own date can be years
 * old), or null if unknown.
 */
export async function quietFor(path: string): Promise<number | null> {
  const r = await gitRead(path, ['rev-parse', '--git-dir']);
  if (!r.ok) return null;
  const gitDir = r.out.trim();
  const logs = join(isAbsolute(gitDir) ? gitDir : resolve(path, gitDir), 'logs', 'HEAD');
  const st = await stat(logs).catch(() => null);
  return st ? (Date.now() - st.mtimeMs) / 1000 : null;
}

/** Generated folders that are not copied before a removal (they can be rebuilt). */
const REBUILDABLE = new Set(['node_modules', '.venv', 'venv', 'target', 'dist', 'build', '.next', '__pycache__', '.cache', '.turbo', '.gradle', '.parcel-cache']);

/** Entries looked at, at most, for a checkout inside a worktree's ignored folders: past it, it cannot be told. */
export const NESTED_SCAN_MAX = 200_000;

/**
 * Why a worktree must not be removed because something else lives inside it, or null:
 * another worktree of its repository (`others`: the repository's worktrees), or another repository
 * (a folder or file `.git`) among its ignored folders, where `git worktree remove` would delete it
 * with no question (a test's repository in `.battuta-tmp`), a bare one too (a folder with `HEAD`,
 * `objects` and `refs`). Every ignored folder is walked, rebuildable ones too (a repository under a
 * `build` or `.cache` would go with no copy, as those are not kept in the trash), except
 * `node_modules` (packages npm puts back); links are not followed. Past NESTED_SCAN_MAX entries, or
 * if git cannot list them, it cannot be told: a reason too.
 */
export async function nestedCheckout(path: string, others: readonly string[], max = NESTED_SCAN_MAX): Promise<string | null> {
  const inner = others.find((o) => o !== path && (o.startsWith(`${path}/`) || o.startsWith(`${path}\\`)));
  if (inner) return `another worktree inside (${inner.slice(path.length + 1)})`;
  const r = await gitRead(path, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z']);
  if (!r.ok) return 'cannot list its ignored files';
  let seen = 0;
  const stack = r.out.split('\0').filter((e) => e.endsWith('/') && !e.split('/').includes('node_modules')).map((e) => e.slice(0, -1));
  while (stack.length) {
    const rel = stack.pop()!;
    let entries: import('node:fs').Dirent[];
    try { entries = await readdir(join(path, rel), { withFileTypes: true }); } catch { return `cannot look inside ${rel}`; }
    const names = new Set(entries.map((e) => e.name));
    if (names.has('HEAD') && names.has('objects') && names.has('refs')) return `another repository inside (${rel})`;
    for (const e of entries) {
      if (++seen > max) return 'too many ignored files to look through';
      if (e.name === '.git') return `another repository inside (${rel})`;
      if (e.isDirectory() && e.name !== 'node_modules') stack.push(`${rel}/${e.name}`);
    }
  }
  return null;
}

/** At most this much of a worktree's ignored files goes to the trash before a removal: past it, it stays. */
export const TRASH_IGNORED_MAX = 500 * 1024 * 1024;

/** What a removal would copy to the trash weighs more than it keeps: nothing is copied, nor removed. */
export class IgnoredTooBig extends Error {
  readonly bytes: number;
  readonly max: number;
  constructor(bytes: number, max: number, cut = false) {
    super(cut ? `its ignored files could not be weighed in time (over ${Math.ceil(bytes / 1048576)} MB so far)` : `ignored files weigh ${Math.ceil(bytes / 1048576)} MB, more than the ${Math.round(max / 1048576)} MB the trash keeps`);
    this.bytes = bytes;
    this.max = max;
  }
}

/**
 * The ignored files a removal would copy to the trash (not rebuildable folders, not `.battuta-tmp`),
 * weighed: throws IgnoredTooBig past `max`, an Error if git cannot list them.
 */
export async function weighIgnored(path: string, max = TRASH_IGNORED_MAX): Promise<string[]> {
  const r = await gitRead(path, ['ls-files', '--others', '--ignored', '--exclude-standard', '-z']);
  if (!r.ok) throw new Error(r.err || 'ls-files failed');
  const files = r.out.split('\0').filter(Boolean).filter((rel) => !rel.split('/').some((seg) => REBUILDABLE.has(seg) || seg === TMP_DIR));
  let bytes = 0;
  for (const rel of files) {
    const st = await lstat(join(path, rel)).catch(() => null);
    if (!st) continue;
    if (st.isDirectory()) {
      // Not weighed whole in time: not known to fit, so it is not copied (nor the worktree removed).
      const size = await folderSize(join(path, rel), { deadlineMs: 60_000 });
      bytes += size.bytes;
      if (!size.complete) throw new IgnoredTooBig(bytes, max, true);
    } else bytes += st.size;
    if (bytes > max) throw new IgnoredTooBig(bytes, max);
  }
  return files;
}

/**
 * Copies the ignored files of a worktree (a `.env`, notes, plans…) to `dest` before it is removed,
 * except rebuildable folders and its temporary folder (`.battuta-tmp`, temporary by definition:
 * screenshots, browser profiles, test Battutas), which go with it. Weighed first: past `max`, throws
 * IgnoredTooBig and copies nothing. Fails (and nothing is removed) if anything cannot be copied.
 */
export async function backupIgnored(path: string, dest: string, max = TRASH_IGNORED_MAX): Promise<number> {
  const files = await weighIgnored(path, max);
  let n = 0;
  for (const rel of files) {
    await mkdir(join(dest, rel, '..'), { recursive: true });
    await cp(join(path, rel), join(dest, rel), { recursive: true, preserveTimestamps: true });
    n++;
  }
  return n;
}

/**
 * Whether some process has the folder open (a terminal, a dev server): `lsof` on macOS and Linux.
 * Null when it cannot be known (no lsof, Windows): the caller then does not remove anything.
 */
export async function openByProcess(path: string): Promise<boolean | null> {
  if (process.platform === 'win32') return null;
  const lsof = await which('lsof');
  if (!lsof) return null;
  return new Promise((done) => {
    execFile(lsof, ['-t', '+D', path], { timeout: 20_000, env: withoutSecrets() }, (err, out) => {
      // lsof exits 1 when nothing has it open.
      if (err && (err as { code?: number }).code !== 1) return done(null);
      done(out.toString().trim().length > 0);
    });
  });
}

export const unlock = (repo: string, path: string) => gitIn(repo, ['worktree', 'unlock', '--', path]);

/** A worktree name: lowercase letters, digits and dashes, as a session's (spec 6). */
export const WORKTREE_NAME = /^[a-z0-9][a-z0-9-]{0,40}$/;

/**
 * A new worktree: `<repo>/<dir>/<name>` (Battuta's folder unless given) on a new branch
 * `<branchPrefix><name>` (`battuta/<name>` unless given), from `base` (the main checkout's HEAD unless
 * given), with no upstream: a branch made from origin's would otherwise pull from it and count itself
 * against it. The main checkout is not touched. Returns the new folder, or throws `bad-name`,
 * `no-permission` (its folder of worktrees cannot be written in), `name-taken` (its branch is there),
 * `branch-taken` (that branch, or a branch named as its prefix, is there: git cannot make it) or with
 * git's words.
 */
export async function add(repo: string, name: string, base = 'HEAD', o: { dir?: string; branchPrefix?: string } = {}): Promise<string> {
  if (!WORKTREE_NAME.test(name)) throw new Error('bad-name');
  if (!SAFE_REF.test(base)) throw new Error('bad-base');
  const dir = o.dir ?? WORKTREE_DIR;
  const prefix = o.branchPrefix ?? WORKTREE_BRANCH_PREFIX;
  const branch = `${prefix}${name}`;
  if (!SAFE_REF.test(branch) || dir.split(/[\\/]/).some((x) => x === '' || x === '.' || x === '..')) throw new Error('bad-name');
  const there = async (ref: string) => (await gitRead(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${ref}`])).ok;
  // Its own branch already there (an earlier try left it): another name is needed.
  if (await there(branch)) throw new Error('name-taken');
  // A branch `battuta` makes `battuta/<name>` impossible (git keeps branches as files): said as such.
  const parent = prefix.replace(/\/+$/, '');
  if (prefix.endsWith('/') && parent && await there(parent)) throw new Error('branch-taken');
  const path = join(repo, ...dir.split('/'), name);
  const folder = join(repo, ...dir.split('/'));
  // A folder this person cannot write in (made by another person on a shared server, say): said as
  // such, before git, whatever language git would say it in.
  const denied = (e: unknown) => ['EACCES', 'EPERM', 'EROFS'].includes((e as NodeJS.ErrnoException).code ?? '');
  try {
    await mkdir(folder, { recursive: true });
    await access(folder, fsConstants.W_OK | fsConstants.X_OK);
  } catch (e) {
    if (denied(e)) throw Object.assign(new Error('no-permission'), { folder });
    throw e;
  }
  // Its hooks are the main checkout's, the ones its person trusted (repoTrusted fingerprints them):
  // a relative hooks folder is never read from the tree the new worktree brings.
  const r = await gitIn(repo, ['worktree', 'add', '--no-track', '-b', branch, '--', path, base], 60_000, await pinnedHooks(repo));
  if (!r.ok) throw new Error(r.err.trim().split('\n').pop() || 'worktree-failed');
  return path;
}

/**
 * The main checkout's hooks folder as an absolute path, for a git command that makes another checkout:
 * none set, or set empty (no hooks at all), nothing is changed.
 */
async function pinnedHooks(repo: string): Promise<[string, string][]> {
  // The person's own value (gitRead's hardening turns hooks off for its reads, so not through it).
  const set = await gitIn(repo, ['config', '--get', 'core.hooksPath'], 10_000);
  const value = set.ok ? set.out.replace(/\r?\n$/, '') : '';
  if (!value) return [];
  // `~/` is git's own and the same for every checkout; a relative one is from the main checkout's top.
  if (value.startsWith('~')) return [];
  return [['core.hooksPath', isAbsolute(value) ? value : resolve(repo, value)]];
}

/**
 * Where a session's new worktree starts, as Claude Code's do: origin's default branch as the
 * repository knows it (`refs/remotes/origin/HEAD`, no fetch: no network, no credentials), when it
 * points at a commit; otherwise the main checkout's HEAD.
 */
export async function remoteDefaultBase(repo: string): Promise<string> {
  const r = await gitRead(repo, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
  const ref = r.ok ? r.out.trim() : '';
  if (ref.startsWith('refs/remotes/origin/') && SAFE_REF.test(ref) && (await gitRead(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).ok) return ref;
  return 'HEAD';
}

/** The commit a folder or a ref is at, or null. */
export async function commitOf(cwd: string, ref = 'HEAD'): Promise<string | null> {
  if (!SAFE_REF.test(ref)) return null;
  const r = await gitRead(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  return r.ok && r.out.trim() ? r.out.trim() : null;
}

/**
 * Undoes a worktree `add` just made: its folder only if git agrees there is nothing in it (never
 * `--force`), then its branch only while it is still at the commit it was made at (a compare and
 * delete: a branch that moved keeps what it has). False when the folder stays.
 */
export async function removeNew(repo: string, path: string, branch: string, head: string): Promise<boolean> {
  const r = await gitIn(repo, ['worktree', 'remove', '--', path]);
  if (!r.ok) return false;
  if (SAFE_REF.test(branch) && /^[0-9a-f]{40,64}$/.test(head)) await gitIn(repo, ['update-ref', '-d', `refs/heads/${branch}`, head]);
  await gitIn(repo, ['worktree', 'prune']);
  return true;
}

/** Removes the worktree, then its branch only if git agrees it is merged (`-d`, never `-D`). */
export async function remove(repo: string, path: string, branch: string | null): Promise<GitResult> {
  const r = await gitIn(repo, ['worktree', 'remove', '--', path]);
  if (!r.ok) return r;
  if (branch && /^(?!-)[A-Za-z0-9._/-]+$/.test(branch)) await gitIn(repo, ['branch', '-d', '--', branch]);
  await gitIn(repo, ['worktree', 'prune']);
  return r;
}

/** Would `branch` merge into `target` without conflicts? Checked without touching any checkout. */
export async function mergesCleanly(repo: string, branch: string, target: string): Promise<boolean> {
  // Older git (2.43, Ubuntu 24.04) does not take «--» here: the names are checked instead, so
  // neither can be read as an option.
  if (!SAFE_REF.test(branch) || !SAFE_REF.test(target)) return false;
  return (await gitRead(repo, ['merge-tree', '--write-tree', target, branch])).ok;
}

/**
 * «Juntar con main»: in the main checkout, a plain merge (the page confirmed). Up to
 * 10 minutes, since a post-merge hook may install or test; killing git halfway leaves main halfway.
 * If it fails and left a merge half done, that merge (ours: there was none before) is undone with
 * `git merge --abort`, and git's words go back. If git was stopped after the merge commit (a slow
 * post-merge hook), the merge counts. A merge commit is never signed with a guessed author
 * (git-author.ts): without one, git refuses it and the answer is `no-identity`.
 */
export async function mergeInto(mainCheckout: string, branch: string, env: Record<string, string> = {}): Promise<GitResult> {
  if (await operationInProgress(mainCheckout)) return { ok: false, out: '', err: 'main-busy-operation' };
  // A merge commit needs an author: asked before anything is written (git checks the author only when
  // it writes the commit, after the tree is merged). A fast-forward needs none.
  const fastForward = SAFE_REF.test(branch) && (await gitRead(mainCheckout, ['merge-base', '--is-ancestor', 'HEAD', branch])).ok;
  if (!fastForward && !(await hasAuthor(mainCheckout, env))) return { ok: false, out: '', err: NO_IDENTITY };
  const r = await gitIn(mainCheckout, ['merge', '--no-edit', '--', branch], 10 * 60_000, [CONFIG_ONLY], env);
  if (r.ok) return r;
  if ((await gitRead(mainCheckout, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])).ok) await gitIn(mainCheckout, ['merge', '--abort'], 120_000);
  else if (SAFE_REF.test(branch) && (await gitRead(mainCheckout, ['merge-base', '--is-ancestor', branch, 'HEAD'])).ok) return { ...r, ok: true };
  return { ...r, err: [r.err.trim(), r.out.trim()].filter(Boolean).join('\n') || 'merge failed' };
}

/** A merge, cherry-pick, revert or rebase left half done in a checkout: never ours to touch. */
export async function operationInProgress(checkout: string): Promise<boolean> {
  for (const ref of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']) {
    if ((await gitRead(checkout, ['rev-parse', '-q', '--verify', ref])).ok) return true;
  }
  for (const dir of ['rebase-merge', 'rebase-apply']) {
    const p = await gitRead(checkout, ['rev-parse', '--git-path', dir]);
    if (p.ok && (await stat(resolve(checkout, p.out.trim())).then(() => true, () => false))) return true;
  }
  return false;
}

/**
 * Uncommitted work in a checkout (Battuta's own worktrees folder left out): the paths it touches and
 * whether anything is staged. Null if git cannot tell.
 */
export async function dirtyFiles(path: string): Promise<{ files: string[]; staged: boolean } | null> {
  // The whole repository, also when the project is a subfolder of it; paths come relative to its top.
  const r = await gitRead(path, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=dirty', '--', ':(top)', ...WORKTREE_DIRS.map((d) => `:(top,exclude)${d}`)], { literal: false });
  if (!r.ok) return null;
  const files: string[] = [];
  let staged = false;
  const parts = r.out.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i]!;
    if (e.length < 4) continue;
    const x = e[0]!;
    const y = e[1]!;
    files.push(e.slice(3));
    if (x !== ' ' && x !== '?' && x !== '!') staged = true;
    // A rename or copy, in the index or in the working tree, is followed by the path it came from.
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') { const from = parts[++i]; if (from) files.push(from); }
  }
  return { files, staged };
}

/**
 * Exactly what a merge of `branch` would write in the checkout: the paths that differ between its
 * HEAD and the merged tree (`git merge-tree`), and of those, the ones it adds. Null on conflicts or
 * when git cannot tell.
 */
export async function filesMergeWrites(checkout: string, branch: string): Promise<{ all: string[]; added: string[] } | null> {
  if (!SAFE_REF.test(branch)) return null;
  const tree = await gitRead(checkout, ['merge-tree', '--write-tree', 'HEAD', branch]);
  if (!tree.ok) return null;
  const oid = tree.out.split('\n')[0]!.trim();
  if (!/^[0-9a-f]{40,64}$/.test(oid)) return null;
  const all = await gitRead(checkout, ['diff', '--name-only', '-z', '--no-renames', 'HEAD', oid]);
  const added = await gitRead(checkout, ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=A', 'HEAD', oid]);
  if (!all.ok || !added.ok) return null;
  return { all: all.out.split('\0').filter(Boolean), added: added.out.split('\0').filter(Boolean) };
}

/**
 * Of the paths a merge adds, those that something not in git already occupies in the checkout: an
 * ignored file (a local `.env`), or a file where the merge needs a folder. Git would overwrite the
 * ignored ones without a word.
 */
export async function occupiedPaths(checkout: string, added: string[]): Promise<string[]> {
  const top = await gitRead(checkout, ['rev-parse', '--show-toplevel']);
  if (!top.ok) return added;
  const root = resolve(top.out.trim());
  const out: string[] = [];
  for (const rel of added) {
    const parts = rel.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const st = await stat(join(root, ...parts.slice(0, i))).catch(() => null);
      if (!st) break;
      // The path itself taken, or a file where a folder of it has to go.
      if (i === parts.length || !st.isDirectory()) { out.push(rel); break; }
    }
  }
  return out;
}

/** The branch the checkout's branch follows and how many commits it is ahead of it; null without one. */
export async function upstreamAhead(checkout: string): Promise<{ upstream: string; ahead: number } | null> {
  const u = await gitRead(checkout, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  if (!u.ok || !u.out.trim()) return null;
  const n = await gitRead(checkout, ['rev-list', '--count', '@{u}..HEAD']);
  return n.ok ? { upstream: u.out.trim(), ahead: Number(n.out.trim()) || 0 } : null;
}

/** Whether the remote the checkout's branch follows is on github.com («Subir a GitHub»). */
export async function upstreamIsGitHub(checkout: string, upstream: string): Promise<boolean> {
  const remote = upstream.split('/')[0] ?? '';
  if (!SAFE_REF.test(remote)) return false;
  const r = await gitRead(checkout, ['remote', 'get-url', remote]);
  return r.ok && /(^|[@/.])github\.com[:/]/i.test(r.out.trim());
}

/**
 * «Subir»: the checkout's branch to exactly the remote branch it follows, whatever `push.default`
 * or `pushRemote` say: nothing else is pushed, no force, no tags.
 */
export async function pushUpstream(checkout: string, upstream: string, personConfig?: [string, string][], personGhDir?: string): Promise<GitResult> {
  const slash = upstream.indexOf('/');
  const remote = upstream.slice(0, slash);
  const branch = upstream.slice(slash + 1);
  if (slash < 1 || !SAFE_REF.test(remote) || !SAFE_REF.test(branch)) return { ok: false, out: '', err: 'bad-upstream' };
  return gitNetwork(checkout, ['push', '--quiet', '--', remote, `HEAD:refs/heads/${branch}`], 5 * 60_000, [], personConfig, personGhDir);
}

/** A folder by its real path (through links), or as given if it cannot be resolved. */
export const realFolder = (path: string) => realpath(path).catch(() => path);
