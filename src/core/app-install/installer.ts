import { join, resolve, sep } from 'node:path';
import { APP_MANIFEST, type AppManifest } from '../apps/index.ts';
import { CONTRACT_VERSION } from '../extension.ts';
import {
  CopyRefused, copyAppFolder, makeCopiesRoot, passingName, peekAppFolder, placeOf, realPlace, removeFolder, replaceFolder, sweepPassing, writeCopies, type CopyEntry,
} from '../../system/app-copies.ts';
import { InstallRefused } from './errors.ts';
import type { InstallsView } from '../../shared/api/state.ts';

export type { InstallsView };

/** An app this start took: its id, its folder and the folder of its projects. */
export interface LoadedApp { id: string; folder: string; projectsFolder?: string }

export interface InstallerDeps {
  /** Where the copies live (`<data>-apps`). */
  root: string;
  /** Only an installation without an extension installs from the page. */
  allowed: boolean;
  dataRoot: string;
  projectsFolder: () => string;
  /** Battuta builds its own page at start: an app with screens or page templates can be taken. */
  mayBuildPage: boolean;
  /** What the start read of `installed.json`, by app id. */
  copies: Record<string, CopyEntry>;
  /** Why the start could not read `installed.json`; nothing is installed or removed until it is repaired. */
  recordProblem: string | null;
  loaded: () => LoadedApp[];
  /**
   * Reads an app's folder as the start does (manifest, contract, entries inside it by real path, id
   * not the core's, projects folder no other app keeps); throws with the reason. `outside`: where it
   * may not be.
   */
  read: (folder: string, o: { outside: string[]; others: LoadedApp[] }) => Promise<{ manifest: AppManifest }>;
  now: () => Date;
}

const said = (e: unknown) => (e instanceof Error ? e.message : String(e));
const under = (p: string, folder: string) => { const a = resolve(p); const b = resolve(folder); return a === b || a.startsWith(b + sep); };

/** Installs, updates and removes the copies, one at a time. */
export class AppInstaller {
  private copies: Record<string, CopyEntry>;
  private busy = false;
  private readonly pending = new Set<string>();
  private readonly d: InstallerDeps;
  constructor(d: InstallerDeps) { this.d = d; this.copies = { ...d.copies }; }

  view(): InstallsView {
    return {
      installable: this.d.allowed,
      copies: Object.entries(this.copies).map(([id, e]) => ({ id, source: e.source, copiedAt: e.copiedAt, ...(e.names ? { names: e.names } : {}) })),
      pending: [...this.pending],
    };
  }

  /** Copies the folder named into Battuta's own, after reading it as the start would. */
  install(named: string): Promise<{ id: string; names?: { es: string; en: string } }> {
    return this.once(() => this.take(named, null));
  }

  /** Copies its source folder again, read again first; says so when the folder is gone. */
  update(id: string): Promise<{ id: string; names?: { es: string; en: string } }> {
    return this.once(() => {
      const e = this.copyOf(id);
      if (!e) throw new InstallRefused('not-installed', { id });
      return this.take(e.source, id);
    });
  }

  /** Removes the copy and its record; its projects stay its own, closed, as with any app not installed. */
  uninstall(id: string): Promise<{ id: string; names?: { es: string; en: string } }> {
    return this.once(async () => {
      const was = this.copyOf(id);
      if (!was) throw new InstallRefused('not-installed', { id });
      const next = { ...this.copies };
      delete next[id];
      await writeCopies(this.d.root, next);
      this.copies = next;
      await removeFolder(join(this.d.root, id));
      this.pending.add(id);
      return { id, ...(was.names ? { names: was.names } : {}) };
    });
  }

  /** Its copy by id, only an id of its own (an id from a route, like `__proto__`, finds nothing). */
  private copyOf(id: string): CopyEntry | undefined {
    return Object.hasOwn(this.copies, id) ? this.copies[id] : undefined;
  }

  private async once<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.d.allowed) throw new InstallRefused('extension');
    if (this.d.recordProblem) throw new InstallRefused('record', { detail: this.d.recordProblem });
    if (this.busy) throw new InstallRefused('busy');
    this.busy = true;
    try { return await fn(); } finally { this.busy = false; }
  }

  private async take(named: string, updating: string | null): Promise<{ id: string; names?: { es: string; en: string } }> {
    const { d } = this;
    const peek = await peekAppFolder(named, APP_MANIFEST);
    if (peek === 'not-there') throw new InstallRefused(updating ? 'source-gone' : 'not-there', { folder: named });
    if (peek === 'no-manifest') throw new InstallRefused('no-manifest', { folder: named, file: APP_MANIFEST });
    const { folder, raw } = peek;
    const m = (raw && typeof raw === 'object' ? raw : {}) as { id?: unknown; contract?: unknown };
    if (typeof m.contract === 'number' && m.contract > CONTRACT_VERSION) throw new InstallRefused('newer-contract', { contract: m.contract, core: CONTRACT_VERSION });
    // Never from Battuta's own folders, nor a folder that holds one of them or the projects folder.
    for (const place of [d.dataRoot, d.root]) if (await placeOf(folder, place)) throw new InstallRefused('inside-battuta', { folder });
    if ((await placeOf(folder, d.projectsFolder())) === 'holds') throw new InstallRefused('inside-battuta', { folder });
    const peeked = typeof m.id === 'string' ? m.id : '';
    const others = d.loaded().filter((a) => a.id !== peeked);
    let manifest: AppManifest;
    try { ({ manifest } = await d.read(folder, { outside: [d.dataRoot, d.root], others })); } catch (e) { throw new InstallRefused('invalid', { detail: said(e) }); }
    // From here on, only the id the reading checked; one that changed since the first look is refused.
    const id = manifest.id;
    if (id !== peeked) throw new InstallRefused('invalid', { detail: 'its battuta-app.json changed while it was read' });
    if (updating && id !== updating) throw new InstallRefused('other-app', { id, was: updating });
    if (!updating && this.copyOf(id)) throw new InstallRefused('already', { id, how: 'installed' });
    // Named by the installation (`BATTUTA_APP_PATHS` or the extension); a copy removed in this start does not count.
    const root = await realPlace(d.root);
    if (!updating && d.loaded().some((a) => a.id === id && !under(a.folder, root))) throw new InstallRefused('already', { id, how: 'named' });
    if ((manifest.page || manifest.templates) && !d.mayBuildPage) throw new InstallRefused('needs-page-build', { id });
    await makeCopiesRoot(d.root);
    await sweepPassing(d.root);
    const incoming = passingName(d.root, 'incoming', id);
    try { await copyAppFolder(folder, incoming); } catch (e) {
      if (e instanceof CopyRefused) throw new InstallRefused(e.code, { path: e.path });
      throw e;
    }
    // The copy, read again by the start's own rule (outside the data folder and the projects folder):
    // what goes in its place is what the next start takes, the same app.
    try {
      ({ manifest } = await d.read(incoming, { outside: [d.dataRoot, d.projectsFolder()], others }));
      if (manifest.id !== id) throw new Error(`its copy brings the app «${manifest.id}», not «${id}»`);
    } catch (e) {
      await removeFolder(incoming);
      throw new InstallRefused('invalid', { detail: said(e) });
    }
    await replaceFolder(d.root, incoming, id);
    const next = { ...this.copies, [id]: { source: folder, copiedAt: d.now().toISOString(), names: manifest.names } };
    await writeCopies(d.root, next);
    this.copies = next;
    this.pending.add(id);
    return { id, names: manifest.names };
  }
}

