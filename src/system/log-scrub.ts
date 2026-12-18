import { lstat, readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { writeFileAtomic } from './library-files.ts';

/** A log past this is not read whole: said as not cleaned. */
const LOG_MAX_BYTES = 256 * 1024 * 1024;

/**
 * Battuta's own logs (`*.log` right inside its data folder: the server's output, the start at login,
 * the updates, the clean-ups) without the lines that name any of `needles`: an erased project's folder,
 * its sessions. Each is written whole to a file beside it and renamed over it, so a stop in the middle
 * never leaves it cut; only if it did not change while it was read (tried again otherwise). A process
 * that keeps the old file open to append writes on in that one until it opens it again. Answers the
 * logs it could not clean. `afterRead` lets a test write in that gap.
 */
export async function scrubLogs(dir: string, needles: string[], o: { afterRead?: (file: string) => Promise<void> } = {}): Promise<string[]> {
  const wanted = needles.filter((n) => n.length >= 3);
  if (!wanted.length) return [];
  const left: string[] = [];
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (!name.endsWith('.log')) continue;
    const file = join(dir, name);
    if (!(await scrubOne(file, wanted, o.afterRead))) left.push(`battuta:log:${name}`);
  }
  return left;
}

async function scrubOne(file: string, wanted: string[], afterRead?: (file: string) => Promise<void>): Promise<boolean> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const before = await lstat(file).catch(() => null);
    if (!before?.isFile()) return true;
    if (before.size > LOG_MAX_BYTES) return false;
    const text = await readFile(file, 'utf8').catch(() => null);
    if (text === null) return false;
    const lines = text.split('\n');
    const kept = lines.filter((l) => !wanted.some((n) => l.includes(n)));
    if (kept.length === lines.length) return true;
    await afterRead?.(file);
    const now = await stat(file).catch(() => null);
    if (!now || now.size !== before.size || now.mtimeMs !== before.mtimeMs) continue;
    try { await writeFileAtomic(file, kept.join('\n'), before.mode & 0o777); return true; } catch { return false; }
  }
  return false;
}
