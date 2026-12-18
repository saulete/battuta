/**
 * Loading and saving the sessions: the format of sessions.json and seen.json, what does not
 * validate (kept aside and written back as it was), the copy set aside of a file that could not be
 * read, and the prepared restart that went ahead (`restartDone`). `SessionManager` keeps one and
 * calls it; the other pieces read `seen` and `unanswered` through `SessionIo`.
 */
import { join } from 'node:path';
import { z } from 'zod';
import type { SaveFailure } from '../../shared/api.ts';
import { keepBrokenCopy, readJson, recentBrokenCopy, writeJsonAtomic } from '../../system/store.ts';
import { SessionsFileSchema, SessionsFileParts, SessionRecordSchema, HandedOutSchema, OutsideArchivedSchema, emptySessionsFile, queuedOnLoad, SessionSaver, type SessionRecord, type HandedOut, type OutsideArchived } from '../sessions-file.ts';
import { blank, normalizeModel, type SessionIo } from './core.ts';
import type { Queued } from './live.ts';
import { markCut, type RestartDone } from './restart.ts';

/**
 * seen.json: when each chat was last opened (spec 6), surviving reloads and other devices.
 * `unanswered`: Te toca's «Para luego» of sessions (once «Vistas sin contestar», which dropped them
 * after 7 days; optional, so an older file still reads). `unansweredKept`: that limit is gone;
 * without it, the file is an older version's.
 */
const SeenSchema = z.object({ version: z.literal(1), seen: z.record(z.string(), z.number()), unanswered: z.record(z.string(), z.number()).optional(), unansweredKept: z.boolean().optional() });
/** How long «Vistas sin contestar» kept a session before «Para luego»: what had gone stays gone. */
const OLD_UNANSWERED_DAYS = 7;

/** How long Battuta remembers a session it let go: as long as the outside list shows it. */
const HANDED_OUT_DAYS = 30;
/** How long an archived outside session is remembered, the same window as the outside list. */
const OUTSIDE_ARCHIVED_DAYS = 30;
/** How long Estado says sessions.json was set aside. */
const DAMAGE_SHOWN_DAYS = 7;
/** How many entries that do not validate sessions.json keeps. */
const BROKEN_KEPT = 200;

/** What loading and saving use of the session manager. */
export type PersistIo = Pick<SessionIo, 'd' | 'now' | 'live' | 'restartDone' | 'checkOrphans'>;

/** sessions.json and seen.json, and what the session manager keeps of them in memory. */
export class SessionStore {
  private readonly io: PersistIo;
  private readonly file: string;
  private readonly seenFile: string;
  private readonly saver: SessionSaver;

  constructor(io: PersistIo) {
    this.io = io;
    const deps = io.d;
    this.file = join(deps.home, 'sessions.json');
    this.seenFile = join(deps.home, 'seen.json');
    this.saver = new SessionSaver({
      file: this.file, snapshot: () => this.fileData(), writeJson: deps.writeJson ?? writeJsonAtomic,
      now: () => io.now(), ...(deps.onSaveFailure ? { onFailure: deps.onSaveFailure } : {}),
      ...(deps.saveSoonMs !== undefined ? { saveSoonMs: deps.saveSoonMs } : {}),
      ...(deps.saveSoonTimer ? { saveSoonTimer: deps.saveSoonTimer } : {}),
      ...(deps.saveRetryMs ? { retryMs: deps.saveRetryMs } : {}),
      ...(deps.saveRetryTimer ? { retryTimer: deps.saveRetryTimer } : {}),
    });
  }

  /**
   * Reads sessions.json. Returns whether it was clean: readable and, besides, no record set aside
   * now. A caller that cleans up builder sessions on the strength of this list must not do it on a
   * file that lost records (their builder sessions would look orphaned).
   */
  async load(): Promise<boolean> {
    // Not readable at all: set aside as a copy, said in Estado and by `battuta doctor`.
    let copy: string | null = null;
    let unreadable = false;
    this.lostAtStart = false;
    // No copy can be made (a full disk, no permission): Battuta does not start, says why in plain
    // words, and the file stays as it was.
    const unkept = (e: unknown) => new Error(`sessions.json could not be read or kept aside as a copy (${this.file}): ${e instanceof Error ? e.message : String(e)}. It is left as it was; make room or fix its folder, then start Battuta again.`, { cause: e });
    const f = await readJson(this.file, SessionsFileSchema, emptySessionsFile, { onBroken: (c) => { copy = c; unreadable = true; this.lostAtStart = true; } }).catch((e: unknown) => { throw unkept(e); });
    // Each part checked apart: one that does not fit is kept aside as it was.
    this.broken = [];
    let newBroken = false;
    const aside = (entry: unknown) => { this.broken.push(entry); newBroken = true; console.error('sessions.json: kept aside an entry that does not validate'); };
    const part = <T>(name: keyof typeof SessionsFileParts, raw: unknown, empty: T): T => {
      if (raw === undefined) return empty;
      const ok = SessionsFileParts[name].safeParse(raw);
      if (!ok.success) aside({ kind: name, entry: raw });
      return ok.success ? (ok.data as T) : empty;
    };
    const asideBefore = part<unknown[]>('broken', f.broken, []);
    const queues = part<Record<string, unknown>>('queues', f.queues, {});
    // A record kept aside comes back once it validates (it names an assistant this Battuta knows,
    // spec 5), with the queue that went aside with it. A session already in the file with that id
    // wins, and the one kept aside stays where it is.
    const inFile = new Set(f.sessions.map((raw) => (raw && typeof raw === 'object' ? (raw as { id?: unknown }).id : undefined)));
    const back: SessionRecord[] = [];
    const keptAside = asideBefore.filter((entry) => {
      const e = entry as { kind?: unknown; entry?: unknown } | null;
      if (e?.kind !== 'session') return true;
      const ok = SessionRecordSchema.safeParse(e.entry);
      if (!ok.success || inFile.has(ok.data.id) || back.some((r) => r.id === ok.data.id)) return true;
      back.push(ok.data);
      return false;
    });
    // Before what this load sets aside, in the order they were kept.
    this.broken.unshift(...keptAside.filter((entry) => {
      const e = entry as { kind?: unknown; id?: unknown; entry?: unknown } | null;
      if (e?.kind !== 'queue' || typeof e.id !== 'string' || !back.some((r) => r.id === e.id)) return true;
      const was = queues[e.id];
      const items = (x: unknown) => (Array.isArray(x) ? x : x === undefined ? [] : [x]);
      queues[e.id] = [...items(was), ...items(e.entry)];
      return false;
    }));
    const handedOut = part<Record<string, unknown>>('handedOut', f.handedOut, {});
    const outsideArchived = part<Record<string, unknown>>('outsideArchived', f.outsideArchived, {});
    const damaged = part<{ copy: string; at: number } | null>('damaged', f.damaged, null);
    this.io.restartDone = part<RestartDone | null>('restartDone', f.restartDone, null);
    // One bad record must not lose the others, and is kept aside in the
    // file, never dropped.
    const records = f.sessions.flatMap((raw) => {
      const ok = SessionRecordSchema.safeParse(raw);
      if (!ok.success) aside({ kind: 'session', entry: raw });
      return ok.success ? [ok.data] : [];
    }).concat(back);
    // An older file kept a Claude variant the provider answers 404 to: the record is
    // read and written again as the alias, in one place, not at every use.
    let normalized = false;
    for (const record of records) {
      if (normalizeModel(this.io, record)) normalized = true;
      const l = blank(record, record.status === 'open' ? 'dormant' : 'closed', record.updatedAt);
      // Item by item: one with a reason to be held this Battuta does not know stays, held. One that
      // was simply waiting (a stop without warning left it so) is held by the restart, and so is an
      // answer kept for a coordinator outside Battuta: nothing goes by itself at start (spec 6).
      const items = queues[record.id];
      l.queue = (Array.isArray(items) ? items : items === undefined ? [] : [items]).flatMap((raw) => {
        const q = queuedOnLoad(raw);
        if (!q) aside({ kind: 'queue', id: record.id, entry: raw });
        return q ? [q.held && q.heldBy !== 'outside' ? q : { ...q, held: true, heldBy: 'restart' as const }] : [];
      });
      this.io.live.set(record.id, l);
    }
    // The queue of a record kept aside goes aside with it.
    for (const [id, items] of Object.entries(queues)) if (!this.io.live.has(id)) aside({ kind: 'queue', id, entry: items });
    // Remembered 30 days, as long as the outside list shows them; one that is Battuta's again is not.
    for (const [id, raw] of Object.entries(handedOut)) {
      const ok = HandedOutSchema.safeParse(raw);
      if (!ok.success) aside({ kind: 'handedOut', id, entry: raw });
      else if (!this.io.live.has(id) && this.io.now() - ok.data.at < HANDED_OUT_DAYS * 864e5) this.handedOut.set(id, ok.data);
    }
    // Archived outside sessions: kept as long as the outside list could show them, and
    // never for one that is Battuta's now (an adoption clears it).
    for (const [id, raw] of Object.entries(outsideArchived)) {
      const ok = OutsideArchivedSchema.safeParse(raw);
      if (!ok.success) aside({ kind: 'outsideArchived', id, entry: raw });
      else if (!this.io.live.has(id) && this.io.now() - ok.data.at < OUTSIDE_ARCHIVED_DAYS * 864e5) this.outsideArchived.set(id, ok.data);
    }
    // More kept aside than the file keeps: the whole file is copied aside first, as
    // it was, and Estado says so; only then is the list cut.
    if (this.broken.length > BROKEN_KEPT) {
      copy ??= await keepBrokenCopy(this.file, this.io.now()).catch((e: unknown) => { throw unkept(e); });
      // Sessions first, the newest ones: one kept aside comes back by itself when it validates
      // again (spec 5); the rest fill what is left, newest first, in the order they had.
      const isSession = (e: unknown) => (e as { kind?: unknown } | null)?.kind === 'session';
      const sessionsKept = this.broken.filter(isSession).slice(-BROKEN_KEPT);
      const room = BROKEN_KEPT - sessionsKept.length;
      const othersKept = room > 0 ? this.broken.filter((e) => !isSession(e)).slice(-room) : [];
      const kept = new Set([...sessionsKept, ...othersKept]);
      this.broken = this.broken.filter((e) => kept.has(e));
    }
    // What a start wrote down, or a copy of the last 7 days whose save did not land.
    const recent = copy ? null : await recentBrokenCopy(this.file, DAMAGE_SHOWN_DAYS * 864e5, this.io.now());
    const candidates = [copy ? { copy, at: this.io.now() } : null, damaged, recent].filter((x): x is { copy: string; at: number } => !!x && this.io.now() - x.at < DAMAGE_SHOWN_DAYS * 864e5);
    this.damaged = candidates.sort((a, b) => b.at - a.at)[0] ?? null;
    // Written at once, so a copy set aside is remembered even if nothing else changes, and a record
    // that came back is no longer in `broken` on disk.
    if (copy || back.length || newBroken) await this.save();
    const seenData = await readJson(this.seenFile, SeenSchema, () => ({ version: 1 as const, seen: {}, unanswered: {} }));
    this.seen = new Map(Object.entries(seenData.seen));
    this.unanswered = new Map(Object.entries(seenData.unanswered ?? {}));
    // Once, from an older version: what was past its 7 days was not shown any more, and does not come back.
    if (!seenData.unansweredKept) {
      for (const [id, at] of [...this.unanswered]) if (this.io.now() - at >= OLD_UNANSWERED_DAYS * 864e5) this.unanswered.delete(id);
      this.unansweredKept = true;
      await this.saveSeen();
    } else this.unansweredKept = true;
    await this.io.checkOrphans();
    // Battuta stopped without warning: what was working is cut, unless its process still
    // runs it (an orphan, «Acabando fuera de Battuta»).
    let cut = false;
    for (const l of this.io.live.values()) {
      const f = l.record.inFlight;
      if (!f) continue;
      delete l.record.inFlight;
      cut = true;
      if (l.record.status !== 'open' || l.state === 'orphan') continue;
      markCut(l, f);
    }
    if (cut || normalized) await this.save();
    // Anything still set aside — now or by an earlier start — means this list may be missing a
    // record: a cleanup on it would take that session for gone.
    return !unreadable && !this.damaged && this.broken.length === 0;
  }

  /** The file itself could not be read at this start: its records are unknown until a newer one reads it. */
  fileLostAtStart(): boolean {
    return this.lostAtStart;
  }

  /** The ids of the session records kept aside, now or by an earlier start: one of them may exist. */
  keptAsideSessionIds(): Set<string> {
    const ids = new Set<string>();
    for (const b of this.broken) {
      const e = b as { kind?: unknown; entry?: { id?: unknown } } | null;
      if (e?.kind === 'session' && typeof e.entry?.id === 'string') ids.add(e.entry.id);
    }
    return ids;
  }

  /** Whether anything makes an absence untrustworthy: records kept aside or a lost file, while fresh. */
  hasSessionsAside(): boolean {
    return !!this.damaged || this.keptAsideSessionIds().size > 0;
  }

  seen = new Map<string, number>();
  /** «Vistas sin contestar»: since when each session is in it. */
  unanswered = new Map<string, number>();
  /** seen.json was written by a version without the 7 days' limit (see SeenSchema). */
  private unansweredKept = false;
  /** Sessions let go with «Llevar a la terminal» or «Devolver al IDE», saved in sessions.json. */
  readonly handedOut = new Map<string, HandedOut>();
  /** Outside sessions the person archived, saved in sessions.json. */
  readonly outsideArchived = new Map<string, OutsideArchived>();
  private savingSeen: Promise<void> = Promise.resolve();
  /** What did not validate on load, written back as it was. */
  private broken: unknown[] = [];
  private lostAtStart = false;
  /** sessions.json was not readable on a start in the last days: where its copy is. */
  private damaged: { copy: string; at: number } | null = null;

  /** For Estado and `battuta doctor`: sessions.json was set aside, and where its copy is. */
  damage(): { copy: string; at: number } | null {
    return this.damaged && this.io.now() - this.damaged.at < DAMAGE_SHOWN_DAYS * 864e5 ? this.damaged : null;
  }

  saveSeen(): Promise<void> {
    // What has gone (the session) is not kept.
    for (const id of [...this.unanswered.keys()]) if (!this.io.live.has(id)) this.unanswered.delete(id);
    const data = { version: 1, seen: Object.fromEntries(this.seen), unanswered: Object.fromEntries(this.unanswered), ...(this.unansweredKept ? { unansweredKept: true } : {}) };
    this.savingSeen = this.savingSeen.then(() => writeJsonAtomic(this.seenFile, data)).catch((e: unknown) => console.error('seen.json:', e));
    return this.savingSeen;
  }

  /** The data sessions.json keeps, as it is now. */
  private fileData(): unknown {
    // What is written is always the reference that answers, not a dead variant.
    for (const l of this.io.live.values()) normalizeModel(this.io, l.record);
    const queues: Record<string, Queued[]> = {};
    for (const l of this.io.live.values()) if (l.queue.length) queues[l.record.id] = l.queue;
    return {
      version: 1, sessions: [...this.io.live.values()].map((l) => ({ ...l.record })), queues, handedOut: Object.fromEntries(this.handedOut),
      outsideArchived: Object.fromEntries(this.outsideArchived),
      broken: this.broken, ...(this.damaged ? { damaged: this.damaged } : {}), ...(this.io.restartDone ? { restartDone: this.io.restartDone } : {}),
    };
  }

  /** Writes sessions.json now; the callers that await it need it on disk before going on. */
  save(): Promise<void> {
    return this.saver.saveNow();
  }

  /** Marks activity for the next batched write (at most one every few hundred milliseconds). */
  saveSoon(): void {
    this.saver.saveSoon();
  }

  /** save(), and whether this very write reached the disk. */
  saveKept(): Promise<boolean> {
    return this.saver.saveKept();
  }

  /** For Estado: sessions.json could not be written since `at`, and why (an errno code, or `other`). */
  saveFailure(): SaveFailure | null {
    return this.saver.failure();
  }

  /** No more batched or retried writes: Battuta is stopping. */
  stop(): void {
    this.saver.stop();
  }

  /** Waits for the pending writes of both files. */
  flush(): Promise<[void, void]> {
    return Promise.all([this.saver.flush(), this.savingSeen]);
  }
}
