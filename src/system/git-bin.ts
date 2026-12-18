import { execFile } from 'node:child_process';
import { access, constants } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { whichAll } from './exec.ts';
import { withoutSecrets } from './exec.ts';

/**
 * The one place that finds git (spec 6, «Git»). Every part of Battuta that runs git asks here, and
 * a test fails if a file runs git by its name (test/git-callers.test.ts).
 *
 * macOS ships /usr/bin/git as a stand-in: without the command line tools, running it opens the
 * system's offer to install them, once per run. So on macOS, and only for that path, git counts as
 * missing when the real one it hands over to is not there (DEVELOPER_DIR, else `xcode-select -p`,
 * which never opens the offer). A git in any other folder (Homebrew, a package) is used as it is.
 */
export const MAC_STAND_IN = '/usr/bin/git';

export interface FoundGit {
  path: string | null;
  /** Only the macOS stand-in was found: the command line tools would bring git (Estado says so). */
  macTools: boolean;
}

export interface GitDeps {
  platform?: NodeJS.Platform;
  /** Every git on PATH, in order. */
  candidates?: (env: Record<string, string | undefined>) => Promise<string[]>;
  /** The active developer folder, as `xcode-select -p` prints it; null when there is none. */
  xcodeSelect?: () => Promise<string | null>;
  runnable?: (path: string) => Promise<boolean>;
  now?: () => number;
}

const xcodeSelect = () => new Promise<string | null>((resolve) => {
  execFile('/usr/bin/xcode-select', ['-p'], { timeout: 5000, windowsHide: true, env: withoutSecrets() }, (err, out) => resolve(err ? null : String(out).trim() || null));
});
const runnable = (p: string) => access(p, constants.X_OK).then(() => true, () => false);

/** Whether the stand-in has a real git behind it: the developer folder's, or the Xcode bundle's. */
async function standInWorks(env: Record<string, string | undefined>, d: GitDeps): Promise<boolean> {
  const dev = env.DEVELOPER_DIR || await (d.xcodeSelect ?? xcodeSelect)();
  // Only an absolute folder: a relative one would be looked up from wherever Battuta runs.
  if (!dev || !isAbsolute(dev)) return false;
  const is = d.runnable ?? runnable;
  // Never the stand-in itself as its own git (a developer folder of «/»).
  const real = (p: string) => p !== MAC_STAND_IN && is(p);
  return (await real(join(dev, 'usr', 'bin', 'git'))) || (await real(join(dev, 'Contents', 'Developer', 'usr', 'bin', 'git')));
}

export async function findGit(env: Record<string, string | undefined> = process.env, d: GitDeps = {}): Promise<FoundGit> {
  const all = await (d.candidates ?? ((e) => whichAll('git', e)))(env);
  if ((d.platform ?? process.platform) !== 'darwin') return { path: all[0] ?? null, macTools: false };
  let standIn = false;
  for (const p of all) {
    if (p !== MAC_STAND_IN) return { path: p, macTools: false };
    if (await standInWorks(env, d)) return { path: p, macTools: false };
    standIn = true;
  }
  return { path: null, macTools: standIn };
}

/** A missing git is looked for again after this long: tools installed meanwhile need no restart. */
const MISSING_FOR_MS = 30_000;
const cache = new Map<string, { path: string | null; until: number }>();

/** git's path for running it, or null when there is none to run. A found git is kept; a missing one, briefly. */
export async function gitBinary(env: Record<string, string | undefined> = process.env, d: GitDeps = {}): Promise<string | null> {
  const now = (d.now ?? Date.now)();
  const key = `${env.PATH ?? env.Path ?? ''}\0${env.DEVELOPER_DIR ?? ''}`;
  const hit = cache.get(key);
  if (hit && hit.until > now) return hit.path;
  const { path } = await findGit(env, d);
  cache.set(key, { path, until: path ? Infinity : now + MISSING_FOR_MS });
  return path;
}

/** For the tests. */
export function forgetGit(): void { cache.clear(); }
