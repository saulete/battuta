import { appendFile, lstat, mkdir, opendir, readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';

/**
 * The session's scratch folder inside the project: a session that needs a throwaway
 * script or intermediate data writes it here, so the user can see it in Ficheros, instead of /tmp,
 * which Battuta never shows. Kept out of git through the repo's own exclude file, so the project's
 * .gitignore stays the user's.
 */
export const TMP_DIR = '.battuta-tmp';
const LINE = `${TMP_DIR}/`;

/** Creates the folder and excludes it from git when there is a repo. Never throws: a session must launch anyway. */
export async function ensureTmpDir(cwd: string): Promise<void> {
  const dir = join(cwd, TMP_DIR);
  // Not recursive: a folder that is no longer there (a worktree removed after merging) must not be
  // brought back empty, or the launch would not notice it is gone.
  try { await mkdir(dir); } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== 'EEXIST') return;
  }
  await excludeInRepo(cwd, LINE, [TMP_DIR]);
}

/**
 * Whether a session left anything in the scratch folder of `cwd`: a file (or a link) at any depth.
 * Empty folders do not count (the one every launch makes, a clone's leftover). Stops at the first
 * one found. Unreadable says yes: the caller then keeps the folder rather than lose it.
 */
export async function hasTmpFiles(cwd: string): Promise<boolean> {
  const walk = async (dir: string): Promise<boolean> => {
    const d = await opendir(dir);
    for await (const e of d) {
      if (!e.isDirectory()) return true;
      if (await walk(join(dir, e.name))) return true;
    }
    return false;
  };
  try { return await walk(join(cwd, TMP_DIR)); } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

/**
 * Keeps a path of Battuta's out of git in the repository `cwd` is in, through that repository's own
 * exclude file (`info/exclude` of its common git folder: private to this copy, never committed), so
 * the project's .gitignore stays the person's. `line` is added once; `same` are other spellings that
 * already count. Never throws, and writes nothing through a link or where the git folder is not
 * one git made: then the path just shows in git.
 */
export async function excludeInRepo(cwd: string, line: string, same: string[] = []): Promise<void> {
  const gitDir = await gitDirOf(cwd);
  if (!gitDir) return;
  const file = join(gitDir, 'info', 'exclude');
  try {
    // Never written through a link: its «info» folder a real one, and the exclude file a plain one.
    const info = await lstat(join(gitDir, 'info')).catch(() => null);
    if (!info?.isDirectory()) return;
    const was = await lstat(file).catch(() => null);
    if (was && !was.isFile()) return;
    const now = (await readFile(file, 'utf8').catch(() => null)) ?? '';
    if (now.split(/\r?\n/).some((l) => l.trim() === line || same.includes(l.trim()))) return;
    // Appended, never rewritten: a failure cannot empty the user's own exclude file; a duplicate
    // from two launches at once is harmless to git.
    const sep = now && !now.endsWith('\n') ? '\n' : '';
    await appendFile(file, `${sep}${line}\n`);
  } catch { /* its exclude file cannot be written: the path still works */ }
}

/**
 * The repo's git directory: `.git` a folder, or the folder a `.git` file points to (a linked
 * worktree's, then its common one; or a submodule's). A `.git` file can name any folder, so it is only
 * followed to a real git folder that names this one back: a worktree's `gitdir` file is this `.git`,
 * or a submodule's `core.worktree` is this folder. Anything else: null, and nothing is written.
 */
async function gitDirOf(cwd: string): Promise<string | null> {
  const dot = join(cwd, '.git');
  try {
    const st = await lstat(dot);
    if (st.isDirectory()) return dot;
    if (!st.isFile()) return null;
    const m = /^gitdir:\s*(.+)$/m.exec(await readFile(dot, 'utf8'));
    if (!m?.[1]) return null;
    const pointed = m[1].trim();
    const gitDir = isAbsolute(pointed) ? pointed : resolve(cwd, pointed);
    // A worktree's own git folder has its HEAD, not its objects (those are the common one's).
    const head = await stat(join(gitDir, 'HEAD')).catch(() => null);
    if (!head?.isFile() || !(await namesBack(gitDir, cwd, dot))) return null;
    // A linked worktree's gitdir holds a «commondir» file: the exclude file is the common one's.
    const common = (await readFile(join(gitDir, 'commondir'), 'utf8').catch(() => null))?.trim();
    const root = common ? (isAbsolute(common) ? common : resolve(gitDir, common)) : gitDir;
    return (await isGitDir(root)) ? root : null;
  } catch { return null; }
}

/** A git folder as git makes one: its HEAD and its objects. */
async function isGitDir(dir: string): Promise<boolean> {
  const [head, objects] = await Promise.all([stat(join(dir, 'HEAD')).catch(() => null), stat(join(dir, 'objects')).catch(() => null)]);
  return !!head?.isFile() && !!objects?.isDirectory();
}

/** Whether a git folder names this folder back: a worktree's `gitdir` file, or a submodule's `core.worktree`. */
async function namesBack(gitDir: string, cwd: string, dot: string): Promise<boolean> {
  const real = (p: string) => realpath(p).catch(() => null);
  const back = (await readFile(join(gitDir, 'gitdir'), 'utf8').catch(() => null))?.trim();
  if (back) {
    const named = await real(isAbsolute(back) ? back : resolve(gitDir, back));
    return !!named && named === (await real(dot));
  }
  const config = await readFile(join(gitDir, 'config'), 'utf8').catch(() => null);
  const worktree = /^\s*worktree\s*=\s*(.+?)\s*$/m.exec(config ?? '')?.[1];
  if (!worktree) return false;
  const named = await real(isAbsolute(worktree) ? worktree : resolve(gitDir, worktree));
  return !!named && named === (await real(cwd));
}
