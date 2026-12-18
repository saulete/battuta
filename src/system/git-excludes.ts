import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { open, lstat, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { withoutSecrets } from './exec.ts';
import { gitBinary } from './git-bin.ts';

/**
 * What git also ignores beyond a folder's .gitignore files: its repository's
 * `.git/info/exclude` and the user's global excludes file (`core.excludesFile`, by default
 * `~/.config/git/ignore`). Historial and the document search ask a hidden git of Battuta's, isolated
 * from the folder's repository and from the user's config, so it sees neither. Both are read here as
 * plain text, never rewritten, and handed to that git as its own excludes file; when the folder is
 * inside a repository, that git looks from the repository's top, as git does (history.ts). Nothing
 * of the repository is ever run.
 */

/** A file bigger than this is not an excludes file anyone wrote: not read. */
export const MAX_EXCLUDES = 1024 * 1024;
export const toPosix = (p: string) => p.split(sep).join('/');

/** Why an excludes file that is there was not read: logged, never silent (the rest still applies). */
export type Unread = (path: string, why: 'too-big' | 'not-a-file' | 'unreadable' | 'relative') => void;
const warned = new Set<string>();
/** Once per file and reason in a run: Battuta's log says which excludes file was left out. */
export const logUnread: Unread = (path, why) => {
  if (warned.has(`${why}:${path}`)) return;
  warned.add(`${why}:${path}`);
  console.warn(`git-excludes: ${path} not read (${why}); the other ignore rules still apply`);
};

/**
 * A text file, if it is one and not too big; null otherwise (and `unread` told why, if it is there).
 * Read through one open handle (checked with fstat, at most MAX_EXCLUDES + 1 bytes), so nothing
 * swapped in between is read. `follow`: a link is followed (the person's own global file, often a
 * link into their dotfiles); without it, a link is refused (a file of a repository).
 */
export async function readSmall(path: string, o: { follow?: boolean; unread?: Unread } = {}): Promise<string | null> {
  const unread = o.unread ?? logUnread;
  // Without `follow`, the file is the one seen before opening it: a link is refused by its own look
  // (O_NOFOLLOW does not exist on Windows) and the opened file must be that same file (dev and ino),
  // so one swapped in between is not read. `follow` is the person's own file, often a link.
  const before = o.follow ? null : await lstat(path, { bigint: true }).catch(() => null);
  if (!o.follow) {
    if (!before) return null;
    if (before.isSymbolicLink()) { unread(path, 'not-a-file'); return null; }
  }
  let h;
  try {
    h = await open(path, constants.O_RDONLY | (o.follow ? 0 : (constants.O_NOFOLLOW ?? 0)) | (constants.O_NONBLOCK ?? 0));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    unread(path, code === 'ELOOP' ? 'not-a-file' : 'unreadable');
    return null;
  }
  try {
    const s = await h.stat({ bigint: true });
    if (!s.isFile()) { unread(path, 'not-a-file'); return null; }
    if (before && (s.dev !== before.dev || s.ino !== before.ino)) { unread(path, 'unreadable'); return null; }
    const size = Number(s.size);
    if (size > MAX_EXCLUDES) { unread(path, 'too-big'); return null; }
    // One byte more than it said: a file that grew past the cap meanwhile is caught.
    const buf = Buffer.allocUnsafe(size + 1);
    const { bytesRead } = await h.read(buf, 0, buf.length, 0);
    if (bytesRead > MAX_EXCLUDES) { unread(path, 'too-big'); return null; }
    return buf.subarray(0, bytesRead).toString('utf8');
  } catch {
    unread(path, 'unreadable');
    return null;
  } finally {
    await h.close().catch(() => {});
  }
}

/**
 * The repository `root` is in, as git finds it: its top folder and the git folder its `info/exclude`
 * lives in. `.git` is a git folder (or a link to one) with a HEAD, as git asks (an empty `.git`
 * is walked past), or the file of a linked worktree or a submodule (`gitdir:`, with its `commondir`),
 * which must lead to real git folders too (a `.git` link to a file is not read: links are never
 * followed for a repository's files). Walking up from `root`, at most 64 folders; null outside any
 * repository.
 */
export async function repoOf(root: string): Promise<{ top: string; common: string } | null> {
  let dir = resolve(root);
  const isGitDir = async (d: string) => !!(await stat(join(d, 'HEAD')).catch(() => null));
  for (let i = 0; i < 64; i++) {
    const dotGit = join(dir, '.git');
    const s = await stat(dotGit).catch(() => null);
    if (s?.isDirectory() && (await isGitDir(dotGit))) return { top: dir, common: dotGit };
    if (s?.isFile()) {
      const m = /^gitdir:\s*(.+?)\s*$/m.exec((await readSmall(dotGit)) ?? '');
      if (!m) return null;
      const gitDir = resolve(dir, m[1]!);
      const commondir = (await readSmall(join(gitDir, 'commondir')))?.trim();
      const common = commondir ? resolve(gitDir, commondir) : gitDir;
      return (await isGitDir(gitDir)) && (await isGitDir(common)) ? { top: dir, common } : null;
    }
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  return null;
}

/**
 * What git would add for `root` beyond its .gitignore files: the repository's top (to look from) and
 * its `info/exclude` text, unchanged; `top` is `root` outside any repository.
 */
export async function repoExcludes(root: string, unread: Unread = logUnread): Promise<{ top: string; text: string }> {
  const repo = await repoOf(root);
  if (!repo) return { top: resolve(root), text: '' };
  const sub = relative(repo.top, resolve(root));
  if (sub.startsWith('..') || isAbsolute(sub)) return { top: resolve(root), text: '' };
  return { top: repo.top, text: (await readSmall(join(repo.common, 'info', 'exclude'), { unread })) ?? '' };
}

/**
 * `core.excludesFile` of the system and global config, as git reads them, the global one winning:
 * only that key, with their includes (off by default once a scope is named), from the temporary
 * folder so no `includeIf "gitdir:"` can match a repository, never with what points git at one.
 * As `safe.directory` is read for Control de versiones (git-head.ts). The system file is skipped
 * when GIT_CONFIG_NOSYSTEM says so. Null when neither sets it (or git is missing); a failure other
 * than «not set» is logged and rejected (never taken for «unset»).
 */
export async function readExcludesFileKey(env: Record<string, string | undefined>): Promise<string | null> {
  const g = await gitBinary();
  if (!g) return null;
  // As git-head.ts reads safe.directory: the person's own GIT_CONFIG_GLOBAL and GIT_CONFIG_NOSYSTEM
  // count (they say where their config is); what points git at a repository does not.
  const e: NodeJS.ProcessEnv = { ...withoutSecrets(env), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'GIT_NAMESPACE', 'GIT_PREFIX']) delete e[k];
  const one = (scope: string) => new Promise<string | null>((done, fail) => {
    execFile(g, ['config', scope, '--includes', '--type=path', '--get', 'core.excludesFile'], { cwd: tmpdir(), env: e, timeout: 10_000, windowsHide: true, maxBuffer: 64 * 1024 }, (err, out) => {
      const v = String(out ?? '').trim();
      // Exit 1 is «not set»; anything else (a broken config, a time-out) fails, and is said in the log.
      if (err && (err as { code?: unknown }).code !== 1) {
        console.warn(`git-excludes: git config ${scope} core.excludesFile failed (${err.message.split('\n')[0]})`);
        fail(err);
        return;
      }
      done(err || !v ? null : v);
    });
  });
  const noSystem = !!env.GIT_CONFIG_NOSYSTEM && !/^(0|false|no|off)$/i.test(env.GIT_CONFIG_NOSYSTEM.trim());
  // Without a home (and no GIT_CONFIG_GLOBAL) there is no global config: unset, not a failure (git
  // itself refuses `--global` then).
  const hasGlobal = !!(env.HOME ?? env.USERPROFILE ?? env.GIT_CONFIG_GLOBAL);
  return (hasGlobal ? await one('--global') : null) ?? (noSystem ? null : await one('--system'));
}

/**
 * Where the user's global excludes file is: `core.excludesFile` (`readKey`), else git's default
 * `$XDG_CONFIG_HOME/git/ignore` or `~/.config/git/ignore`. A relative value is not followed (git
 * would take it from the repository it runs in) and is logged. Null without a home.
 */
export async function globalExcludesPath(env: Record<string, string | undefined>, readKey: () => Promise<string | null> = () => readExcludesFileKey(env), unread: Unread = logUnread): Promise<string | null> {
  const home = env.HOME ?? env.USERPROFILE;
  const set = await readKey();
  if (set) {
    if (isAbsolute(set)) return set;
    unread(set, 'relative');
    return null;
  }
  if (!home) return null;
  const xdg = env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : join(home, '.config');
  return join(xdg, 'git', 'ignore');
}

let globalFile: { at: number; path: Promise<string | null> } | null = null;
/**
 * The person's global excludes file for a git run by Battuta with its own config (`-c
 * core.excludesFile=…`: «Buscar en el proyecto» and the grey of the Files tree), looked
 * up again each minute; only an absolute path on one line.
 */
export async function globalExcludesFile(env: Record<string, string | undefined>): Promise<string | null> {
  const now = Date.now();
  if (!globalFile || now - globalFile.at > 60_000) globalFile = { at: now, path: globalExcludesPath(env).catch(() => null) };
  const p = await globalFile.path;
  return p && isAbsolute(p) && !/[\r\n]/.test(p) ? p : null;
}
