import { SettingsSchema, type Settings } from './prefs.ts';
import { fileStamp, readTextIfAny, writeJsonAtomic } from '../system/store.ts';

/**
 * The server's settings.json is shared: with several people each core keeps its own copy in memory,
 * and another core may have written the file since. So a save never writes the whole copy: it reads
 * the file again and changes only the fields this core changed since it last read or wrote it (the
 * rest stays as the file has it), and a look at the file now and then (`refreshSettings`) brings
 * into memory what another core changed, so an old value is not used until a restart. The
 * fields this core is changing right now are never overwritten by what is read.
 */

type Fields = Record<string, unknown>;
/** Per copy in memory: each field as this core last saw it in the file, and the file's stamp then. */
const seen = new WeakMap<Settings, { base: Fields; stamp: string | null }>();
/** One read-merge-write or refresh at a time per file, in this process. */
const queues = new Map<string, Promise<unknown>>();

const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)) as T);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const stampOf = fileStamp;
const readFields = async (file: string): Promise<Fields | null> => {
  const text = await readTextIfAny(file);
  if (text === null) return null;
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Fields : null;
  } catch { return null; }
};

const serial = <T>(file: string, fn: () => Promise<T>): Promise<T> => {
  const next = (queues.get(file) ?? Promise.resolve()).catch(() => {}).then(fn);
  queues.set(file, next);
  next.finally(() => { if (queues.get(file) === next) queues.delete(file); }).catch(() => {});
  return next;
};

/** What the file holds now, as the schema reads it; null when it cannot be read as settings. */
const parsed = (raw: Fields | null): Fields | null => {
  if (!raw) return null;
  const r = SettingsSchema.safeParse(raw);
  return r.success ? r.data as Fields : null;
};

/**
 * Brings `fresh` into the copy: each field still as this core last saw it takes the file's value;
 * a field this core changed meanwhile keeps its own (the next save writes it).
 */
function apply(settings: Settings, fresh: Fields, stamp: string | null): void {
  const mine = settings as unknown as Fields;
  const before = seen.get(settings)?.base ?? {};
  const base: Fields = {};
  for (const k of new Set([...Object.keys(mine), ...Object.keys(fresh)])) {
    // Only what differs is replaced: an object nobody changed keeps its identity.
    if (same(mine[k], before[k]) && !same(mine[k], fresh[k])) {
      if (fresh[k] === undefined) delete mine[k]; else mine[k] = clone(fresh[k]);
    }
    if (fresh[k] !== undefined) base[k] = clone(fresh[k]);
  }
  seen.set(settings, { base, stamp });
}

/** The copy as read at start: what it is compared with at the first save. */
export async function rememberSettings(file: string, settings: Settings): Promise<void> {
  seen.set(settings, { base: clone(settings) as unknown as Fields, stamp: await stampOf(file) });
}

/** Writes only what this core changed onto what the file holds now (atomic, as every write), then takes the rest. */
export function writeSettings(file: string, settings: Settings): Promise<void> {
  return serial(file, async () => {
    const mine = settings as unknown as Fields;
    const base = seen.get(settings)?.base ?? {};
    // No file yet, or one that is not settings: the whole copy, as before.
    const read = await readFields(file);
    const merged: Fields = read && parsed(read) ? { ...read } : clone(mine);
    for (const k of new Set([...Object.keys(mine), ...Object.keys(base)])) {
      if (same(mine[k], base[k])) continue;
      if (mine[k] === undefined) delete merged[k]; else merged[k] = clone(mine[k]);
    }
    await writeJsonAtomic(file, merged);
    apply(settings, parsed(merged) ?? (clone(settings) as unknown as Fields), await stampOf(file));
  });
}

/** When the file changed since this core last saw it, takes what another core wrote. */
export function refreshSettings(file: string, settings: Settings): Promise<void> {
  return serial(file, async () => {
    const stamp = await stampOf(file);
    if (stamp === null || stamp === seen.get(settings)?.stamp) return;
    const fresh = parsed(await readFields(file));
    if (fresh) apply(settings, fresh, stamp);
  });
}
