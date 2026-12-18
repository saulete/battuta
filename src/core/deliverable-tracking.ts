import { join, relative, resolve } from 'node:path';
import type { DeliverableRow } from '../shared/api.ts';
import { DiskProbe, fileInfo, INFO_TIMEOUT_MS, maybeCloudOnly, ProbeHung, type FileInfo, type ProbeFs } from '../system/deliverable-files.ts';
import { insideOf, OUTSIDE, type DeliverableRecord, type Deliverables } from './deliverables.ts';

/**
 * Following what was delivered. A deliverable follows its file: when it changes,
 * the change is kept as an automatic version, without any live watching (hundreds of watches, Linux's
 * limits, redone at each restart). Two moments look:
 * - **B, at the end of a session's turn:** the followed documents of that session's project.
 * - **C, when Entregables, one deliverable or Paneles is opened:** the rows listed that changed, a few each time.
 * Only metadata is looked at first (`lstat`, with a time limit); a file is read only when it changed,
 * is not in the cloud only, and passes show_file's checks again (in the queue, right before the copy).
 */

/** Looks at the disk at once in one pass. */
const AT_ONCE = 4;
/** Captures for one opening of Entregables (moment C): the rest wait for the next opening. */
export const PER_OPEN = 20;
/** Two clocks may differ a little, and some disks round times to 2 s. */
const SLACK_MS = 2000;
/**
 * After an opening's pass, the next one waits this long: the page reloads when the pass says it kept
 * something, and that reload is not another opening.
 */
export const OPEN_COOLDOWN_MS = 60_000;
/** A look at a file's metadata that took this long: a disk that does not answer, so the pass stops. */
const SLOW_LOOK_MS = INFO_TIMEOUT_MS - 100;

export interface TrackerDeps {
  deliverables: Deliverables;
  /** Entregables is on: off, nothing is copied, so nothing is followed. */
  on: () => boolean;
  /** Historial's days (`historyDays`): a document is followed while its newest version is younger. */
  days: () => number;
  /** The folders synced with a cloud or connected through Battuta: nothing under them is read. */
  cloudRoots: () => readonly string[];
  /**
   * More than one person on this Battuta (a tenancy extension): a change counts as a session's only
   * when its turn surely made it, never by its time.
   */
  multiUser: boolean;
  /**
   * show_file's checks again, right before the copy, and the project still one of the person's in
   * Battuta: throws to refuse.
   */
  check: (row: DeliverableRecord) => Promise<void>;
  /** Whether a folder a document was shown from was a git worktree (`wt`, Battuta's list, its path). */
  isWorktree: (cwd: string, row: DeliverableRecord) => boolean;
  /** The look at a file's metadata (`fileInfo`) and the system (tests). */
  info?: (abs: string) => Promise<FileInfo | null>;
  /** A path with its links resolved (`realPathNow`): a project linked into a cloud folder is in the cloud too. */
  realPath?: (abs: string) => Promise<string | null>;
  platform?: NodeJS.Platform;
  probe?: ProbeFs;
  now?: () => number;
  perOpen?: number;
}

export interface TurnEnded {
  sessionId: string;
  projectPath: string;
  /** What the turn changed for sure: its own edits and what the look at its folder found (absolute). */
  changed: readonly string[];
  /** When the turn ran. */
  span: readonly [number, number];
  /** No other session of the person was working in that project meanwhile. */
  alone: boolean;
}

export class DeliverableTracker {
  private readonly d: TrackerDeps;
  /** Paths being looked at or copied now: a second look waits for nothing and does nothing. */
  private readonly busy = new Set<string>();
  /**
   * What needs nothing as the file is now (path → size and time): refused, discarded, or the same
   * content after all. Not read again until it changes.
   */
  private readonly settled = new Map<string, string>();
  /** An opening's pass going on, and when the last one ended (OPEN_COOLDOWN_MS). */
  private opening = false;
  private openedAt = -Infinity;

  constructor(d: TrackerDeps) { this.d = d; }

  private now(): number { return (this.d.now ?? Date.now)(); }

  /** A file's metadata, and whether the look took so long that the disk is not answering. */
  private async info(abs: string): Promise<{ info: FileInfo | null; slow: boolean }> {
    const start = Date.now();
    const info = await (this.d.info ?? fileInfo)(abs);
    return { info, slow: info === null && Date.now() - start >= SLOW_LOOK_MS };
  }

  /** Moment B. How many versions were kept. */
  async afterTurn(t: TurnEnded): Promise<number> {
    if (!this.d.on()) return 0;
    const heads = this.d.deliverables.tracked({ days: this.d.days(), projectPath: t.projectPath });
    if (!heads.length) return 0;
    // Its project's folder answers first: a share that went away never costs a look per document.
    try {
      if (!(await new DiskProbe({ fs: this.d.probe, platform: this.d.platform }).usable(t.projectPath))) return 0;
    } catch (e) {
      if (e instanceof ProbeHung) return 0;
      throw e;
    }
    const changed = new Set(t.changed.map((p) => resolve(p)));
    const kept = await this.each(heads, (row, info) => {
      if (changed.has(row.path)) return t.sessionId;
      // A file the look at the folder does not see (a hidden folder): by its time within the turn,
      // only with one person and no other session at work in the project meanwhile.
      if (this.d.multiUser || !t.alone || !info) return OUTSIDE;
      return info.mtimeMs >= t.span[0] - SLACK_MS && info.mtimeMs <= t.span[1] + SLACK_MS ? t.sessionId : OUTSIDE;
    });
    // What a session changed was said version by version, with the session (its chat on screen counts
    // it as seen); the rest, once for the whole pass.
    if (kept) this.d.deliverables.announce({ followed: kept });
    return kept;
  }

  /**
   * Moment C: the rows Entregables just listed (or the one opened) that changed, or whose original is
   * gone (a worktree merged), kept as changed outside the sessions; at most `perOpen`, one pass at a
   * time, and none for OPEN_COOLDOWN_MS after one (the page reloads when a pass kept something, and
   * that is not another opening). How many.
   */
  async opened(rows: readonly DeliverableRow[]): Promise<number> {
    return this.openPass(rows.filter((r) => r.marked && (r.changed || !r.exists)).map((r) => r.id), true);
  }

  /**
   * Moment C for Paneles: the panels its list shows. Its list never looks at the originals, so each is
   * looked at here (its metadata first, as always), and the cooldown starts only when a pass kept
   * something: a listing where nothing changed never hides a change made just after it.
   */
  async panelsOpened(ids: readonly string[]): Promise<number> {
    return this.openPass(ids, false);
  }

  private async openPass(list: readonly string[], always: boolean): Promise<number> {
    if (!this.d.on() || this.opening || this.now() - this.openedAt < OPEN_COOLDOWN_MS) return 0;
    const ids = new Set(list);
    if (!ids.size) return 0;
    const heads = this.d.deliverables.tracked({ days: this.d.days() }).filter((r) => ids.has(r.id));
    if (!heads.length) return 0;
    this.opening = true;
    let kept = 0;
    try {
      kept = await this.each(heads, () => OUTSIDE, this.d.perOpen ?? PER_OPEN);
      if (kept) this.d.deliverables.announce({ followed: kept });
      return kept;
    } finally {
      this.opening = false;
      if (always || kept) this.openedAt = this.now();
    }
  }

  /** Each followed document looked at, a few at once; `by` says who changed one. Stops at a disk that does not answer. */
  private async each(heads: DeliverableRecord[], by: (row: DeliverableRecord, info: FileInfo | null) => string, max = Infinity): Promise<number> {
    let kept = 0;
    let tried = 0;
    const pass = { stop: false };
    const queue = heads.filter((r) => !this.busy.has(r.path));
    const work = async () => {
      for (let r = queue.shift(); r && !pass.stop; r = queue.shift()) {
        if (tried >= max) return;
        if (this.busy.has(r.path)) continue;
        this.busy.add(r.path);
        try {
          // Read after the wait: `kept += await …` would read it before, and lose the others' counts.
          const n = await this.one(r, by, () => { tried++; return tried <= max; }, pass);
          kept += n;
        } catch (e) {
          console.error('deliverables: following a file:', e);
        } finally { this.busy.delete(r.path); }
      }
    };
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, work));
    return kept;
  }

  /** One document: followed to the main folder if its worktree went, then kept if it changed. */
  private async one(row0: DeliverableRecord, by: (row: DeliverableRecord, info: FileInfo | null) => string, take: () => boolean, pass: { stop: boolean }): Promise<number> {
    let row = row0;
    let look = await this.info(row.path);
    if (look.slow) { pass.stop = true; return 0; }
    if (!look.info) {
      const moved = await this.followed(row);
      if (!moved) return 0;
      row = moved;
      look = await this.info(row.path);
      if (!look.info) return 0;
    }
    const info = look.info;
    if (!info.regular || info.size === 0) return 0;
    const copy = this.d.deliverables.copyPath(row);
    const copyInfo = copy ? (await this.info(copy)).info : null;
    const same = copyInfo !== null && copyInfo.size === info.size && (row.checkedMtime !== undefined ? row.checkedMtime === info.mtimeMs : info.mtimeMs <= row.at);
    // The text unchanged, its pieces too (a picture changed under the same name is a change, spec 6).
    if (same && !(row.bundle && (await this.d.deliverables.piecesChanged(row.id)))) return 0;
    if (this.d.deliverables.isDiscarded(row.path, info)) return 0;
    const key = `${info.size}:${info.mtimeMs}`;
    if (this.settled.get(row.path) === key) return 0;
    if (await this.inCloud(row.path, info)) return 0;
    if (!take()) return 0;
    const who = by(row, info);
    let r: Awaited<ReturnType<Deliverables['capture']>>;
    try {
      r = await this.d.deliverables.capture(row.id, { by: who, check: this.d.check, quiet: who === OUTSIDE });
    } catch (e) {
      // Refused by the checks (a link, outside, a project no longer the person's) or unreadable,
      // a full disk among them: the notice and «Actualizar» stay.
      this.settled.set(row.path, key);
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOSPC') console.error('deliverables: the disk is full, a change was not kept:', row.path);
      return 0;
    }
    // Nothing to keep as it is now (refused, discarded, or the same content, say with its copy gone):
    // not read again until it changes.
    if (r.record) this.settled.delete(row.path);
    else if (r.kept !== 'stale') this.settled.set(row.path, key);
    return r.record ? 1 : 0;
  }

  /** Maybe in the cloud only: as spelt and with its links resolved (a project linked into a synced folder). */
  private async inCloud(path: string, info: FileInfo): Promise<boolean> {
    const o = { platform: this.d.platform ?? process.platform, roots: this.d.cloudRoots() };
    if (maybeCloudOnly(path, info, o)) return true;
    const real = this.d.realPath ? await this.d.realPath(path).catch(() => null) : null;
    return real !== null && real !== path && maybeCloudOnly(real, info, o);
  }

  /**
   * A document shown from a worktree whose file is gone (worktrees): followed to the same
   * place in the project's main folder when the worktree is surely gone, the folder was a worktree,
   * and the main folder's file is there, not empty, newer than its last version (a worktree discarded
   * unmerged leaves main's older file, which is not followed) and passes show_file's checks. The disk
   * is looked at here, outside the queue; `follow` changes the rows only if this is still the newest
   * version, and the copy that may follow repeats the checks in the queue.
   */
  private async followed(row: DeliverableRecord): Promise<DeliverableRecord | null> {
    if (resolve(row.cwd) === resolve(row.projectPath) || !this.d.isWorktree(row.cwd, row)) return null;
    const rel = insideOf(row.path, row.cwd);
    if (rel === null) return null;
    const probe = new DiskProbe({ fs: this.d.probe, platform: this.d.platform });
    try {
      if ((await probe.gone(row.cwd, insideOf(row.cwd, row.projectPath) === null)) !== 'gone') return null;
    } catch { return null; }
    const to = join(row.projectPath, ...rel.split('/'));
    if (relative(row.projectPath, to).startsWith('..')) return null;
    const there = (await this.info(to)).info;
    if (!there?.regular || there.size === 0 || there.mtimeMs <= row.at) return null;
    try { await this.d.check({ ...row, path: to, cwd: row.projectPath }); } catch { return null; }
    if (!(await this.d.deliverables.follow(row.id, to))) return null;
    return this.d.deliverables.marked().find((r) => r.id === row.id) ?? null;
  }
}
