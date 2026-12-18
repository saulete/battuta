import type { PendingAtRestart, RestartKind, RestartPhase, RestartPrepView, RestartRow, SelfUpdateWait, SessionProposalView, SkillProposalView } from '../shared/api.ts';
import { sessionProposalName, skillProposalName } from '../shared/proposal-names.ts';

export type { PendingAtRestart, RestartKind, RestartPhase, RestartPrepView, RestartRow };

/**
 * What a restart would lose: the proposals still waiting, while proposals.json cannot be
 * written (a routine's is in routines.json), of the modules that are on (skills with Biblioteca, recipes with Recetas too),
 * named as their cards, oldest first.
 */
export function pendingAtRestart(o: { sessions: readonly SessionProposalView[]; skills: readonly SkillProposalView[]; library: boolean; recipes: boolean; sessionName: (id: string) => string | null }): PendingAtRestart[] {
  const all = [
    ...o.sessions.map((p) => ({ p, name: sessionProposalName(p.draft) })),
    ...(o.library ? o.skills.filter((p) => !p.draft.recipe || o.recipes) : []).map((p) => ({ p, name: skillProposalName(p.draft) })),
  ];
  return all.sort((a, b) => a.p.createdAt - b.p.createdAt)
    .map(({ p, name }) => ({ id: p.id, sessionId: p.sessionId, sessionName: o.sessionName(p.sessionId) ?? p.sessionId, name }));
}

/**
 * Starts shared by everyone resuming after a restart (spec 5): at most `size` at once in this
 * process, taking turns between owners (one person's sessions do not keep another's waiting).
 */
export class ResumeSlots {
  private readonly size: number;
  private running = 0;
  private readonly owners: string[] = [];
  private readonly jobs = new Map<string, (() => Promise<void>)[]>();
  private next = 0;
  private scheduled = false;

  constructor(size: number) { this.size = Math.max(1, Math.floor(size)); }

  /** Runs `owner`'s jobs through the slots; resolves when all of them ended (a failing one counts as ended). */
  run(owner: string, list: (() => Promise<void>)[]): Promise<void> {
    if (!list.length) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let left = list.length;
      const wrapped = list.map((job) => async () => {
        try { await job(); } catch { /* the job says why itself */ }
        if (--left === 0) resolve();
      });
      if (!this.jobs.has(owner)) { this.jobs.set(owner, []); this.owners.push(owner); }
      this.jobs.get(owner)!.push(...wrapped);
      // After the callers of this tick have queued theirs, so the first turns already go round.
      if (!this.scheduled) { this.scheduled = true; queueMicrotask(() => { this.scheduled = false; this.pump(); }); }
    });
  }

  private pump(): void {
    while (this.running < this.size && this.owners.length) {
      if (this.next >= this.owners.length) this.next = 0;
      const owner = this.owners[this.next]!;
      const queue = this.jobs.get(owner)!;
      const job = queue.shift()!;
      if (!queue.length) { this.jobs.delete(owner); this.owners.splice(this.next, 1); } else this.next++;
      this.running++;
      void job().finally(() => { this.running--; this.pump(); });
    }
  }
}

/** Sessions started at once after a restart, for everyone in this process (spec 5). */
export const sharedResumeSlots = new ResumeSlots(2);
/** At most this many sessions of one person go on by themselves; the rest keep their «Seguir». */
export const RESUME_MAX_PER_PERSON = 8;
/**
 * A restart older than this resumes nothing by itself (closed on Friday, opened on Monday): the
 * cards stay, manual.
 */
export const RESUME_MAX_AGE_MS = 12 * 3_600_000;

/**
 * «Cerrar Battuta»: the run of a close, or null where it may not go. Never in a container (the
 * platform runs it), nor in the middle of an update (applying, or waiting to apply when Battuta is
 * free): it would stop halfway or start again behind the close. The orderly stop exits with 0 (the
 * autostart does not start it again), a moment later so the answer and the last event reach the page.
 */
export function closeRun(o: { container: boolean; updatePhase: string; shutdown: () => void; delayMs?: number }): (() => void) | null {
  if (o.container || o.updatePhase !== 'idle') return null;
  return () => { setTimeout(o.shutdown, o.delayMs ?? 300); };
}

export interface RestartPrepDeps {
  /** What a restart would cut now (the same list «Reiniciar Battuta» and the drain use). */
  whatWorks(): SelfUpdateWait[];
  /** Closes (true) or opens (false) the gate: nothing new starts while preparing. */
  setClosed(closed: boolean): void;
  /** The sessions' side: notices and marks; returns the ids marked. */
  begin(restartId: string, o: { markAsking: boolean; kind?: RestartKind }): Promise<string[]>;
  /** The restart goes ahead: the clean stops keep their card and the restart is written. */
  goes(restartId: string, kind: RestartKind): Promise<void>;
  /** Cancelled: marks cleared, the notified sessions told to go on. */
  cancelled(restartId: string): Promise<void>;
  /**
   * While waiting, looked at each tick: a marked session that was waiting for the user and got its
   * answer is working again, and is told to stop too.
   */
  follow?(restartId: string): void;
  /** A deploy took this one over: from now on one still waiting for the user keeps its card. */
  adopted?(restartId: string): void;
  /** A session's name, for a stopped row (no longer in `whatWorks`). */
  nameOf(id: string): string | null;
  /** The proposals waiting for an answer, which the restart would lose. */
  pending?(): PendingAtRestart[];
  publish(v: RestartPrepView): void;
  newId(): string;
  /** At the end of the wait: ask the person (desktop) or go on (server, drain). */
  askAtDeadline: boolean;
  /** How long it waits (default 5 minutes) and, once it asked, how long until it goes on by itself (default 2). */
  maxWaitMs?: number;
  askMarginMs?: number;
  /** How often it looks again (default 1 s). */
  pollMs?: number;
  now?: () => number;
}

/**
 * The prepared restart (spec 5): one piece for every restart asked from the page and for the
 * drain of a deploy. It closes the gate, tells the sessions working to stop at a safe point, waits
 * (each line can be let go; at the end it asks on the desktop, and goes on by itself if nobody
 * answers), writes the restart and runs it. Cancelling opens the gate and tells them to go on.
 */
export class RestartPrep {
  private readonly d: RestartPrepDeps;
  private phase: RestartPhase = 'idle';
  private kind: RestartKind | null = null;
  private restartId: string | null = null;
  private deadline = 0;
  private goesAt = 0;
  private marked: string[] = [];
  private readonly skipped = new Set<string>();
  private readonly seen = new Map<string, RestartRow>();
  private run: (() => Promise<void> | void) | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastView = '';
  private runStarted = false;
  /** Told when this one ends without running (cancelled, stopped, failed): a drain waiting on it goes on. */
  private onAbort: (() => void) | null = null;
  private maxWaitMs = 5 * 60_000;
  private askAtDeadline = true;

  constructor(d: RestartPrepDeps) { this.d = d; }

  private now(): number { return (this.d.now ?? Date.now)(); }

  /** Starts preparing `kind`; `run` is the restart itself. Nothing working: it goes at once. */
  /**
   * `o` for this one: how long it waits, whether it asks at the end, and whether a session waiting for
   * the user is marked to be resumed (not after a deploy: it keeps its card, spec 5).
   */
  async prepare(kind: RestartKind, run: () => Promise<void> | void, o: { maxWaitMs?: number; askAtDeadline?: boolean; markAsking?: boolean; onAbort?: () => void } = {}): Promise<'ok' | 'in-progress'> {
    if (this.phase !== 'idle') return 'in-progress';
    this.onAbort = o.onAbort ?? null;
    this.phase = 'waiting';
    this.kind = kind;
    this.run = run;
    this.restartId = this.d.newId();
    this.skipped.clear();
    this.seen.clear();
    this.d.setClosed(true);
    this.maxWaitMs = o.maxWaitMs ?? this.d.maxWaitMs ?? 5 * 60_000;
    this.askAtDeadline = o.askAtDeadline ?? this.d.askAtDeadline;
    this.deadline = this.now() + this.maxWaitMs;
    this.goesAt = 0;
    const id = this.restartId;
    let marked: string[] = [];
    try {
      marked = await this.d.begin(id, { markAsking: o.markAsking ?? true, kind });
    } catch (e) {
      console.error('restart: preparing failed:', e);
    }
    // Cancelled, restarted now or stopped while the notices went out: that wait is over.
    if (this.restartId !== id || this.phase !== 'waiting') return 'ok';
    this.marked = marked;
    this.publish(true);
    this.timer = setInterval(() => void this.tick(), this.d.pollMs ?? 1000);
    this.timer.unref?.();
    void this.tick();
    return 'ok';
  }

  view(): RestartPrepView {
    return {
      phase: this.phase, kind: this.kind, restartId: this.restartId,
      deadline: this.phase === 'idle' ? null : this.deadline, goesAt: this.phase === 'asking' ? this.goesAt : null,
      rows: this.phase === 'idle' ? [] : this.rows(),
      proposals: this.d.pending?.() ?? [],
    };
  }

  /** The lines of the wait: what still works, and the marked sessions that already stopped. */
  private rows(): RestartRow[] {
    const now = new Map<string, RestartRow>();
    for (const w of this.d.whatWorks()) {
      if (w.kind === 'crons') continue;
      const state: RestartRow['state'] = w.kind === 'asking' ? 'asking' : w.kind === 'tasks' ? 'tasks' : 'working';
      const prev = now.get(w.id);
      // A session working and with tasks is working; one asking is asking.
      if (prev && (prev.state === 'asking' || (prev.state === 'working' && state === 'tasks'))) continue;
      now.set(w.id, { id: w.id, name: w.name, kind: w.kind === 'routine' ? 'routine' : 'session', state, skipped: this.skipped.has(w.id) });
    }
    for (const [id, row] of now) this.seen.set(id, row);
    for (const id of this.marked) if (!this.seen.has(id)) this.seen.set(id, { id, name: this.d.nameOf(id) ?? id, kind: 'session', state: 'stopped', skipped: false });
    return [...this.seen.values()].map((row) => now.get(row.id) ?? { ...row, state: 'stopped', skipped: this.skipped.has(row.id) });
  }

  /** «No esperar» on one line: it no longer holds the restart. False if it is not a line of this wait. */
  skip(id: string): boolean {
    if (this.phase !== 'waiting' && this.phase !== 'asking') return false;
    if (!this.rows().some((r) => r.id === id)) return false;
    this.skipped.add(id);
    this.publish(true);
    void this.tick();
    return true;
  }

  /** The line `id` is part of the wait under way. */
  has(id: string): boolean {
    return (this.phase === 'waiting' || this.phase === 'asking') && this.rows().some((r) => r.id === id);
  }

  /**
   * A deploy arrives while a restart is being prepared (spec 5): this one becomes the deploy's, without
   * asking, ending by `maxWaitMs` at the latest, and its run is the deploy's. False if none is waiting.
   */
  adopt(run: () => Promise<void> | void, maxWaitMs: number, onAbort?: () => void): boolean {
    if (this.phase !== 'waiting' && this.phase !== 'asking') return false;
    this.run = run;
    this.onAbort = onAbort ?? null;
    this.kind = 'drain';
    this.askAtDeadline = false;
    this.phase = 'waiting';
    this.goesAt = 0;
    this.deadline = Math.min(this.deadline, this.now() + maxWaitMs);
    this.d.adopted?.(this.restartId!);
    this.publish(true);
    void this.tick();
    return true;
  }

  /**
   * The restart it ran did not happen after all (an update that failed after it started, spec 5): as
   * a failed run, the gate opens and nothing stays marked.
   */
  async failed(): Promise<boolean> {
    if (this.phase !== 'restarting' || !this.runStarted) return false;
    await this.undoRun(this.restartId!, new Error('it did not restart'));
    return true;
  }

  /** «Esperar más», after it asked: another full wait. */
  waitMore(): boolean {
    if (this.phase !== 'asking') return false;
    this.phase = 'waiting';
    this.deadline = this.now() + this.maxWaitMs;
    this.goesAt = 0;
    this.publish(true);
    return true;
  }

  /** «Reiniciar ya»: what still works is cut (and resumed after, as the others). */
  async restartNow(): Promise<boolean> {
    if (this.phase !== 'waiting' && this.phase !== 'asking') return false;
    await this.go();
    return true;
  }

  /** «Cancelar»: the gate opens and the sessions told to stop are told to go on. */
  async cancel(): Promise<boolean> {
    if (this.phase !== 'waiting' && this.phase !== 'asking') return false;
    const id = this.restartId!;
    this.reset();
    this.d.setClosed(false);
    this.publish(true);
    await this.d.cancelled(id).catch((e: unknown) => console.error('restart: cancelling:', e));
    return true;
  }

  /**
   * Battuta stops (Ctrl+C, `battuta stop`, a signal) in the middle of a wait: it is not this restart
   * going ahead. Nothing is written nor run; the cut turns keep the manual card.
   */
  stop(): void {
    if (this.phase === 'idle') return;
    // Written but not run yet: undone, so the next start does not take it for a restart.
    const undo = this.phase === 'restarting' && !this.runStarted ? this.restartId : null;
    this.reset();
    if (undo) void this.d.cancelled(undo).catch(() => {});
  }

  private reset(): void {
    // Ending here without the restart having run: whoever waited on it is told.
    const abort = this.phase !== 'idle' && !this.runStarted ? this.onAbort : null;
    this.onAbort = null;
    abort?.();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.phase = 'idle';
    this.kind = null;
    this.restartId = null;
    this.run = null;
    this.marked = [];
    this.skipped.clear();
    this.seen.clear();
  }

  private async tick(): Promise<void> {
    if (this.phase !== 'waiting' && this.phase !== 'asking') return;
    this.d.follow?.(this.restartId!);
    const waiting = this.rows().filter((r) => r.state !== 'stopped' && !r.skipped);
    if (!waiting.length) return this.go();
    const now = this.now();
    if (this.phase === 'waiting' && now >= this.deadline) {
      if (!this.askAtDeadline) return this.go();
      // Nobody may be there (the tab closed): it asks, and goes on by itself after a margin.
      this.phase = 'asking';
      this.goesAt = now + (this.d.askMarginMs ?? 2 * 60_000);
      this.publish(true);
      return;
    }
    if (this.phase === 'asking' && now >= this.goesAt) return this.go();
    this.publish(false);
  }

  private async go(): Promise<void> {
    if (this.phase !== 'waiting' && this.phase !== 'asking') return;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.phase = 'restarting';
    this.publish(true);
    const id = this.restartId!;
    const run = this.run!;
    this.runStarted = false;
    try {
      await this.d.goes(id, this.kind!);
      // Stopped meanwhile (Battuta closing): it does not run.
      if (this.restartId !== id) return;
      this.runStarted = true;
      await run();
    } catch (e) {
      await this.undoRun(id, e);
    }
  }

  /** It did not restart: as if cancelled, so nothing stays closed nor marked; a drain waiting on it goes on. */
  private async undoRun(id: string, e: unknown): Promise<void> {
    console.error('restart: could not restart:', e);
    this.runStarted = false;
    this.reset();
    this.d.setClosed(false);
    this.publish(true);
    await this.d.cancelled(id).catch(() => {});
  }

  private publish(force: boolean): void {
    const v = this.view();
    const key = JSON.stringify(v);
    if (!force && key === this.lastView) return;
    this.lastView = key;
    this.d.publish(v);
  }
}
