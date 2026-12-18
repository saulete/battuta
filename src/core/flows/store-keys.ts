import { createHash } from 'node:crypto';
import type { StoreValue } from '../data-store.ts';

/** The ids and the JSON of the flows' rows, shared by store-state.ts and after-click.ts. */

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
export const hid = (prefix: string, ...parts: string[]) => prefix + sha(parts.join('\0')).slice(0, 40);

/** A case is the routine and its file's sha256: the same invoice never passes twice, whatever its name or the version. */
export const caseId = (routine: string, caseKey: string) => hid('c', routine, caseKey);

/** A version of a flow's memory (memory.ts): its number and bytes are the id, so the same one again is one row. */
export const memoryId = (routine: string, seq: number, body: string) => hid('m', routine, String(seq), body);

/**
 * Where a waiting case with steps after the click keeps its file, its key and its data, beside what
 * its steps left: no step id can start with `#`.
 */
export const CASE_SLOT = '#caso';

export const json = (v: unknown): string => JSON.stringify(v ?? null);
export function parse<T>(v: StoreValue | undefined, fallback: T): T {
  if (typeof v !== 'string') return fallback;
  try { return JSON.parse(v) as T; } catch { return fallback; }
}
