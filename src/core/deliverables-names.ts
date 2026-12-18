import { basename, extname } from 'node:path';
import type { DeliverableRecord } from './deliverables.ts';
import { FALLBACK_FOLDER, folderNameOf } from '../shared/folder-name.ts';

/**
 * The names Entregables gives its copies (spec 6), apart from the register: pure, the same on
 * Windows, macOS and Linux.
 */

const pad = (n: number) => String(n).padStart(2, '0');
/** The local date, as the name of a copy starts. */
export const dayOf = (at: number) => { const d = new Date(at); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
/** A name that keeps no ASCII letter or digit (only symbols, or another script) is called this. */
const FALLBACK_FILE = 'file';

/**
 * The name of a copy: `AAAA-MM-DD name.ext`, and `AAAA-MM-DD name (n).ext` from the second one on.
 * The name is cleaned as a project folder is (`folderNameOf`: lower case, so two names that only
 * differ by case are one; nothing Windows refuses; no device name; at most 64 characters), and the
 * extension keeps only letters and digits: the same name on Windows, macOS and Linux.
 */
export function copyName(original: string, at: number, n = 1): string {
  const { stem, ext } = cleanName(original);
  return `${dayOf(at)} ${stem}${n > 1 ? ` (${n})` : ''}${ext ? `.${ext}` : ''}`;
}

/** A file's name cleaned as copies have it: its stem as a folder name, its extension letters and digits. */
function cleanName(original: string): { stem: string; ext: string } {
  const ext0 = extname(original);
  const stem0 = ext0 ? original.slice(0, -ext0.length) : original;
  const ext = ext0.slice(1).normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16);
  const slug = folderNameOf(stem0);
  return { stem: !slug || (slug === FALLBACK_FOLDER && !/[a-z0-9]/i.test(stem0)) ? FALLBACK_FILE : slug, ext };
}

/**
 * The name of a version kept by content hash (an earlier scheme): its content's hash and the extension cleaned as
 * `copyName` cleans it. One file per content in a project's folder; a version before this one keeps
 * the name in the register as it is (a name it does not give), and never sends it to the trash.
 */
export function blobName(original: string, sha256: string): string {
  const { ext } = cleanName(original);
  return `${sha256}${ext ? `.${ext}` : ''}`;
}

/** The local time, as `HH.MM`: no colon, which Windows refuses in a name. */
const timeOf = (at: number) => { const d = new Date(at); return `${pad(d.getHours())}.${pad(d.getMinutes())}`; };

/**
 * The name of a version kept in the readable scheme, in a file manager: `step` 1 is the day's
 * name (`AAAA-MM-DD name.ext`, the one `copyName` gives), 2 adds the time (`AAAA-MM-DD HH.MM
 * name.ext`), and from 3 on « (n)» after it, for two different contents in the same minute.
 */
export function versionName(original: string, at: number, step: number): string {
  const { stem, ext } = cleanName(original);
  const e = ext ? `.${ext}` : '';
  if (step <= 1) return `${dayOf(at)} ${stem}${e}`;
  return `${dayOf(at)} ${timeOf(at)} ${stem}${step > 2 ? ` (${step - 1})` : ''}${e}`;
}

/**
 * The name a copy is seen and downloaded with: the first day its document was shown and
 * its clean name, without that date when the name already has one.
 */
export function shownName(original: string, firstAt: number): string {
  const { stem, ext } = cleanName(original);
  const dated = /(^|[^0-9])(\d{4}-\d{2}-\d{2}|\d{8})([^0-9]|$)/.test(stem);
  return `${dated ? '' : `${dayOf(firstAt)} `}${stem}${ext ? `.${ext}` : ''}`;
}

/**
 * What `copyName` and `versionName` make: the date, the time when it has one, a clean name, its «(n)»
 * and an extension of letters and digits.
 */
export const COPY_NAME = /^\d{4}-\d{2}-\d{2}( \d{2}\.\d{2})? [a-z0-9-]+( \(\d+\))?(\.[a-z0-9]{1,16})?$/;
/** What `blobName` makes. */
export const BLOB_NAME = /^[0-9a-f]{64}(-\d{1,6})?(\.[a-z0-9]{1,16})?$/;
/**
 * The name a row is shown with: its file's own name, the one the session gave it.
 * Except when that file is one of Battuta's own copies brought back into a project (a copy downloaded
 * or taken from the data folder, and shown or written again by a session): its name is then a name
 * Battuta gave (`copyName`, `versionName`, `blobName`), and the row takes the original's from the
 * register, the record that kept that copy from a file of another name. Not found there (or two
 * originals for one copy name): the date, time and «(n)» Battuta put before and after are taken off.
 * A file of the person's that only looks like one (never a copy's name in the register) keeps its name.
 *
 * A dated name (`copyName`, `versionName`) is looked for among the copies of the row's own project only:
 * a person's «2026-11-16 informe.md» in one project is never taken for a copy kept that day
 * in another. A hashed one (`blobName`) cannot be a person's by chance: it is looked for everywhere.
 * `marked` is the whole register, whatever the rows asked for (Te toca's are only the pending ones).
 */
export function rowNames(marked: readonly Pick<DeliverableRecord, 'path' | 'copy' | 'projectPath'>[]): (path: string, projectPath: string) => string {
  const keyOf = (name: string, projectPath: string) => (BLOB_NAME.test(name) ? name : `${projectPath}\0${name}`);
  const copies = new Set<string>();
  /** By copy: each original's name, with its own key (in the project of the record that kept it). */
  const originals = new Map<string, Map<string, string>>();
  for (const r of marked) {
    const name = r.copy?.file.split('/')[1];
    if (!name) continue;
    const key = keyOf(name, r.projectPath);
    copies.add(key);
    const own = basename(r.path);
    if (own !== name) originals.set(key, (originals.get(key) ?? new Map()).set(own, keyOf(own, r.projectPath)));
  }
  // An «original» that is itself a copy brought back is not one.
  for (const set of originals.values()) for (const [o, k] of set) if (copies.has(k)) set.delete(o);
  return (path, projectPath) => {
    const own = basename(path);
    const key = keyOf(own, projectPath);
    if (!copies.has(key)) return own;
    const set = originals.get(key);
    if (set?.size === 1) return [...set.keys()][0]!;
    return COPY_NAME.test(own) ? own.replace(/^\d{4}-\d{2}-\d{2}( \d{2}\.\d{2})? /, '').replace(/ \(\d+\)(?=(\.[a-z0-9]{1,16})?$)/, '') : own;
  };
}
/** `rowNames` once per register read: the tray and the card ask it for every row. */
const namesCache = new WeakMap<readonly unknown[], (path: string, projectPath: string) => string>();
export const namesOf = (marked: readonly DeliverableRecord[]) => {
  let f = namesCache.get(marked);
  if (!f) { f = rowNames(marked); namesCache.set(marked, f); }
  return f;
};
