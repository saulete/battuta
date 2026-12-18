import { join, resolve, sep } from 'node:path';
import { z } from 'zod';
import { readTextFile, writeJsonAtomic } from '../../system/store.ts';
import { APP_ID, PROJECTS_FOLDER } from './manifest.ts';

/**
 * What this data folder remembers of its apps (`<data>/apps.json`), written by the core: each app it
 * ever had, with the folder of its projects and whether it holds them to limits, and each project an
 * app made. It outlives the app: with the app gone, failed or not ready, its projects stay its own and
 * fail closed, and its folder still goes in the backups. Written whole and renamed; one that cannot be
 * read is never replaced: until someone repairs it, every project inside a subfolder of the projects
 * folder (where apps keep theirs), and each project an app that came with Battuta names in its data,
 * fails closed, and Estado says so.
 */

export const APPS_FILE = 'apps.json';

const Entry = z.object({ projectsFolder: z.string().regex(PROJECTS_FOLDER).nullable(), limits: z.boolean() }).strict();
const File = z.object({
  version: z.literal(1),
  apps: z.record(z.string().regex(APP_ID), Entry),
  projects: z.record(z.string().min(1).max(4096), z.string().regex(APP_ID)),
}).strict();
type FileShape = z.infer<typeof File>;

export type AppEntry = z.infer<typeof Entry>;

const inside = (p: string, folder: string) => { const a = resolve(p); const b = resolve(folder); return a.startsWith(b + sep); };

export class AppRecord {
  private data: FileShape = { version: 1, apps: {}, projects: {} };
  private broken: string | null = null;
  /** While it cannot be read: projects known to be an app's elsewhere (seed.ts), closed too. */
  private closed = new Set<string>();
  private writing: Promise<void> = Promise.resolve();
  private readonly file: string;
  private readonly projectsFolder: () => string;
  constructor(dataRoot: string, projectsFolder: () => string) {
    this.file = join(dataRoot, APPS_FILE);
    this.projectsFolder = projectsFolder;
  }

  /** Reads it again (at start, after a restore). Missing: empty. Unreadable: kept as it is, and said. */
  async load(): Promise<void> {
    this.closed = new Set();
    let text: string | null;
    try { text = await readTextFile(this.file); } catch (e) { this.broken = (e as Error).message; return; }
    if (text === null) { this.data = { version: 1, apps: {}, projects: {} }; this.broken = null; return; }
    try { this.data = File.parse(JSON.parse(text)); this.broken = null; } catch (e) {
      this.broken = e instanceof Error ? e.message.slice(0, 300) : 'unreadable';
    }
  }

  /** Why it cannot be read, or null. */
  problem(): string | null { return this.broken; }

  /**
   * While it cannot be read, these projects fail closed as well, wherever they are (an app's data
   * names them: seed.ts). Held in memory only; nothing is written.
   */
  closeWhileUnreadable(projects: readonly string[]): void {
    if (this.broken) for (const p of projects) this.closed.add(resolve(p));
  }

  /** The apps this data folder has had. */
  ids(): string[] { return Object.keys(this.data.apps); }
  entry(id: string): AppEntry | undefined { return this.data.apps[id]; }

  /**
   * The app that owns a project: one it made, or one inside its projects folder. Undefined: none.
   * Throws while the file cannot be read and the project is inside a subfolder of the projects folder,
   * or is one an app's data names (closeWhileUnreadable).
   */
  ownerOf(projectPath: string): string | undefined {
    const at = resolve(projectPath);
    if (this.broken) {
      if (this.closed.has(at)) throw new Error('apps-record');
      const root = resolve(this.projectsFolder());
      if (inside(at, root) && at.slice(root.length + 1).split(sep).length > 1) throw new Error('apps-record');
      return undefined;
    }
    const made = this.data.projects[at];
    if (made) return made;
    for (const [id, e] of Object.entries(this.data.apps)) if (e.projectsFolder && inside(at, join(this.projectsFolder(), e.projectsFolder))) return id;
    return undefined;
  }

  /** The projects an app made. */
  projectsOf(id: string): string[] { return Object.entries(this.data.projects).filter(([, a]) => a === id).map(([p]) => p); }

  /** An app is installed here: remembered, with its folder and whether it holds its projects to limits. */
  async remember(id: string, entry: AppEntry): Promise<void> {
    const now = this.data.apps[id];
    if (now && now.projectsFolder === entry.projectsFolder && now.limits === entry.limits) return;
    // Once an app has held its projects to limits, they stay held even if a later version says not.
    await this.change((d) => { d.apps[id] = { projectsFolder: entry.projectsFolder ?? now?.projectsFolder ?? null, limits: entry.limits || !!now?.limits }; });
  }

  /** A project an app made, before its folder is. */
  async claim(id: string, projectPath: string): Promise<void> {
    await this.change((d) => { d.projects[resolve(projectPath)] = id; });
  }

  /**
   * An app that came with Battuta before the contract (seed.ts): its entry when it has none, and each
   * project its data names that nobody claimed, in one write, and none when nothing is missing; never
   * taking a project another app claimed, never changing an entry there. A write that fails still
   * holds for this start (its projects are its own, and closed with it), and the next start tries
   * again; so does one not to be written (`write` false: its data could not be read whole).
   */
  async seed(id: string, entry: AppEntry, projects: readonly string[], write = true): Promise<void> {
    if (this.broken) return;
    if (this.data.apps[id] && projects.every((p) => Object.hasOwn(this.data.projects, resolve(p)))) return;
    const apply = (d: FileShape) => {
      d.apps[id] ??= entry;
      for (const p of projects) d.projects[resolve(p)] ??= id;
    };
    const hold = () => {
      const d: FileShape = { version: 1, apps: { ...this.data.apps }, projects: { ...this.data.projects } };
      apply(d);
      this.data = d;
    };
    if (!write) { hold(); return; }
    try { await this.change(apply); } catch (e) {
      hold();
      console.error(`apps: ${id} could not be written in apps.json (it holds for this start):`, e instanceof Error ? e.message : e);
    }
  }

  private async change(apply: (d: FileShape) => void): Promise<void> {
    const next = this.writing.then(async () => {
      if (this.broken) throw new Error(`apps.json cannot be read (${this.broken}): it is not written until it is repaired`);
      const d: FileShape = { version: 1, apps: { ...this.data.apps }, projects: { ...this.data.projects } };
      apply(d);
      await writeJsonAtomic(this.file, d);
      this.data = d;
    });
    this.writing = next.catch(() => {});
    return next;
  }
}
