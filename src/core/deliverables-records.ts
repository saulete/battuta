import { z } from 'zod';

/**
 * The records of Entregables' versions (spec 6): one hidden file per kept content, with every time it
 * was kept (its path, its project, the session, whether it was shown), so the register can be rebuilt
 * from the folders of copies.
 */

/**
 * Where the record of each version lives (`.records/<project folder>/<sha256>.json`): beside the
 * folders of copies, never inside one, so a copy's viewer and its search never list it.
 */
export const RECORDS_DIR = '.records';
/** Entries kept in one record: the newest. */
export const FICHA_MAX = 200;
/** A record read back is a plain file of at most this many bytes (`rebuildFromRecords`). */
export const RECORD_MAX_BYTES = 256 * 1024;
/** A record on its way to the trash with its expired copy, beside it in the copies' folder (`expireAuto`). */
export const recordBeside = (sha256: string) => `.${sha256}.record.json`;
export const FichaSchema = z.object({
  version: z.literal(1), sha256: z.string(),
  entries: z.array(z.object({ path: z.string(), projectPath: z.string(), sessionId: z.string(), at: z.number(), shown: z.boolean() }).loose()),
}).loose();
/**
 * A record's entries within FICHA_MAX, so a rebuild never loses the row a chat card names: first the
 * newest shown entry of each row (by its id; by path and session for entries from before ids), then
 * the newest entry of each other row, then the rest, newest first, as far as there is room; in their
 * order.
 */
export function trimEntries<E extends { path: string; sessionId: string; shown: boolean; id?: unknown }>(all: E[], max = FICHA_MAX): E[] {
  if (all.length <= max) return all;
  const keyOf = (e: E) => (typeof e.id === 'string' ? `id:${e.id}` : `${e.path}|${e.sessionId}`);
  const shown: number[] = [];
  const heads: number[] = [];
  const rest: number[] = [];
  const seenShown = new Set<string>();
  const seenHead = new Set<string>();
  for (let i = all.length - 1; i >= 0; i--) {
    const e = all[i]!;
    const k = keyOf(e);
    if (e.shown && !seenShown.has(k)) { seenShown.add(k); seenHead.add(k); shown.push(i); continue; }
    if (!seenHead.has(k)) { seenHead.add(k); heads.push(i); continue; }
    rest.push(i);
  }
  const keep = new Set([...shown, ...heads, ...rest].slice(0, max));
  return all.filter((_, i) => keep.has(i));
}
