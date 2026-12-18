import { gitRead } from './git-ops.ts';
import { SAFE_REF } from '../shared/git-ref.ts';

/** Commits of main looked at, at most, for the squash of a branch: past it, it is not known. */
export const SQUASH_SCAN_MAX = 500;
/** Files of a branch, at most, given to git as pathspecs: past it, it is not known. */
const FILES_MAX = 1000;
/** Bytes of diff read, at most, for one answer: past it, it is not known. */
const DIFF_MAX = 64 * 1024 * 1024;

/**
 * The same diff, written the same way, for the branch and for main's commits. Renames off (a rename
 * is its two paths), no program of the folder's (no external diff, no textconv), and whole blob ids:
 * `patch-id` tells a binary change («Binary files differ») by the ids on its `index` line.
 */
const DIFF_FLAGS = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--full-index'];

/**
 * Answers already found, by repository, branch commit and main commit: both are fixed contents, so
 * an answer never goes stale; a new commit on either side is a new key. Asked for every worktree on
 * every list (the git pill after each turn, the project page, the sweep), so it is kept, as the
 * promise: two lists at the same time share one look.
 */
const answers = new Map<string, Promise<boolean>>();
const ANSWERS_MAX = 2000;

/**
 * Whether the whole change of `head` since it left `target` is one commit of `target`, byte for byte
 * (a squash merge, also when main changed the same files afterwards). Compared by
 * `git patch-id --verbatim`, which ignores line numbers and blob ids but not whitespace: indentation
 * matters in Python, YAML or a Makefile. Each commit is compared whole: a squash that also changed
 * another file is not the branch's change. So main's commits that touch the branch's files are
 * listed first, by name only, and only those that change exactly the branch's files are read as a
 * diff (usually none or one). Never true for an empty change, for commits made on the branch after
 * the squash (its change is then another), past SQUASH_SCAN_MAX commits or FILES_MAX files, or with
 * a git too old for `--verbatim`: not known is not merged. A squash that main reverted later still
 * counts: nothing is lost, as removing the worktree keeps its branch. `candidates` is for tests: the
 * commits sent to `patch-id`.
 */
export async function squashedInto(repo: string, head: string, target: string, o: { max?: number; candidates?: (shas: string[]) => void } = {}): Promise<boolean> {
  if (!SAFE_REF.test(head) || !SAFE_REF.test(target)) return false;
  const max = o.max ?? SQUASH_SCAN_MAX;
  const [h, t] = await Promise.all([commit(repo, head), commit(repo, target)]);
  if (!h || !t) return false;
  const key = `${repo}\0${h}\0${t}\0${max}`;
  let v = answers.get(key);
  if (!v) {
    v = squashedNow(repo, h, t, max, o.candidates).catch(() => false);
    if (answers.size >= ANSWERS_MAX) answers.clear();
    answers.set(key, v);
  }
  return v;
}

async function commit(repo: string, ref: string): Promise<string | null> {
  const r = await gitRead(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  return r.ok && /^[0-9a-f]{40,64}$/.test(r.out.trim()) ? r.out.trim() : null;
}

async function squashedNow(repo: string, head: string, target: string, max: number, seen?: (shas: string[]) => void): Promise<boolean> {
  const mb = await gitRead(repo, ['merge-base', target, head]);
  const base = mb.out.trim();
  if (!mb.ok || !/^[0-9a-f]{40,64}$/.test(base)) return false;
  const names = await gitRead(repo, ['diff', '--name-only', '-z', '--no-renames', base, head], { max: DIFF_MAX });
  const files = names.ok ? names.out.split('\0').filter(Boolean) : [];
  if (!files.length || files.length > FILES_MAX) return false;
  const touching = await touchingCommits(repo, base, target, files, max);
  if (!touching) return false;
  const mine = new Set(files);
  const same = touching.filter((c) => c.files.size === mine.size && files.every((f) => c.files.has(f))).map((c) => c.sha);
  if (!same.length) return false;
  seen?.(same);
  const branch = await patchIds(repo, ['diff', ...DIFF_FLAGS, base, head]);
  if (!branch || branch.length !== 1) return false;
  const theirs = await patchIds(repo, ['show', '--format=commit %H', ...DIFF_FLAGS, ...same]);
  return !!theirs && theirs.includes(branch[0]!);
}

/**
 * Main's commits since `base` that touch any of `files`, each with every file it changes
 * (`--full-diff`), names only: cheap even where main changes those files every day. Null when git
 * cannot tell or there are more than `max` (one more is asked for, to tell).
 */
async function touchingCommits(repo: string, base: string, target: string, files: string[], max: number): Promise<{ sha: string; files: Set<string> }[] | null> {
  const r = await gitRead(repo, ['log', '--format=%x01%H', '--name-only', '-z', '--full-diff', '--no-renames', '--no-merges', `--max-count=${max + 1}`, `${base}..${target}`, '--', ...files], { max: DIFF_MAX });
  if (!r.ok) return null;
  const out: { sha: string; files: Set<string> }[] = [];
  for (const raw of r.out.split('\0')) {
    const e = raw.replace(/^\n/, '');
    if (!e) continue;
    if (e.startsWith('\x01')) out.push({ sha: e.slice(1), files: new Set() });
    else out.at(-1)?.files.add(e);
  }
  if (out.length > max || out.some((c) => !/^[0-9a-f]{40,64}$/.test(c.sha))) return null;
  return out;
}

/** The patch ids of a diff, or of commits shown whole (`git patch-id --verbatim`), or null if git cannot tell. */
async function patchIds(repo: string, args: string[]): Promise<string[] | null> {
  const diff = await gitRead(repo, args, { max: DIFF_MAX });
  // Read as text: bytes that are not UTF-8 would all read as U+FFFD, and two different changes alike.
  if (!diff.ok || !diff.out || diff.out.includes('\uFFFD')) return null;
  const ids = await gitRead(repo, ['patch-id', '--verbatim'], { input: Buffer.from(diff.out, 'utf8'), max: DIFF_MAX });
  if (!ids.ok) return null;
  return ids.out.split('\n').filter(Boolean).map((l) => l.split(' ')[0]!);
}
