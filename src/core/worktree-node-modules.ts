import { join } from 'node:path';
import { cloneDir } from '../system/clone-dir.ts';
import { ignoredNames } from '../system/git-head.ts';
import { readTextIfAny } from '../system/store.ts';
import { ensureTmpDir, TMP_DIR } from '../system/tmp-dir.ts';

interface LockEntry { version?: string; resolved?: string; integrity?: string; link?: boolean; optional?: boolean }

function packagesOf(text: string | null): Record<string, LockEntry> | null {
  if (!text) return null;
  try {
    const p = (JSON.parse(text) as { packages?: unknown }).packages;
    return p && typeof p === 'object' ? (p as Record<string, LockEntry>) : null;
  } catch { return null; }
}

/**
 * Whether the main checkout's install can be cloned as it is: one `node_modules` at the top whose
 * contents (npm's own record of them, `node_modules/.package-lock.json`) are what the lockfile asks
 * for. Every installed package is in the lockfile with the same version, source and integrity, and
 * every package of the lockfile is installed unless it is optional (the build of another system,
 * which npm leaves out): a `node_modules` left behind by a pull without `npm ci` says no. Workspaces
 * (a key outside `node_modules/`, as `packages/a`: their own `node_modules` would be missing) and
 * links (`link: true`, a `file:` dependency or a workspace: a relative link points elsewhere from the
 * worktree) say no. Unreadable says no.
 */
export function installedMatchesLock(lockText: string | null, installedText: string | null): boolean {
  const lock = packagesOf(lockText);
  const installed = packagesOf(installedText);
  if (!lock || !installed) return false;
  for (const [k, v] of [...Object.entries(lock), ...Object.entries(installed)]) {
    if (k !== '' && !k.startsWith('node_modules/')) return false;
    if (v?.link === true) return false;
  }
  const same = (a: LockEntry, b: LockEntry) => a.version === b.version && a.resolved === b.resolved && a.integrity === b.integrity;
  for (const [k, v] of Object.entries(installed)) {
    const want = lock[k];
    if (!want || !same(want, v)) return false;
  }
  for (const [k, v] of Object.entries(lock)) {
    if (k === '' || installed[k] || v.optional === true) continue;
    return false;
  }
  return true;
}

/** Caches inside `node_modules` that keep absolute paths of the main checkout: left out of the clone. */
const CACHES = ['.cache', '.vite'];

/**
 * A new worktree's `node_modules`, cloned from the main checkout's: about 10 MB on disk instead
 * of a whole install, and nothing shared with the main one afterwards (copy on write). Only when the
 * worktree's lockfile is byte for byte the main one's, the main `node_modules` is what that lockfile
 * asks for, and git ignores `node_modules` and the scratch folder in the worktree; never over a
 * `node_modules` already there. Without cloning (another filesystem, Windows, a container's overlay),
 * or past its time, nothing is made and the assistant installs as before. Never throws.
 */
export async function cloneNodeModules(mainFolder: string, folder: string, o: { clone?: typeof cloneDir } = {}): Promise<boolean> {
  try {
    const [mainLock, lock] = await Promise.all([readTextIfAny(join(mainFolder, 'package-lock.json')), readTextIfAny(join(folder, 'package-lock.json'))]);
    if (!mainLock || mainLock !== lock) return false;
    if (!installedMatchesLock(mainLock, await readTextIfAny(join(mainFolder, 'node_modules', '.package-lock.json')))) return false;
    await ensureTmpDir(folder);
    // Asked as folders («node_modules/»): the usual rule names a folder, and the new worktree has none
    // yet. The person's global excludes file is not read: a rule only there says no, the safe side.
    const ignored = await ignoredNames(folder, ['node_modules/', `${TMP_DIR}/`], { timeoutMs: 10_000 });
    if (!ignored?.has('node_modules/') || !ignored.has(`${TMP_DIR}/`)) return false;
    return await (o.clone ?? cloneDir)(join(mainFolder, 'node_modules'), join(folder, 'node_modules'), { scratch: join(folder, TMP_DIR), drop: CACHES });
  } catch {
    return false;
  }
}
