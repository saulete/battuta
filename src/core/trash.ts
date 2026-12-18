import { basename, dirname, join, relative, isAbsolute, sep } from 'node:path';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { readJson, writeJsonAtomic } from '../system/store.ts';
import { fingerprint, foldersIn, moveTo, namesIn, removeForever, removeIfEmpty, sizeOf, isLink, somethingAt, type MoveToOps } from '../system/trash.ts';
import type { ConversationReader } from './conversation-reader.ts';
import { FilesError } from '../system/files.ts';
import { forbiddenPlace } from '../system/changed-files.ts';
import { folderIdentity, foldCase, realSpelling, realSpellingNative, sameFolderIdentity } from '../system/fsinfo.ts';
import { placeIsReal } from '../system/no-links.ts';

const DAYS_7 = 7 * 24 * 60 * 60 * 1000;
/** A trash entry id: `<session id>-<time>`; anything else in trash.json is never used as a path. */
const SAFE_ID = /^[A-Za-z0-9-]{1,80}-\d{1,16}$/;
/** A lost entry (below) stays until someone takes it out by hand. */
const NEVER = 8.64e15;
const Entry = z.object({
  id: z.string(),
  kind: z.enum(['session', 'file']),
  sessionId: z.string(),
  /** Where each moved piece came from, to put it back. */
  moved: z.array(z.object({
    from: z.string(), to: z.string(),
    /**
     * The original as it was right before moving: its bytes and time. On load, a copy
     * smaller than it is taken for a cut copy only if the original is still exactly this.
     */
    size: z.number().optional(), mtimeMs: z.number().optional(),
  })),
  /** The session's record, so restoring brings back its name and settings. */
  record: z.unknown(),
  /** What was in the session's box: restoring puts it back. */
  draft: z.string().optional(),
  /** A file's folder (the project or the session's), so «Restaurar como copia» checks inside it. */
  root: z.string().optional(),
  /**
   * The real path of the folder its pieces go back into, when it went to the trash: a
   * restore refuses if that folder now resolves elsewhere (swapped for a link).
   */
  rootReal: z.string().optional(),
  at: z.number(),
  expires: z.number(),
  /**
   * Written down before anything moves: its pieces may still be on their way. Never
   * listed nor restored as such; once the move ends, or on the next load after a stop midway, what
   * is really in the trash makes it a plain entry, and with nothing there it goes.
   */
  state: z.literal('moving').optional(),
  /**
   * A folder found in the trash that no entry names (a stop between moving and writing
   * down, before the pending entry): where it came from is not known, so it is listed with where it
   * is, never restored to a guessed place and never purged.
   */
  lost: z.literal(true).optional(),
});
export type TrashEntry = z.infer<typeof Entry>;
const FileSchema = z.object({ version: z.literal(1), entries: z.array(Entry) });

/**
 * A session that failed to move midway and could not all go back: what could not is in the trash
 * as entry `entryId` (restorable), the rest is where it was.
 */
export class TrashStuck extends Error {
  readonly entryId: string;
  constructor(entryId: string, cause: unknown) {
    super('stuck', { cause });
    this.entryId = entryId;
  }
}

/**
 * trash.json could not be written before moving (a full disk): nothing moved, the
 * action fails and says so (`trash-unsaved`).
 */
export class TrashUnsaved extends Error {
  constructor(cause: unknown) {
    super('trash-unsaved', { cause });
  }
}

/**
 * A restore that would write somewhere else than where its pieces came from:
 * `place-changed` (a folder on the way is a link now, or the folder they go back into resolves
 * elsewhere) or `forbidden` (a forbidden place, spec 6). Nothing moved, or what had already gone
 * back returned to the trash.
 */
export class TrashRefused extends FilesError {
  readonly reason: 'place-changed' | 'forbidden';
  constructor(reason: 'place-changed' | 'forbidden') {
    super(reason);
    this.reason = reason;
  }
}

/** `p` is strictly inside `dir` (by name: what is there is checked when it is moved). */
const under = (dir: string, p: string) => {
  if (!isAbsolute(p)) return false;
  const rel = relative(dir, p);
  return !!rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

/**
 * Battuta's trash (spec 4): a deleted session (transcript, its folder with subagents
 * and tool results) stays 7 days in ~/.battuta/trash and can be restored; then it goes for good.
 */
export class Trash {
  private entries: TrashEntry[] = [];
  private readonly dir: string;
  private readonly file: string;
  private readonly claudeHome: string;
  private readonly reader: ConversationReader;
  /** The tests swap the rename (a piece that fails midway) and the mkdir (a place changed right after it). */
  private readonly ops: MoveToOps | undefined;
  /** How trash.json is written; the tests swap it (a full disk). */
  private readonly write: (file: string, data: unknown) => Promise<void>;
  /** The forbidden places (spec 6): a file never goes back into one. */
  private readonly forbidden: string[];
  /**
   * Folders inside a forbidden place that a file still goes back into: Entregables' copies, in
   * Battuta's data folder (spec 4). Only below one of them, and with every other check.
   */
  private readonly restorable: string[];
  private saving: Promise<void> = Promise.resolve();
  /** Told when an entry goes for good: the automation's link dies with its session, never before. */
  private purgeHook: ((entry: TrashEntry) => Promise<void> | void) | undefined;
  /**
   * Entries being restored (also as a copy) or purged right now: one thing at a time on each, so a
   * purge never removes a transcript halfway back and a second click never makes two copies.
   */
  private readonly busy = new Set<string>();

  constructor(opts: { home: string; claudeHome: string; reader: ConversationReader; ops?: MoveToOps; write?: (file: string, data: unknown) => Promise<void>; forbidden?: string[]; restorable?: string[]; onPurge?: (entry: TrashEntry) => Promise<void> | void }) {
    this.dir = join(opts.home, 'trash');
    this.file = join(opts.home, 'trash.json');
    this.claudeHome = opts.claudeHome;
    this.reader = opts.reader;
    this.ops = opts.ops;
    this.write = opts.write ?? writeJsonAtomic;
    this.forbidden = opts.forbidden ?? [];
    this.restorable = opts.restorable ?? [];
    this.purgeHook = opts.onPurge;
  }

  /**
   * Reads trash.json and puts it right with what is on disk: an entry left «moving» by
   * a stop midway keeps what reached the trash, or goes if nothing did; an entry whose pieces are
   * all back in their place (a restore whose save did not land) goes; a folder of the trash that no
   * entry names is listed as lost, never removed.
   */
  async load(now = Date.now()): Promise<void> {
    this.entries = (await readJson(this.file, FileSchema, () => ({ version: 1 as const, entries: [] }))).entries;
    let changed = false;
    for (const e of this.entries.filter((x) => x.state === 'moving')) { await this.settle(e, 'load'); changed = true; }
    const back: TrashEntry[] = [];
    for (const e of this.entries) if (!e.lost && e.moved.length && (await this.allBack(e))) back.push(e);
    // A lost one someone took out by hand (its folder gone or empty): nothing left to list.
    for (const e of this.entries) if (e.lost && !(e.moved[0] && this.inside(e.moved[0].to) && (await namesIn(e.moved[0].to)).length)) back.push(e);
    if (back.length) { this.entries = this.entries.filter((x) => !back.includes(x)); changed = true; }
    if (await this.adoptLost(now)) changed = true;
    if (changed) await this.saveQuietly();
  }

  /** What the Papelera shows: never an entry still being moved. */
  list(): TrashEntry[] {
    return this.entries.filter((e) => e.state !== 'moving');
  }

  async moveSession(sessionId: string, record: unknown, now = Date.now(), draft?: string): Promise<TrashEntry> {
    return this.moveFrom(sessionId, await this.reader.locate(sessionId), record, now, draft);
  }

  /**
   * An outside session (the caller checked it is stopped): its transcript and the folder
   * with its id, only from inside Claude Code's projects folder — a plain file in a project folder,
   * nothing reached through a link — or it throws (`not-found`, `forbidden`) and nothing moves.
   * The record keeps its name for the trash list and is never taken for one of Battuta's.
   */
  async moveOutsideSession(sessionId: string, name: string, now = Date.now(), handedOut?: unknown): Promise<TrashEntry> {
    const found = await this.reader.locatePlain(sessionId);
    if ('error' in found) throw new FilesError(found.error);
    // One Battuta let go keeps what Battuta knew of it, so it is «De Battuta» again once restored.
    return this.moveFrom(sessionId, found.path, { name, outside: true, ...(handedOut ? { handedOut } : {}) }, now);
  }

  private async moveFrom(sessionId: string, transcript: string | null, record: unknown, now: number, draft?: string): Promise<TrashEntry> {
    const id = `${sessionId}-${now}`;
    const planned: TrashEntry['moved'] = transcript
      ? [{ from: transcript, to: join(this.dir, id, 'transcript.jsonl') }, { from: transcript.slice(0, -'.jsonl'.length), to: join(this.dir, id, 'session') }]
      : [];
    // Its entry is on disk before anything moves: a full disk stops it here, untouched.
    const entry = await this.begin({ id, kind: 'session', sessionId, moved: planned, record, ...(draft?.trim() ? { draft } : {}), at: now, expires: now + DAYS_7 });
    const moved: TrashEntry['moved'] = [];
    try {
      for (const m of planned) if (await moveTo(m.from, m.to, this.ops)) moved.push(m);
      // Its transcript was there a moment ago and nothing moved (another delete took it): no empty
      // entry, whose «Restaurar» would bring the record back without its conversation.
      if (planned.length && !moved.length) throw new FilesError('not-found');
    } catch (e) {
      // All or nothing: put back what was already moved. Whatever cannot go back stays in the
      // trash as an entry Papelera can restore — its folder is never removed with it inside.
      const stuck: TrashEntry['moved'] = [];
      for (const m of [...moved].reverse()) await moveTo(m.to, m.from, this.ops).catch(() => { stuck.unshift(m); });
      if (!stuck.length) {
        this.entries = this.entries.filter((x) => x !== entry);
        await removeForever(join(this.dir, id)).catch(() => {});
        await this.saveQuietly();
        throw e;
      }
      // Said as such: the caller answers «it is in the Papelera», not a failure.
      await this.finish(entry, stuck);
      throw new TrashStuck(entry.id, e);
    }
    await this.finish(entry, moved);
    return entry;
  }

  /** A pending entry, saved before anything moves: if trash.json cannot be written it throws, and nothing moves. */
  private async begin(fields: Omit<TrashEntry, 'state'>): Promise<TrashEntry> {
    // Each original as it is now, written down with the entry: what tells a copy cut short from an
    // original that changed after (a new version from «Reemplazar», a new file with its name).
    const moved = [];
    for (const m of fields.moved) {
      const fp = isAbsolute(m.from) ? await fingerprint(m.from) : null;
      moved.push(fp ? { ...m, ...fp } : m);
    }
    // Where the pieces go back into, as it really is now: a restore checks it is still that folder.
    const root = this.rootOf(fields);
    const entry: TrashEntry = { ...fields, moved, ...(root ? { rootReal: realSpelling(root) } : {}), state: 'moving' };
    this.entries.push(entry);
    try {
      await this.save();
    } catch (e) {
      this.entries = this.entries.filter((x) => x !== entry);
      throw new TrashUnsaved(e);
    }
    return entry;
  }

  /**
   * The move is done: the entry lists what went. A save that fails here loses nothing — the pending
   * entry on disk becomes this one on the next load — so it is logged, not thrown.
   */
  private async finish(entry: TrashEntry, moved: TrashEntry['moved']): Promise<void> {
    entry.moved = moved;
    delete entry.state;
    await this.saveQuietly();
  }

  /**
   * A file of the Files panel: `run` moves or copies it to the trash while its entry is
   * already on disk, with where it goes. Once `run` ends — done, refused (a conflict) or failed —
   * what is really in the trash decides whether the entry stays. A save that fails before `run`
   * throws, and `run` never runs. The entry's id, or null when nothing went.
   */
  async keepFile<T>(label: string, moved: { from: string; to: string }[], run: () => Promise<T>, now = Date.now(), root?: string): Promise<{ id: string | null; result: T }> {
    const tag = `file-${now}-${randomBytes(3).toString('hex')}`;
    const entry = await this.begin({ id: `${tag}-${now}`, kind: 'file', sessionId: label, moved, record: null, ...(root ? { root } : {}), at: now, expires: now + DAYS_7 });
    let stays = false;
    let result: T;
    try {
      result = await run();
    } finally {
      stays = await this.settle(entry, 'now');
      await this.saveQuietly();
    }
    return { id: stays ? entry.id : null, result };
  }

  /**
   * A pending entry, checked against the disk. A piece in the trash keeps it there; with none it
   * goes, since its pieces are where they were. On load, a session with nothing anywhere keeps its
   * entry — its record may be all that is left of it. True if the entry stays.
   */
  private async settle(e: TrashEntry, when: 'load' | 'now'): Promise<boolean> {
    const there: TrashEntry['moved'] = [];
    for (const m of e.moved) {
      if (!this.inside(m.to) || !(await somethingAt(m.to))) continue;
      // A stop in the middle of a copy to another disk: the original is never
      // touched before the copy is whole. Only when the original is still exactly as written down
      // before moving, and the copy is smaller, is the copy cut short and removed. An original that
      // changed since (a new version, a new file with its name) or one written down by an older
      // Battuta: the copy stays, restorable (as a copy if its place is taken).
      if (when === 'load' && (await this.cutCopy(m))) {
        await removeForever(m.to);
        continue;
      }
      there.push(m);
    }
    if (there.length || (when === 'load' && e.kind === 'session' && !(await this.anyInPlace(e)))) {
      e.moved = there;
      delete e.state;
      return true;
    }
    this.entries = this.entries.filter((x) => x !== e);
    if (e.kind === 'session' && SAFE_ID.test(e.id)) await removeIfEmpty(join(this.dir, e.id));
    await this.dropEmptyFolders(e);
    return false;
  }

  /** `to` is a copy cut short of an original that is still exactly as it was before moving. */
  private async cutCopy(m: TrashEntry['moved'][number]): Promise<boolean> {
    if (m.size === undefined || m.mtimeMs === undefined || !isAbsolute(m.from)) return false;
    const now = await fingerprint(m.from);
    return !!now && now.size === m.size && now.mtimeMs === m.mtimeMs && (await sizeOf(m.to)) < m.size;
  }

  private async anyInPlace(e: TrashEntry): Promise<boolean> {
    for (const m of e.moved) if (isAbsolute(m.from) && (await somethingAt(m.from))) return true;
    return false;
  }

  /** Nothing of it in the trash and every piece in its place. */
  private async allBack(e: TrashEntry): Promise<boolean> {
    for (const m of e.moved) if (!isAbsolute(m.from) || !(await somethingAt(m.from)) || (await somethingAt(m.to))) return false;
    return true;
  }

  /**
   * Folders of the trash no entry names: each becomes a lost entry. `worktrees/` holds
   * the copies the worktree cleanup keeps, which are not entries; an empty folder is what a move
   * that never happened left, with nothing to list.
   */
  private async adoptLost(now: number): Promise<boolean> {
    const named = new Set<string>();
    for (const e of this.entries) {
      named.add(join(this.dir, e.id));
      // A lost one names its own folder, never the one above it (trash/files).
      for (const m of e.moved) { named.add(m.to); if (!e.lost) named.add(dirname(m.to)); }
    }
    named.delete(this.dir);
    named.delete(join(this.dir, 'files'));
    const found: { path: string; mtimeMs: number; kind: TrashEntry['kind']; label: string }[] = [];
    for (const f of await foldersIn(this.dir)) {
      const name = basename(f.path);
      // `restore-<date>`: what a restore set aside, purged on its own after the same days.
      if (name === 'worktrees' || name.startsWith('restore-') || named.has(f.path)) continue;
      if (name === 'files') {
        for (const g of await foldersIn(f.path)) {
          const inside = named.has(g.path) ? [] : await namesIn(g.path);
          if (inside.length) found.push({ ...g, kind: 'file', label: inside.length === 1 ? inside[0]! : basename(g.path) });
        }
        continue;
      }
      if (!(await namesIn(f.path)).length) continue;
      const session = /^([A-Za-z0-9-]{1,80})-\d{1,16}$/.exec(name);
      found.push({ ...f, kind: session ? 'session' : 'file', label: session ? session[1]! : name });
    }
    found.forEach((f, n) => {
      this.entries.push({ id: `lost-${n}-${now}`, kind: f.kind, sessionId: f.label, moved: [{ from: '', to: f.path }], record: null, at: Math.round(f.mtimeMs || now), expires: NEVER, lost: true });
    });
    return found.length > 0;
  }

  /** True if a path from trash.json really is inside Battuta's trash (the file is not trusted). */
  private inside(p: string): boolean {
    return under(this.dir, p);
  }

  /** Puts the pieces back where they were; returns the entry (with the record) or null. */
  async restore(id: string): Promise<TrashEntry | null> {
    const e = this.list().find((x) => x.id === id);
    if (!e || e.lost || !SAFE_ID.test(e.id) || !e.moved.every((m) => this.inside(m.to))) return null;
    // A session only ever goes back into Claude Code's projects folder (trash.json is not trusted).
    if (e.kind === 'session' && !e.moved.every((m) => under(join(this.claudeHome, 'projects'), m.from))) return null;
    // All or nothing, so a retry finds the entry whole. Fails (EEXIST) before moving anything if a
    // place is taken again (never overwrites a transcript that came back); if a piece fails
    // midway, what already went back returns to the trash. The folder first, the transcript last:
    // a session never shows up without its subagents and tool results.
    // The place is looked at again inside each move: before and after its mkdir and right
    // before its rename, every piece's place each time, so a second piece never goes where the first
    // was refused. A change found there refuses with `place-changed` and the pieces already back return
    // to the trash. A piece that went back into a folder that was then moved away is no longer at its
    // place (the place is a link now): it is left where it is, never looked for through the link, and
    // the entry keeps the pieces still in the trash (a later «Restaurar» brings back only those).
    const guard = () => this.checkPlace(e);
    if (this.busy.has(id)) return null;
    this.busy.add(id);
    try {
      await this.checkPlace(e);
      const pieces = [];
      for (const m of [...e.moved].reverse()) if (await somethingAt(m.to)) pieces.push(m);
      for (const m of pieces) if (await somethingAt(m.from)) throw Object.assign(new Error(`exists: ${m.from}`), { code: 'EEXIST' });
      const back: typeof pieces = [];
      try {
        for (const m of pieces) { await moveTo(m.to, m.from, this.ops, guard); back.push(m); }
      } catch (err) {
        for (const m of back.reverse()) {
          // Only the place of the piece that goes back to the trash is looked at.
          if (!(await this.checkPlace({ ...e, moved: [m] }).then(() => true, () => false))) { console.error(`trash: ${m.from} went back but its place changed after; left there`); continue; }
          await moveTo(m.from, m.to, this.ops).catch(() => {});
        }
        throw err;
      }
      await removeForever(join(this.dir, id)).catch(() => {});
      await this.dropEmptyFolders(e);
      this.entries = this.entries.filter((x) => x.id !== id);
      // It is back in its place: a save that fails leaves an entry the next load drops.
      await this.saveQuietly();
      return e;
    } finally {
      this.busy.delete(id);
    }
  }

  /** The folder an entry's pieces go back into: Claude Code's projects folder for a session, else its root (or the first piece's folder). */
  private rootOf(e: Pick<TrashEntry, 'kind' | 'root' | 'moved'>): string | null {
    if (e.kind === 'session') return join(this.claudeHome, 'projects');
    if (e.root) return e.root;
    const from = e.moved[0]?.from;
    return from && isAbsolute(from) ? dirname(from) : null;
  }

  /**
   * Right before a restore moves anything back: the folder the pieces
   * go back into still resolves where it did when they left (a parent swapped for a link to ~/.ssh
   * would send them there), no folder on the way down is a link, and a file never goes back into a
   * forbidden place. A session goes back into Claude Code's folder, which is forbidden on purpose,
   * so only the first two apply to it. Throws TrashRefused. Asked before anything moves and again
   * inside each move.
   */
  private async checkPlace(e: TrashEntry): Promise<void> {
    const root = this.rootOf(e);
    if (!root) throw new TrashRefused('place-changed');
    // The folder still resolves where it did: by name (without case) or by its file identity, since
    // Windows may spell the very same folder short (`RUNNER~1`) in one place and in full in another.
    if (e.rootReal !== undefined) {
      const now = realSpelling(root);
      if (foldCase(now) !== foldCase(e.rootReal)) {
        const [a, b] = [folderIdentity(root), folderIdentity(e.rootReal)];
        if (!a || !b || !sameFolderIdentity(a, b)) throw new TrashRefused('place-changed');
      }
    }
    // A piece may be written down by the root's real path while the root is spelt through a link
    // (Ficheros keeps the real one): looked at from whichever of the two holds it. The system's own
    // real path is tried too: on Windows only that one expands a short name, and a piece may carry it.
    const real = realSpelling(root);
    const realNative = realSpellingNative(root);
    for (const m of e.moved) {
      const holds = (await placeIsReal(root, m.from)) || (real !== root && (await placeIsReal(real, m.from))) || (await placeIsReal(realNative, m.from));
      if (!isAbsolute(m.from) || !holds) throw new TrashRefused('place-changed');
      // As spelt and through its links, and by the system's own real path: Files writes a piece down
      // by its real path, which on Windows may be the full spelling of a short root.
      const lifted = this.restorable.some((d) => under(d, m.from) || under(realSpelling(d), m.from) || under(realSpellingNative(d), m.from));
      if (e.kind !== 'session' && !lifted && (await forbiddenPlace(m.from, this.forbidden))) throw new TrashRefused('forbidden');
    }
    // An older entry has no real path to compare with: a root that is a link
    // today may lead anywhere, so it is refused rather than followed. Looked at after the forbidden
    // check, so one that leads into a forbidden place still says `forbidden`. Only the root itself
    // being a link is refused: a folder above it turned into a link still passes. Accepted, since
    // these entries expire in 7 days and a stricter look (the real path against the spelt one) would
    // also refuse legitimate links, such as /tmp on macOS.
    if (e.rootReal === undefined && (await isLink(root))) throw new TrashRefused('place-changed');
  }

  /** A file whose place is taken now (anything there, even a link): «Restaurar» would fail. */
  async taken(id: string): Promise<boolean> {
    const e = this.list().find((x) => x.id === id);
    if (!e || e.kind !== 'file' || e.lost) return false;
    for (const m of e.moved) if (await somethingAt(m.from)) return true;
    return false;
  }

  /**
   * «Restaurar como copia»: a file goes next to whatever is in its place now, never over it.
   * `place(root, rel, kept)` checks and moves it (Files.restoreCopy) and returns the new path,
   * relative to `root`. An older entry has no root: its own folder is the root then,
   * and a place inside .git is refused. A session is never restored as a copy (null).
   */
  async restoreCopy(id: string, place: (root: string, rel: string, kept: string) => Promise<string>): Promise<{ entry: TrashEntry; path: string } | null> {
    const e = this.list().find((x) => x.id === id);
    const m = e?.moved[0];
    if (!e || !m || e.lost || e.kind !== 'file' || e.moved.length !== 1 || !SAFE_ID.test(e.id) || !this.inside(m.to)) return null;
    if (!isAbsolute(m.from)) return null;
    const root = e.root ?? dirname(m.from);
    const rel = relative(root, m.from);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
    if (!e.root && m.from.split(sep).includes('.git')) throw new FilesError('forbidden');
    // A second click while the first is restoring: nothing (never two copies).
    if (this.busy.has(id)) return null;
    this.busy.add(id);
    try {
      await this.checkPlace(e);
      const path = await place(root, rel, m.to);
      await removeForever(join(this.dir, id)).catch(() => {});
      await this.dropEmptyFolders(e);
      this.entries = this.entries.filter((x) => x.id !== id);
      await this.saveQuietly();
      return { entry: e, path };
    } finally {
      this.busy.delete(id);
    }
  }

  /**
   * Deletes for good what has been in the trash more than 7 days: never one moving, lost, or being
   * restored right now. One that cannot be removed is logged and stays listed, and
   * the rest go on: a failure here never stops Battuta from starting.
   */
  purge(now = Date.now()): Promise<number> {
    return this.removeFor((e) => e.expires <= now);
  }

  /**
   * Deletes for good now, whatever its expiry, what matches (a project erased for good by its app:
   * what its sessions and files left here). Same rules as the purge: a lost one, one moving or one
   * being restored is left.
   */
  eraseWhere(match: (e: TrashEntry) => boolean): Promise<number> {
    return this.removeFor(match);
  }

  private async removeFor(match: (e: TrashEntry) => boolean): Promise<number> {
    const old = this.entries.filter((e) => match(e) && !e.state && !e.lost && !this.busy.has(e.id));
    const gone: TrashEntry[] = [];
    for (const e of old) {
      // A restore that started after the list above was made: it wins.
      if (this.busy.has(e.id)) continue;
      this.busy.add(e.id);
      try {
        if (SAFE_ID.test(e.id)) {
          await removeForever(join(this.dir, e.id));
          for (const m of e.moved) if (this.inside(m.to)) await removeForever(m.to);
          await this.dropEmptyFolders(e);
        }
        // The entry is gone from disk: what the app kept for its session goes with it, once.
        await Promise.resolve(this.purgeHook?.(e)).catch((err: unknown) => console.error(`trash: the link of ${e.id} was not released:`, err));
        gone.push(e);
      } catch (err) {
        console.error(`trash: could not purge ${e.id}:`, err);
      } finally {
        this.busy.delete(e.id);
      }
    }
    this.entries = this.entries.filter((e) => !gone.includes(e));
    if (gone.length) await this.saveQuietly();
    return gone.length;
  }

  /**
   * A file from the Files panel is kept in its own folder (`files/<time>-<tag>/<name>`): once it
   * is restored or purged, that folder is removed if it is empty (never one with anything inside,
   * never a top folder of the trash).
   */
  private async dropEmptyFolders(e: TrashEntry): Promise<void> {
    for (const m of e.moved) {
      const parent = dirname(m.to);
      if (!this.inside(parent) || relative(this.dir, parent).split(sep).length < 2) continue;
      await removeIfEmpty(parent);
    }
  }

  flush(): Promise<void> {
    return this.saving;
  }

  /**
   * Writes trash.json; writes are chained. It rejects when the write fails: a move
   * whose entry is not on disk must not go ahead. The chain goes on with the next write.
   */
  private save(): Promise<void> {
    const data = { version: 1, entries: this.entries.map((e) => ({ ...e })) };
    const next = this.saving.then(() => this.write(this.file, data));
    this.saving = next.catch(() => {});
    return next;
  }

  /** A save whose failure loses nothing (the next load puts the disk right): logged, not thrown. */
  private saveQuietly(): Promise<void> {
    return this.save().catch((e: unknown) => console.error('trash.json:', e));
  }
}
