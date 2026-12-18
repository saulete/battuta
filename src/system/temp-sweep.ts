import { lstat, opendir, readdir, rm } from 'node:fs/promises';
import { join, relative } from 'node:path';

/** How long what is left in a temporary folder of Battuta's stays: as the system does with its own. */
export const TEMP_DAYS = 3;

/**
 * Empties a temporary folder of Battuta's of what nobody touched in `days`: each entry at its top
 * whose newest time, counting everything inside, is older goes. Never through a link: times are the
 * links' own (`lstat`), a link inside goes as a link, and a folder that is itself a link is not swept.
 * What cannot be read or removed is skipped. Never throws; says how many entries went.
 */
export async function sweepOldEntries(dir: string, o: { now?: number; days?: number } = {}): Promise<number> {
  const before = (o.now ?? Date.now()) - (o.days ?? TEMP_DAYS) * 24 * 60 * 60_000;
  try {
    if (!(await lstat(dir)).isDirectory()) return 0;
  } catch { return 0; }
  const names = await readdir(dir).catch(() => [] as string[]);
  let gone = 0;
  for (const name of names) {
    const path = join(dir, name);
    // Only an entry right inside it: never anything that would lead out.
    if (relative(dir, path) !== name) continue;
    try {
      if (await touchedSince(path, before)) continue;
      await rm(path, { recursive: true, force: true });
      gone++;
    } catch { /* unreadable or held: kept, and the others go on */ }
  }
  return gone;
}

/** Whether the path or anything inside it was changed at `since` or later; a link is not followed. */
async function touchedSince(path: string, since: number): Promise<boolean> {
  const st = await lstat(path);
  if (st.mtimeMs >= since) return true;
  if (!st.isDirectory()) return false;
  const d = await opendir(path);
  for await (const e of d) {
    if (await touchedSince(join(path, e.name), since)) return true;
  }
  return false;
}
