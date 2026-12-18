import { realpath, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { History } from './history.ts';

/**
 * A folder's Historial erased for good (by the app that owns it): its versions and its hidden
 * repository, by the same key Historial keeps it under (its real path, and as written in case the
 * folder is already gone). Run before the folder itself goes, while its real path can still be read.
 * True when nothing of it is left.
 */
export async function eraseHistoryOf(home: string, root: string): Promise<boolean> {
  const real = await realpath(resolve(root)).catch(() => null);
  const keys = new Set([History.keyOf(resolve(root)), ...(real ? [History.keyOf(real)] : [])]);
  try {
    for (const key of keys) await rm(join(home, key), { recursive: true, force: true });
    return true;
  } catch { return false; }
}
