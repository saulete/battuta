import { sep } from 'node:path';
import type { UnreadableFolderView } from '../shared/api.ts';
import { isDenied } from '../system/fsinfo.ts';
import type { UnreadableFile } from '../system/unreadable-file.ts';

export type { UnreadableFile } from '../system/unreadable-file.ts';

/**
 * The system said no (EPERM/EACCES) about something in `root`: an error that names a path elsewhere
 * (Battuta's own store, say) is not the project folder's.
 */
export function deniedError(e: unknown, roots: string[]): boolean {
  if (!isDenied(e)) return false;
  const at = (e as NodeJS.ErrnoException).path;
  return !at || roots.some((root) => at === root || at.startsWith(root.endsWith(sep) ? root : root + sep));
}

/** Who found a folder it could not read: the documents' pass, the Files panel, the history. */
export type UnreadableBy = UnreadableFolderView['by'][number];

export interface UnreadableDeps {
  /** Writes the file (atomically); its failure is only logged. */
  save: (data: UnreadableFile) => Promise<void>;
  /** Estado and Buscar read it again. */
  publish: () => void;
  now?: () => number;
  log?: (line: string) => void;
}

/**
 * The project folders the system did not let Battuta read (spec 6 and 6.17): on a Mac,
 * the Desktop, Documents, Downloads or iCloud while Battuta, started in the background, has no
 * permission for them. Said in Estado, in Buscar's «Documentos», in the log and by `battuta doctor`
 * (from the file, since the terminal has permissions of its own). A folder leaves the list as soon
 * as whoever saw it reads it again.
 */
export class UnreadableFolders {
  private readonly d: UnreadableDeps;
  private readonly map = new Map<string, { by: Set<UnreadableBy>; since: number }>();
  private saving: Promise<void> = Promise.resolve();

  constructor(d: UnreadableDeps) {
    this.d = d;
  }

  /** `by` could not read `path` now. Logged the first time each one sees it. */
  note(path: string, by: UnreadableBy): void {
    if (this.add(path, by)) this.changed();
  }

  /** `by` read `path` again. */
  clear(path: string, by: UnreadableBy): void {
    if (this.drop(path, by)) this.changed();
  }

  private add(path: string, by: UnreadableBy): boolean {
    let e = this.map.get(path);
    if (e?.by.has(by)) return false;
    if (!e) { e = { by: new Set(), since: (this.d.now ?? Date.now)() }; this.map.set(path, e); }
    e.by.add(by);
    (this.d.log ?? console.error)(`${by}: the system does not let Battuta read ${path} (no permission)`);
    return true;
  }

  private drop(path: string, by: UnreadableBy): boolean {
    const e = this.map.get(path);
    if (!e?.by.delete(by)) return false;
    if (!e.by.size) this.map.delete(path);
    (this.d.log ?? console.error)(`${by}: Battuta can read ${path} again`);
    return true;
  }

  /**
   * What a whole pass of `by` found: these cannot be read, and nothing else of `by` stands (a
   * project removed meanwhile, or the module turned off with `[]`).
   */
  set(by: UnreadableBy, denied: string[]): void {
    let changed = false;
    for (const [p, e] of [...this.map]) if (e.by.has(by) && !denied.includes(p)) changed = this.drop(p, by) || changed;
    for (const p of denied) changed = this.add(p, by) || changed;
    // One write and one event for the whole pass.
    if (changed) this.changed();
  }

  /** On starting: the file says nothing old (what a pass finds again is said again). */
  start(): Promise<void> {
    this.saving = this.saving.then(() => this.d.save(this.data())).catch((e: unknown) => console.error('unreadable.json:', e instanceof Error ? e.message : e));
    return this.saving;
  }

  private data(): UnreadableFile {
    return { version: 1, at: (this.d.now ?? Date.now)(), folders: this.list().slice(0, 500) };
  }

  list(): UnreadableFolderView[] {
    return [...this.map].map(([path, e]) => ({ path, by: [...e.by].sort(), since: e.since })).sort((a, b) => a.path.localeCompare(b.path));
  }

  private changed(): void {
    const data = this.data();
    this.saving = this.saving.then(() => this.d.save(data)).catch((e: unknown) => console.error('unreadable.json:', e instanceof Error ? e.message : e));
    this.d.publish();
  }

  /** The last write landed (for tests and a clean stop). */
  flushed(): Promise<void> {
    return this.saving;
  }
}
