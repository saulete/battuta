import { randomBytes, randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { readJson, writeJsonAtomic } from '../system/store.ts';
import { DEMO_FOLDER, findDemoTries, pathKind, readDemoMark, writeDemoContent } from '../system/demo-files.ts';
import { moveTo, removeForever } from '../system/trash.ts';
import { NewFolderError } from '../system/new-folder.ts';
import { projectId, type Projects } from './projects.ts';
import type { DemoProjectView, ProjectView } from '../shared/api.ts';

/**
 * The demo project of the Office kit: a made-up company's documents in a folder called
 * `demo-project`, next to Mi Espacio (or where Mi Espacio would go), starred and without git. Never
 * made without the person asking. «Dejar como nuevo», «Quitarlo» and «Deshacer» only ever touch the
 * folder with that exact name that is this person's demo: in their projects.json and with the mark
 * file inside it (the registry's mark alone only shows it on the card). They go through Battuta's
 * trash, from where «Deshacer» brings the folder back.
 * Each person has their own: the question's answer lives in their data folder, never in the
 * server's settings.
 */

/** The answer to the question, and this person's id, the same one their demo's mark file carries. */
/** `tries: 'closed'`: this person closed «Prueba esto»; «Dejar como nuevo» brings it back. */
const OfferSchema = z.object({ offer: z.enum(['ask', 'answered']), owner: z.string().max(100).optional(), tries: z.enum(['closed']).optional().catch(undefined) });
const WORKING = new Set(['running', 'requires_action', 'starting']);

export type DemoCode = 'exists' | 'foreign' | 'not-demo' | 'session-working' | 'needs-confirm' | 'trash-failed' | 'create-failed' | 'undo-failed' | 'changed' | 'forbidden' | 'bad-parent';
export class DemoError extends Error {
  readonly code: DemoCode;
  readonly status: number;
  /** After «Dejar como nuevo» failed to make the new one: the old one's trash entry, for «Deshacer». */
  readonly trashId: string | null;
  constructor(code: DemoCode, status: number, trashId: string | null = null) {
    super(code);
    this.code = code;
    this.status = status;
    this.trashId = trashId;
  }
}

export interface DemoDeps {
  /** `<battutaHome>/demo-project.json`: this person's answer to the question. */
  file: string;
  projects: Pick<Projects, 'scan' | 'create' | 'markDeleted' | 'update' | 'prefOf' | 'drop' | 'isDemoPlace' | 'demoCandidates' | 'setDemo'>;
  /** Where Mi Espacio is proposed (`<home>/Battuta` or `<home>/Battuta-workspace`): the demo goes there when there is no Mi Espacio. */
  defaultParent: string;
  lang: () => 'es' | 'en';
  /** Battuta's sessions: where each works and whether it is working now. */
  sessions: () => { projectPath: string; status: string; state: string }[];
  routines: () => { projectPath: string }[];
  /** Battuta's trash (Trash.keepFile with its root) and its «Restaurar» (null when it could not). */
  trash: {
    keep<T>(label: string, moved: { from: string; to: string }[], root: string, run: () => Promise<T>): Promise<{ id: string | null; result: T }>;
    restore(id: string): Promise<unknown>;
    /** Where an entry's first piece came from, or null when there is no such entry. */
    from(id: string): string | null;
  };
  /** Where Battuta's trash keeps files: `<battutaHome>/trash/files`. */
  trashFiles: string;
  /** Tests only: the files, and the move to the trash (another disk, a failure). */
  write?: (folder: string, lang: 'es' | 'en', now: number, owner: string) => Promise<void>;
  move?: (from: string, to: string) => Promise<boolean>;
  now?: () => number;
}

export class DemoProject {
  private readonly d: DemoDeps;
  private answer: 'ask' | 'answered' = 'answered';
  /**
   * This person's id, written in their demo's mark file; made with the demo or the answer, never at
   * start. Without one, no folder is theirs.
   */
  private owner: string | null = null;
  /** «Prueba esto» closed by this person. */
  private triesClosed = false;
  /** Their file could not be read: whose demo is which is not known, and nothing is touched or written. */
  private unknown = false;
  /** One change at a time: a double click never makes two, nor resets twice. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(d: DemoDeps) {
    this.d = d;
  }

  private now(): number { return (this.d.now ?? Date.now)(); }

  private one<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn);
    this.queue = next.then(() => {}, () => {});
    return next;
  }

  /**
   * Reads this person's answer and id. With none written yet: a data folder that already had
   * projects or routines from before this version is not asked (`answered`); a new one is (`ask`).
   * Never stops the start: a file that cannot be written is said in the log; a broken one is set
   * aside (`.broken-<time>`) and the demo stays «not known» until the next start.
   */
  async load(hadData: boolean): Promise<void> {
    let broken = false;
    let got: z.infer<typeof OfferSchema> | null;
    try {
      got = await readJson(this.d.file, OfferSchema.nullable(), () => null, { onBroken: (copy) => { broken = true; console.error(`demo-project.json could not be read, kept as ${copy}: the demo project is not recognised until the next start`); } });
    } catch (e) {
      console.error('demo-project.json could not be read: the demo project is not recognised:', e);
      got = null;
      broken = true;
    }
    if (broken) { this.unknown = true; this.answer = 'answered'; return; }
    this.answer = got ? got.offer : hadData ? 'answered' : 'ask';
    this.owner = got?.owner ?? null;
    this.triesClosed = got?.tries === 'closed';
    if (!got) await this.save().catch((e: unknown) => console.error('demo-project.json:', e));
    await this.settleRegistry().catch((e: unknown) => console.error('demo project:', e));
  }

  private save(): Promise<void> {
    if (this.unknown) return Promise.resolve();
    return writeJsonAtomic(this.d.file, { offer: this.answer, ...(this.owner ? { owner: this.owner } : {}), ...(this.triesClosed ? { tries: 'closed' } : {}) });
  }

  /** This person's id, made and saved the first time it is needed. */
  private async ensureOwner(): Promise<string> {
    if (this.owner) return this.owner;
    this.owner = randomUUID();
    await this.save();
    return this.owner;
  }

  /** The folder's mark file is this person's: their id in it. One without an id, or with another, is not. */
  private async ownMark(path: string): Promise<boolean> {
    if (!this.owner) return false;
    return (await readDemoMark(path))?.owner === this.owner;
  }

  /**
   * The registry's mark as the folders say on each start: back where a previous Battuta dropped it
   * (this person's mark file, at the demo's place), and gone where the folder is there without it
   * (deleted by hand and another made in its place, or someone else's).
   */
  private async settleRegistry(): Promise<void> {
    for (const p of this.d.projects.demoCandidates()) {
      if (p.deleted || (await pathKind(p.path)) !== 'folder') continue;
      const mine = await this.ownMark(p.path);
      if (!p.demo && mine && (await this.d.projects.isDemoPlace(p.path))) await this.d.projects.setDemo(p.path, true);
      else if (p.demo && !mine) await this.d.projects.setDemo(p.path, false);
    }
  }

  /** Whether the first-start question still waits for this person. */
  asks(): boolean { return this.answer === 'ask'; }

  /** «Crear» or «Ahora no»: either one answers it for good, for this person only (and gives them their id). */
  async answered(): Promise<void> {
    if (this.answer === 'answered' && this.owner) return;
    this.answer = 'answered';
    if (this.unknown) return;
    if (!this.owner) await this.ensureOwner();
    else await this.save();
  }

  /** «Cerrar» on «Prueba esto»: for this person, until «Dejar como nuevo». */
  closeTries(): Promise<void> {
    return this.one(async () => {
      if (this.unknown || this.triesClosed) return;
      this.triesClosed = true;
      await this.save();
    });
  }

  /** Its folder: the registered demo's, else next to Mi Espacio, else where Mi Espacio would go. */
  private async place(list?: ProjectView[]): Promise<string> {
    const all = list ?? await this.d.projects.scan();
    const mine = all.find((p) => p.demo && !p.deleted && basename(p.path) === DEMO_FOLDER);
    if (mine) return mine.path;
    const space = all.find((p) => p.space && p.exists && !p.deleted);
    return join(space ? dirname(space.path) : this.d.defaultParent, DEMO_FOLDER);
  }

  /**
   * This person's demo: that exact name, in their projects.json, marked there or at the demo's own
   * place, and with their mark file inside it. The registry's mark alone may outlive the folder
   * (deleted by hand, and a folder of the person's own made there since); and with several people
   * on one home, the folder may be someone else's demo.
   */
  private async ours(path: string): Promise<boolean> {
    const pref = this.d.projects.prefOf(path);
    if (basename(path) !== DEMO_FOLDER || !pref) return false;
    if (!pref.demo && !(await this.d.projects.isDemoPlace(path))) return false;
    return this.ownMark(path);
  }

  /** What may go to the trash: only this person's demo, as `ours` says. */
  private trashable(path: string): Promise<boolean> {
    return this.ours(path);
  }

  /** A session working in that folder now. */
  private working(path: string): boolean {
    return this.d.sessions().some((s) => s.projectPath === path && s.status === 'open' && WORKING.has(s.state));
  }

  async view(): Promise<DemoProjectView> {
    const path = await this.place();
    if (this.unknown) return { offer: this.answer, state: 'unknown', path, projectId: null, sessions: 0, working: 0, routines: 0 };
    const kind = await pathKind(path);
    const removed = !!this.d.projects.prefOf(path)?.deleted;
    const state = kind === 'none' ? 'none' : kind === 'folder' && (await this.ours(path)) ? (removed ? 'none' : 'there') : 'foreign';
    const open = this.d.sessions().filter((s) => s.projectPath === path && s.status === 'open');
    // «Prueba esto», in the demo's own language (its file names are that language's).
    const mark = state === 'there' ? await readDemoMark(path) : null;
    const lang = mark?.lang === 'en' || mark?.lang === 'es' ? mark.lang : undefined;
    const tries = state === 'there' && !this.triesClosed ? await findDemoTries(path) : [];
    return {
      offer: this.answer, state, path, projectId: state === 'there' ? projectId(path) : null,
      sessions: open.length, working: open.filter((s) => WORKING.has(s.state)).length,
      routines: this.d.routines().filter((r) => r.projectPath === path).length,
      ...(lang ? { lang } : {}), ...(tries.length ? { tries } : {}),
    };
  }

  /** «Crear»: never over a folder that is there, also an empty one; a demo taken out whose folder came back is shown again. */
  create(): Promise<ProjectView> {
    return this.one(async () => {
      if (this.unknown) throw new DemoError('not-demo', 409);
      const path = await this.place();
      const kind = await pathKind(path);
      if (kind !== 'none') {
        if (kind === 'folder' && (await this.ours(path))) {
          if (!this.d.projects.prefOf(path)?.deleted) throw new DemoError('exists', 409);
          const back = (await this.d.projects.update(projectId(path), { hidden: false })).project;
          await this.answered();
          if (back) return back;
        }
        throw new DemoError('foreign', 409);
      }
      await this.ensureOwner().catch(() => { throw new DemoError('create-failed', 500); });
      const project = await this.make(path, true);
      await this.answered();
      return project;
    });
  }

  /** The folder made and filled; what was made is taken back if filling it fails. */
  private async make(path: string, fresh: boolean, trashId: string | null = null): Promise<ProjectView> {
    let made: ProjectView;
    try {
      made = (await this.d.projects.create(DEMO_FOLDER, { parent: dirname(path), ensureParent: true, folder: DEMO_FOLDER, demo: true })).project;
    } catch (e) {
      if (e instanceof NewFolderError) throw new DemoError(e.code === 'exists' ? 'foreign' : e.code === 'forbidden' ? 'forbidden' : 'bad-parent', e.code === 'exists' ? 409 : 400, trashId);
      throw new DemoError('create-failed', 500, trashId);
    }
    try {
      await (this.d.write ?? writeDemoContent)(made.path, this.d.lang(), this.now(), await this.ensureOwner());
    } catch (e) {
      console.error('demo project:', e);
      // Only what this call made, which is that folder: a first one leaves no trace in projects.json.
      await removeForever(made.path).catch(() => {});
      if (fresh) await this.d.projects.drop(made.path).catch(() => {});
      throw new DemoError('create-failed', 500, trashId);
    }
    // A new demo, made or made again, brings «Prueba esto» back.
    if (this.triesClosed) { this.triesClosed = false; await this.save().catch((e: unknown) => console.error('demo-project.json:', e)); }
    return made;
  }

  /** The demo as it is now, refused when it is not this person's demo or a session works in it. */
  private async guard(): Promise<string> {
    const v = await this.view();
    if (v.state !== 'there' || !(await this.trashable(v.path))) throw new DemoError('not-demo', 409);
    if (v.working > 0) throw new DemoError('session-working', 409);
    return v.path;
  }

  /** The folder to Battuta's trash, its entry written first; nothing else is touched if it fails. */
  private async toTrash(path: string): Promise<string> {
    const dest = join(this.d.trashFiles, `${this.now()}-${randomBytes(6).toString('hex')}`, DEMO_FOLDER);
    let id: string | null;
    try {
      ({ id } = await this.d.trash.keep(path, [{ from: path, to: dest }], dirname(path), async () => {
        // Looked at again right before it moves.
        if (!(await this.trashable(path))) throw new DemoError('not-demo', 409);
        if (!(await (this.d.move ?? moveTo)(path, dest))) throw new DemoError('changed', 409);
      }));
    } catch (e) {
      if (e instanceof DemoError) throw e;
      console.error('demo project to the trash:', e);
      throw new DemoError('trash-failed', 500);
    }
    if (!id) throw new DemoError('trash-failed', 500);
    return id;
  }

  /** «Dejar como nuevo»: the folder to the trash, then a new one; if the new one fails, «Deshacer» still has the old. */
  reset(): Promise<{ trashId: string; project: ProjectView }> {
    return this.one(async () => {
      const path = await this.guard();
      const trashId = await this.toTrash(path);
      return { trashId, project: await this.make(path, false, trashId) };
    });
  }

  /** «Quitarlo»: the folder to the trash, and only then out of the project list. */
  remove(): Promise<{ trashId: string }> {
    return this.one(async () => {
      const path = await this.guard();
      const trashId = await this.toTrash(path);
      await this.d.projects.markDeleted(path, { to: 'battuta-trash', trashId });
      return { trashId };
    });
  }

  /**
   * «Deshacer»: after «Quitarlo», the folder back and in the list again; after «Dejar como nuevo»,
   * the new one to the trash and the old one back (the new one comes back if the old cannot).
   */
  undo(of: 'reset' | 'remove', trashId: string): Promise<ProjectView | null> {
    return this.one(async () => {
      if (this.unknown) throw new DemoError('not-demo', 409);
      const list = await this.d.projects.scan();
      // Only the demo's own entry: one that came from exactly that folder.
      const own = (path: string) => this.d.trash.from(trashId) === path;
      if (of === 'remove') {
        const gone = list.find((p) => p.demo && p.deleted?.trashId === trashId);
        if (!gone || !own(gone.path)) throw new DemoError('undo-failed', 409);
        if (this.working(gone.path)) throw new DemoError('session-working', 409);
        if (!(await this.d.trash.restore(trashId).catch(() => null))) throw new DemoError('undo-failed', 409);
        return (await this.d.projects.update(gone.id, { hidden: false })).project;
      }
      const path = await this.place(list);
      if (!own(path)) throw new DemoError('undo-failed', 409);
      if (this.working(path)) throw new DemoError('session-working', 409);
      let fresh: string | null = null;
      if ((await pathKind(path)) !== 'none') {
        if (!(await this.trashable(path))) throw new DemoError('not-demo', 409);
        fresh = await this.toTrash(path);
      }
      if (!(await this.d.trash.restore(trashId).catch(() => null))) {
        if (fresh) await this.d.trash.restore(fresh).catch(() => null);
        throw new DemoError('undo-failed', 409);
      }
      return (await this.d.projects.scan()).find((p) => p.path === path) ?? null;
    });
  }
}
