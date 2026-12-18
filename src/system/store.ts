import { constants } from 'node:fs';
import { mkdir, readFile, readdir, rename, open, rm, appendFile, copyFile, stat, chmod } from 'node:fs/promises';
import { dirname, basename, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { ZodType } from 'zod';
import { renameWithRetry, syncDir, syncFile } from './durable.ts';

/**
 * Reads a JSON data file and validates it. A missing file gives the fallback; a broken file or one
 * with another version is renamed to `<name>.broken-<time>` (or copied there, if it cannot be
 * renamed), kept for inspection, and gives the fallback too. `onBroken` hears where that copy is
 * (Estado says so). If no copy can be made at all, it throws and Battuta does not start
 * with that file: the next save would write over the only one.
 */
export async function readJson<T>(file: string, schema: ZodType<T>, fallback: () => T, opts: { onBroken?: (copy: string) => void } = {}): Promise<T> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return fallback();
    throw e;
  }
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    if (parsed.success) return parsed.data;
  } catch {
    // not JSON
  }
  // The file may have been replaced by a writer between the read and this moment (its write is a
  // rename): look again before setting it aside, or the valid new content would go to the copy and
  // the file would disappear.
  try {
    const fresh = schema.safeParse(JSON.parse(await readFile(file, 'utf8')));
    if (fresh.success) return fresh.data;
  } catch {
    // Still broken (or gone): it goes aside below.
  }
  const copy = `${file}.broken-${Date.now()}`;
  await rename(file, copy).catch(async () => { await copyFile(file, copy, constants.COPYFILE_EXCL); });
  opts.onBroken?.(copy);
  return fallback();
}

/**
 * A copy of `file` as it is now, next to it as `<name>.broken-<time>` (what is about to
 * be left out of it is kept whole). Never over another file. Returns the copy.
 */
export async function keepBrokenCopy(file: string, now = Date.now()): Promise<string> {
  const copy = `${file}.broken-${now}`;
  await copyFile(file, copy, constants.COPYFILE_EXCL);
  return copy;
}

/**
 * A private (0600) copy of a file before a migration: `<name>.<label>-<time>`. Never over another
 * file. The core keeps its data through here, without reaching for the file system itself.
 */
/** Whether a private copy of that migration label is already there (a failed attempt is not repeated). */
export async function hasPrivateCopy(file: string, label: string): Promise<boolean> {
  const prefix = `${basename(file)}.${label}-`;
  return (await readdir(dirname(file)).catch(() => [] as string[])).some((n) => n.startsWith(prefix));
}

export async function keepPrivateCopy(file: string, label: string, now = Date.now()): Promise<string> {
  for (let n = 0; n < 20; n++) {
    const copy = `${file}.${label}-${now}${n ? `-${n}` : ''}`;
    try {
      await copyFile(file, copy, constants.COPYFILE_EXCL);
      await chmod(copy, 0o600);
      return copy;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
  throw new Error(`could not keep a copy of ${file}`);
}

/** The newest `<name>.broken-<time>` of `file` younger than `maxAgeMs` (by the time in its name), or null. */
export async function recentBrokenCopy(file: string, maxAgeMs: number, now = Date.now()): Promise<{ copy: string; at: number } | null> {
  const prefix = `${basename(file)}.broken-`;
  let best: { copy: string; at: number } | null = null;
  for (const name of await readdir(dirname(file)).catch(() => [] as string[])) {
    if (!name.startsWith(prefix)) continue;
    const at = Number(name.slice(prefix.length));
    if (!Number.isFinite(at) || now - at >= maxAgeMs || now - at < -60_000) continue;
    if (!best || at > best.at) best = { copy: join(dirname(file), name), at };
  }
  return best;
}

/** Writes to the same file are queued, so a later write never lands before an earlier one. */
const queues = new Map<string, Promise<void>>();

export async function writeJsonAtomic(file: string, data: unknown, opts: { mode?: number } = {}): Promise<void> {
  await writeTextAtomic(file, JSON.stringify(data, null, 2) + '\n', opts);
}

/**
 * Temporary file in the same folder, flushed to disk, then renamed over the target (spec 4):
 * a power cut leaves either the old file or the new one, never half of one.
 */
export function writeTextAtomic(file: string, text: string, opts: { mode?: number } = {}): Promise<void> {
  const prev = queues.get(file) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(() => writeNow(file, text, opts));
  queues.set(file, next);
  next.finally(() => { if (queues.get(file) === next) queues.delete(file); }).catch(() => {});
  return next;
}

/**
 * The mode of a file written without one: 0600. Everything Battuta writes is the person's data —
 * settings, tokens, sessions —, so it is its own even where a folder is passed through.
 */
let defaultMode = 0o600;

async function writeNow(file: string, text: string, opts: { mode?: number }): Promise<void> {
  const dir = dirname(file);
  await mkdir(dir, { recursive: true });
  const tmp = join(dir, `.${basename(file)}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    const fh = await open(tmp, 'w', opts.mode ?? defaultMode);
    try {
      await fh.writeFile(text);
      if (process.platform !== 'win32') await fh.chmod(opts.mode ?? defaultMode);
      // A disk that cannot flush on demand does not stop the write; one that fails does.
      await syncFile(fh);
    } finally {
      await fh.close();
    }
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
  try {
    await renameWithRetry(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
  await syncDir(dir);
}

export async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
}

/** The names in a folder; none if it is missing. */
export async function listNames(dir: string): Promise<string[]> {
  return readdir(dir).catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return [] as string[]; throw e; });
}

/** Removes a file; fine if it is already gone. */
export async function removeFile(file: string): Promise<void> {
  await rm(file, { force: true });
}

/** Whether a plain file is there (never a folder with that name). */
export function fileExists(file: string): Promise<boolean> {
  return stat(file).then((s) => s.isFile(), () => false);
}

/**
 * Removes `file` after every write already queued for it: the same per-file queue as
 * `writeJsonAtomic`, so a delete and a write that overlap land in the order they were called in. A
 * revoke of the calendar link can never answer 204 while an issue's hash is still being written.
 */
export function removeFileQueued(file: string): Promise<void> {
  const prev = queues.get(file) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(() => rm(file, { force: true }));
  queues.set(file, next);
  next.finally(() => { if (queues.get(file) === next) queues.delete(file); }).catch(() => {});
  return next;
}

/** Appends one line to a log file (cleanup.log), creating its folder if needed. */
export async function appendLine(file: string, line: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, line.replace(/[\r\n]+/g, ' ') + '\n');
}

/**
 * Adds whole lines to a file kept under `maxBytes`: its oldest lines go, never the ones added now.
 * Written as a data file is (aside, then renamed, `writeTextAtomic`); any failure to read what is
 * there, other than its not being there, is thrown and nothing is written.
 */
export async function appendLinesCapped(file: string, added: string[], maxBytes: number): Promise<void> {
  const before = await readFile(file, 'utf8').catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return ''; throw e; });
  const tail = added.map((l) => `${l.replace(/[\r\n]+/g, ' ')}\n`).join('');
  const lines = before.split('\n').filter(Boolean).map((l) => `${l}\n`);
  let size = Buffer.byteLength(tail) + lines.reduce((n, l) => n + Buffer.byteLength(l), 0);
  while (lines.length && size > maxBytes) size -= Buffer.byteLength(lines.shift()!);
  await writeTextAtomic(file, lines.join('') + tail);
}

/**
 * A file of JSON lines without the lines `goes` takes (a line that is not JSON stays), written
 * aside and renamed; nothing is written when no line goes, or when the file is not there.
 */
export async function filterJsonLines(file: string, goes: (row: unknown) => boolean): Promise<number> {
  const before = await readFile(file, 'utf8').catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return null; throw e; });
  if (before === null) return 0;
  const lines = before.split('\n').filter(Boolean);
  const kept = lines.filter((l) => { try { return !goes(JSON.parse(l)); } catch { return true; } });
  if (kept.length === lines.length) return 0;
  await writeTextAtomic(file, kept.map((l) => `${l}\n`).join(''));
  return lines.length - kept.length;
}

/** The last lines of a log file. */
export async function tailLines(file: string, n: number): Promise<string[]> {
  const text = await readFile(file, 'utf8').catch(() => '');
  return text.split('\n').filter(Boolean).slice(-n);
}

/** Every line of a log file (empty when there is none). */
/** A file's modification time and size as one string, to see a change from outside; null if it is not there. */
export async function fileStamp(file: string): Promise<string | null> {
  try { const s = await stat(file); return `${s.mtimeMs}:${s.size}`; } catch { return null; }
}

/** A text file as it is, or null if it is not there or cannot be read. */
export async function readTextIfAny(file: string): Promise<string | null> {
  try { return await readFile(file, 'utf8'); } catch { return null; }
}

/** A text file as it is, or null only when it is not there; another failure is thrown, never hidden. */
export async function readTextFile(file: string): Promise<string | null> {
  try { return await readFile(file, 'utf8'); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; }
}

export async function readLines(file: string): Promise<string[]> {
  const text = await readFile(file, 'utf8').catch(() => '');
  return text.split('\n').filter(Boolean);
}
