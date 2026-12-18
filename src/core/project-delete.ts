import { createHash, randomBytes } from 'node:crypto';
import { basename, dirname, isAbsolute, join, parse, resolve } from 'node:path';
import { anyForbiddenPlace, firmlinked, forbiddenRoots, inside, type ForbiddenRoots } from '../system/changed-files.ts';
import { foldCase, realSpelling } from '../system/fsinfo.ts';
import { folderNow, gitLosses, gone, idOf, ownIdOf, realOf } from '../system/project-folder.ts';
import { moveTo } from '../system/trash.ts';
import type { OsTrash } from '../system/os-trash.ts';
import { TrashUnsaved } from './trash.ts';
import { sameName } from '../shared/confirm-name.ts';
import type { DeleteDoneView, DeletePlanView, DeleteRefusal, ProjectView, SessionSummary } from '../shared/api.ts';

/** Why a delete stopped: a refusal (spec 6), or what happened on the way. Nothing was deleted. */
export type DeleteFailure = DeleteRefusal | 'not-found' | 'bad-confirm' | 'busy' | 'changed' | 'plan-changed' | 'sessions-open' | 'close-failed' | 'trash-failed' | 'trash-unsaved';
export class DeleteError extends Error {
  readonly code: DeleteFailure;
  readonly detail: string | undefined;
  /** How many open sessions were closed before it stopped (they can be resumed). */
  closed = 0;
  constructor(code: DeleteFailure, detail?: string) {
    super(code);
    this.code = code;
    this.detail = detail;
  }
}

type Session = Pick<SessionSummary, 'id' | 'name' | 'projectPath' | 'cwd' | 'status' | 'state' | 'alsoOutside'>;
interface RoutineRef { id: string; name: string; projectPath: string; paused: boolean }

export interface ProjectDeleteDeps {
  projects: {
    find(id: string): Promise<ProjectView | null>;
    scan(): Promise<ProjectView[]>;
    forbiddenOnes(): Promise<{ projects: { path: string }[] }>;
    markDeleted(path: string, deleted: NonNullable<ProjectView['deleted']>): Promise<void>;
  };
  /** The forbidden places (spec 6). */
  forbidden: string[];
  /** The user's home folder. */
  home: string;
  /** The projects folder now (Ajustes) and the default one: never deleted, nor a folder holding them. */
  projectsFolders: () => string[];
  sessions: { list(): Session[]; close(id: string): Promise<void>; remove(id: string): Promise<void> };
  /** Sessions from outside Battuta alive now (the registry). */
  outsideLive: () => Promise<{ id: string; name: string; cwd: string }[]>;
  /** The local routines, and how one is paused. */
  routines: { list(): RoutineRef[]; pause(id: string): Promise<void> };
  /** The Mac's Trash; null on a server, where Battuta's own is used. */
  osTrash: OsTrash | null;
  /** Battuta's trash (Trash.keepFile): the entry is on disk before `run` moves anything. */
  battutaTrash: { keep<T>(label: string, moved: { from: string; to: string }[], root: string, run: () => Promise<T>): Promise<{ id: string | null; result: T }> };
  /** Where Battuta's trash keeps files: `<battutaHome>/trash/files`. */
  trashFiles: string;
  /** Tests only: runs right before the last look and the move, to swap something in between. */
  beforeMove?: (real: string) => Promise<void>;
}

/** The folder as looked at: how it is spelt, its real path and its identity (never through a link). */
interface Looked { given: string; real: string; id: string }

/** Each spelling a folder may have: as given and as it really is, on macOS also through the data volume. */
const spellings = (p: string) => [...new Set([resolve(p), realSpelling(p)].flatMap((x) => firmlinked(x)).map(foldCase))];
const isOpen = (s: Session) => s.status === 'open';
const working = (s: Session) => s.state === 'running' || s.state === 'requires_action' || s.state === 'starting';
/** What went wrong, short: an error's code (EACCES, ENOSPC…) and its message. */
const message = (e: unknown): string => {
  if (!(e instanceof Error)) return String(e).slice(0, 500);
  const code = (e as NodeJS.ErrnoException).code;
  return (code && !e.message.startsWith(code) ? `${code}: ${e.message}` : e.message).slice(0, 500);
};

/**
 * «Borrar el proyecto…» (spec 6): what it would lose, and the delete itself. The folder
 * goes to the Mac's Trash or, on a server, to Battuta's for 7 days; never removed for good here. Every
 * refusal is checked by the server, and the folder is looked at again right before it moves.
 */
export class ProjectDelete {
  private readonly d: ProjectDeleteDeps;
  /** Projects being deleted now: one at a time each. */
  private readonly busy = new Set<string>();

  constructor(deps: ProjectDeleteDeps) {
    this.d = deps;
  }

  private mine(p: ProjectView): Session[] {
    return this.d.sessions.list().filter((s) => s.projectPath === p.path);
  }

  /** The routines' folders, full paths only (a cloud routine may have none). */
  private routineFolders(): string[] {
    return this.d.routines.list().map((r) => r.projectPath).filter((f) => !!f && isAbsolute(f));
  }

  /** The routines of the project's folder still scheduled: paused by the delete. */
  private routinesOf(p: ProjectView): { id: string; name: string }[] {
    return this.d.routines.list().filter((r) => !r.paused && !!r.projectPath && resolve(r.projectPath) === resolve(p.path)).map((r) => ({ id: r.id, name: r.name }));
  }

  /** The refusal for this folder, or how it was looked at. */
  private async look(p: ProjectView): Promise<{ refused: DeleteRefusal; inside?: string[]; outside?: { id: string; name: string }[] } | { looked: Looked }> {
    const given = resolve(p.path);
    const now = await folderNow(given);
    // A link as the project: what it points at is not deleted from here (by hand).
    if (now.kind !== 'folder') return { refused: now.kind };
    const { real, id } = now;
    const roots = await forbiddenRoots(this.d.forbidden);
    // In or under a forbidden place, as spelt, through its links or by identity.
    if (await anyForbiddenPlace([given, real], roots)) return { refused: 'forbidden' };
    const mine = new Set(spellings(real).concat(spellings(given)));
    const same = async (other: string) => spellings(other).some((s) => mine.has(s)) || (await idOf(other)) === id;
    if (await same(this.d.home)) return { refused: 'home' };
    if (await this.above(real, given, id, [this.d.home, ...this.d.forbidden], roots.roots)) return { refused: 'ancestor' };
    const { root } = parse(real);
    if (real === root || dirname(real) === root) return { refused: 'top-level' };
    // The projects folder itself, or one holding it (~/Dev with ~/Dev/Projects).
    const folders = this.d.projectsFolders().filter((f) => !!f && isAbsolute(f));
    if (await this.above(real, given, id, folders, [])) return { refused: 'projects-folder' };
    const within = await this.otherProjectsIn(p, given, real);
    if (within.length) return { refused: 'contains-projects', inside: within.slice(0, 5) };
    const outside = await this.aliveIn(p, given, real);
    if (outside.length) return { refused: 'outside-running', outside };
    return { looked: { given, real, id } };
  }

  /**
   * The folder is one of `guarded` or holds one: by how each is spelt (as given, through its links,
   * through the firmlink) or by identity, each of its parents.
   */
  private async above(real: string, given: string, id: string, guarded: string[], extra: readonly string[]): Promise<boolean> {
    const top = [...new Set([...spellings(real), ...spellings(given)])];
    const spelt = [...extra, ...guarded.flatMap(spellings)];
    if (spelt.some((g) => top.some((t) => inside(g, t)))) return true;
    const seen = new Set<string>();
    for (const g of guarded) {
      for (let q = realSpelling(g); !seen.has(q); q = dirname(q)) {
        seen.add(q);
        if ((await idOf(q)) === id) return true;
        if (dirname(q) === q) break;
      }
    }
    return false;
  }

  /** Other projects inside the folder: Battuta's list, removed and forbidden ones too, and the routines' folders. */
  private async otherProjectsIn(p: ProjectView, given: string, real: string): Promise<string[]> {
    const [list, banned] = await Promise.all([this.d.projects.scan(), this.d.projects.forbiddenOnes()]);
    const others = [...list.filter((x) => x.id !== p.id).map((x) => x.path), ...banned.projects.map((x) => x.path), ...this.routineFolders()]
      .filter((x) => resolve(x) !== given);
    const tops = [foldCase(given), foldCase(real)];
    const out: string[] = [];
    for (const o of new Set(others)) if (spellings(o).some((s) => tops.some((t) => inside(s, t)))) out.push(o);
    return out.sort();
  }

  /** Sessions alive in the folder that Battuta cannot close: from outside, and its own still running outside. */
  private async aliveIn(p: ProjectView, given: string, real: string): Promise<{ id: string; name: string }[]> {
    const tops = [foldCase(given), foldCase(real)];
    const under = (cwd: string) => spellings(cwd).some((s) => tops.some((t) => inside(s, t)));
    const live = (await this.d.outsideLive().catch(() => [])).filter((x) => under(x.cwd)).map((x) => ({ id: x.id, name: x.name }));
    const ours = this.mine(p).filter((s) => s.state === 'orphan' || s.alsoOutside).map((s) => ({ id: s.id, name: s.name }));
    return [...live, ...ours];
  }

  /** The plan without its fingerprint: what is asked of git and of the sessions now. */
  private async losses(p: ProjectView, real: string | null): Promise<Omit<DeletePlanView, 'id' | 'name' | 'path' | 'refused' | 'inside' | 'outside' | 'fingerprint'>> {
    const sessions = this.mine(p);
    const git = real ? await gitLosses(real) : { git: false, dirty: [], unpushed: [], detached: [], worktrees: [], stashes: 0, branchesCut: false, unchecked: [] };
    return {
      to: this.d.osTrash ? 'system-trash' : 'battuta-trash', ...git,
      sessions: sessions.filter(isOpen).map((s) => ({ id: s.id, name: s.name, working: working(s) })),
      total: sessions.length,
      routines: this.routinesOf(p),
    };
  }

  /**
   * What the person saw, as one value: what git would lose, the open sessions (not whether each is
   * working now, which changes by the second), all the sessions and the routines to pause.
   */
  private fingerprint(l: Awaited<ReturnType<ProjectDelete['losses']>>): string {
    const seen = { ...l, sessions: l.sessions.map((s) => s.id).sort(), all: l.total, routines: l.routines.map((r) => r.id).sort() };
    return createHash('sha256').update(JSON.stringify(seen)).digest('hex').slice(0, 32);
  }

  /** What deleting would lose, for the dialog (GET …/delete-plan). Changes nothing. */
  async plan(id: string): Promise<DeletePlanView> {
    const p = await this.d.projects.find(id);
    if (!p) throw new DeleteError('not-found');
    const l = await this.look(p);
    const losses = await this.losses(p, 'refused' in l ? null : l.looked.real);
    const base = { id: p.id, name: p.name, path: p.path, ...losses, fingerprint: this.fingerprint(losses) };
    if ('refused' in l) return { ...base, refused: l.refused, inside: l.inside ?? [], outside: l.outside ?? [] };
    return { ...base, refused: null, inside: [], outside: [] };
  }

  /**
   * Deletes the project (POST …/delete): the name as shown, typed; every refusal again; the list the
   * person saw still the same (`fingerprint`); its open sessions closed; the folder looked at again
   * and moved; then its sessions to Battuta's trash, its routines paused, and the project marked
   * deleted. If the folder cannot move, nothing is deleted (the sessions closed can be resumed).
   */
  async delete(id: string, confirm: string, fingerprint: string): Promise<DeleteDoneView> {
    const p = await this.d.projects.find(id);
    if (!p) throw new DeleteError('not-found');
    if (!sameName(confirm, p.name)) throw new DeleteError('bad-confirm');
    if (this.busy.has(p.path)) throw new DeleteError('busy');
    this.busy.add(p.path);
    let closed = 0;
    try {
      const l = await this.look(p);
      if ('refused' in l) throw new DeleteError(l.refused);
      // The list on screen may be old: something to lose that the person did not see stops it.
      if (this.fingerprint(await this.losses(p, l.looked.real)) !== fingerprint) throw new DeleteError('plan-changed');
      // Closed first: no process writes in a folder on its way out (a working one is cut).
      for (const s of this.mine(p).filter(isOpen)) {
        try { await this.d.sessions.close(s.id); } catch (e) { throw new DeleteError('close-failed', `${s.name}: ${message(e)}`); }
        closed++;
      }
      await this.d.beforeMove?.(l.looked.real);
      const { to, trashId } = await this.move(p, l.looked);
      let moved = 0;
      let left = 0;
      for (const s of this.mine(p)) {
        try {
          if (isOpen(s)) await this.d.sessions.close(s.id);
          await this.d.sessions.remove(s.id);
          moved++;
        } catch (e) {
          console.error(`delete project: session ${s.id} stays:`, e);
          left++;
        }
      }
      // Paused, not removed: restoring the folder does not resume them (spec 6).
      let paused = 0;
      for (const r of this.routinesOf(p)) {
        try { await this.d.routines.pause(r.id); paused++; } catch (e) { console.error(`delete project: routine ${r.id} not paused:`, e); }
      }
      await this.d.projects.markDeleted(p.path, { to, trashId });
      return { to, trashId, sessions: moved, sessionsLeft: left, paused };
    } catch (e) {
      if (e instanceof DeleteError) { e.closed = closed; throw e; }
      throw e;
    } finally {
      this.busy.delete(p.path);
    }
  }

  /**
   * Right before moving: still the same folder (not a link, the same real path and identity),
   * not in a forbidden place, no other project inside it now, and no session opened in it meanwhile.
   * Throws, and nothing moves.
   */
  private async stillSame(p: ProjectView, l: Looked): Promise<void> {
    const now = await folderNow(l.given);
    if (now.kind !== 'folder' || now.real !== l.real || now.id !== l.id) throw new DeleteError('changed');
    if ((await realOf(l.real)) !== l.real || (await ownIdOf(l.real)) !== l.id) throw new DeleteError('changed');
    if (await anyForbiddenPlace([l.given, l.real], this.d.forbidden)) throw new DeleteError('forbidden');
    if ((await this.otherProjectsIn(p, l.given, l.real)).length) throw new DeleteError('contains-projects');
    if (this.mine(p).some(isOpen)) throw new DeleteError('sessions-open');
    if ((await this.aliveIn(p, l.given, l.real)).length) throw new DeleteError('outside-running');
  }

  /** The folder (its real path) to the Mac's Trash, or to Battuta's with its entry written first. */
  private async move(p: ProjectView, l: Looked): Promise<{ to: DeleteDoneView['to']; trashId: string | null }> {
    const osTrash = this.d.osTrash;
    if (osTrash) {
      await this.stillSame(p, l);
      const r = await osTrash(l.real).catch((e: unknown) => ({ ok: false as const, reason: message(e) }));
      // Never a fallback to removing it: it stays, and the dialog says why.
      if (!r.ok) throw new DeleteError('trash-failed', r.reason.slice(0, 500));
      if (!(await gone(l.real))) throw new DeleteError('trash-failed', 'the folder is still in its place');
      return { to: 'system-trash', trashId: null };
    }
    const dest = join(this.d.trashFiles, `${Date.now()}-${randomBytes(6).toString('hex')}`, basename(l.real));
    try {
      const { id } = await this.d.battutaTrash.keep(l.real, [{ from: l.real, to: dest }], dirname(l.real), async () => {
        await this.stillSame(p, l);
        if (!(await moveTo(l.real, dest))) throw new DeleteError('changed');
      });
      return { to: 'battuta-trash', trashId: id };
    } catch (e) {
      if (e instanceof DeleteError) throw e;
      if (e instanceof TrashUnsaved) throw new DeleteError('trash-unsaved');
      // A move the system refused (EACCES, EBUSY, ENOSPC…): nothing moved (moveTo undoes a copy cut short).
      throw new DeleteError('trash-failed', message(e));
    }
  }
}
