import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import { join, relative, isAbsolute, resolve, sep } from 'node:path';
import { within } from './fsinfo.ts';
import { WORKTREE_DIRS } from '../shared/worktree-dirs.ts';

/**
 * Whether a file sits in a git worktree other than the session's own: under a
 * `.battuta-worktrees/<name>` or `.claude/worktrees/<name>` that is not the session's folder (or a folder above it), anywhere in
 * its real path; or under a folder below `root` whose `.git` is a file pointing at git's
 * `worktrees/` (a linked worktree; a submodule's points at `modules/` and is not one).
 * `root`: the real folder the file was found in; `rel`: its path there, with `/`; `own`: the
 * session's real folder. read_document never reads another session's worktree.
 */
export async function inOtherWorktree(root: string, rel: string, own: string, isDir = false): Promise<boolean> {
  const full = join(root, ...rel.split('/'));
  const parts = full.split(sep);
  for (let i = 0; i < parts.length; i++) {
    // A folder of worktrees (Battuta's, Claude Code's), however its letters are written, and a name after it.
    const dir = WORKTREE_DIRS.find((d) => d.split('/').every((x, k) => parts[i + k]?.toLowerCase() === x));
    if (!dir) continue;
    const depth = dir.split('/').length;
    // The worktree's name after it (the path may be that folder itself).
    if (i + depth > parts.length - 1) continue;
    const tree = parts.slice(0, i + depth + 1).join(sep);
    const r = relative(tree, own);
    // The session's own worktree (it works in it, or inside it): its files are its own.
    if (!(r === '' || (!r.startsWith('..') && !isAbsolute(r)))) return true;
  }
  const segs = rel.split('/');
  // A folder is looked at itself too: it may be the root of a linked worktree.
  for (let i = 1; i < segs.length + (isDir ? 1 : 0); i++) {
    const dir = join(root, ...segs.slice(0, i));
    const r = relative(dir, own);
    if (r === '' || (!r.startsWith('..') && !isAbsolute(r))) continue;
    const marker = await readFile(join(dir, '.git'), 'utf8').catch(() => null);
    if (marker !== null && /^gitdir:/i.test(marker) && /[\\/]worktrees[\\/]/.test(marker)) return true;
  }
  return false;
}

/** A file's identity and stamp (device, inode, size, time), to know it is the same one; null when it is not there. */
export async function fileStamp(p: string): Promise<{ dev: bigint; ino: bigint; key: string } | null> {
  const st = await stat(p, { bigint: true }).catch(() => null);
  return st ? { dev: st.dev, ino: st.ino, key: `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}` } : null;
}

/** fileStamp of a plain file only: a link (or anything else) there gives null. */
export async function plainFileStamp(p: string): Promise<{ dev: bigint; ino: bigint; key: string } | null> {
  const st = await lstat(p, { bigint: true }).catch(() => null);
  return st?.isFile() ? { dev: st.dev, ino: st.ino, key: `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}` } : null;
}

/** A path with its links resolved; null when it is not there. */
export const realOrNull = (p: string): Promise<string | null> => realpath(p).catch(() => null);

/**
 * The worktrees of the session's own repository that these files are in: a file a session
 * edits, writes or deletes under `<top>/.battuta-worktrees/<name>` or `<top>/.claude/worktrees/<name>`,
 * where `<top>` holds the session's project or folder (its repository's main checkout), and that
 * folder's `.git` is a file pointing into `<top>/.git/worktrees/`. A worktree made by hand elsewhere,
 * another repository's (a test's repository inside a temporary folder too) or one that is not there:
 * none. Relative paths are read from the session's folder. Each once, in the order found.
 */
export function editedWorktrees(paths: readonly string[], session: { cwd: string; projectPath: string }): string[] {
  const out: string[] = [];
  for (const p of paths) {
    if (typeof p !== 'string' || !p || p.includes('\0')) continue;
    const parts = resolve(session.cwd, p).split(sep);
    for (let i = 1; i < parts.length; i++) {
      const dir = WORKTREE_DIRS.find((d) => d.split('/').every((x, k) => parts[i + k] === x));
      if (!dir) continue;
      const depth = dir.split('/').length;
      if (i + depth > parts.length - 1) continue;
      const top = parts.slice(0, i).join(sep) || sep;
      const tree = parts.slice(0, i + depth + 1).join(sep);
      if (out.includes(tree)) continue;
      // Its own repository: the main checkout holds the session's project or folder.
      if (!within(session.projectPath, top) && !within(session.cwd, top)) continue;
      if (linkedTo(tree, top)) out.push(tree);
    }
  }
  return out;
}

/** The folder is a linked worktree of the repository whose main checkout is `top`. */
function linkedTo(tree: string, top: string): boolean {
  try {
    if (!lstatSync(join(tree, '.git')).isFile()) return false;
    const m = /^gitdir:\s*(.+?)\s*$/im.exec(readFileSync(join(tree, '.git'), 'utf8'));
    if (!m) return false;
    const gitdir = realpathSync(resolve(tree, m[1]!));
    return within(gitdir, join(realpathSync(top), '.git', 'worktrees'));
  } catch {
    return false;
  }
}
