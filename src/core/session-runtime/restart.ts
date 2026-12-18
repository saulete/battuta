import type { T } from '../../shared/i18n/t.ts';
import type { SessionIo } from './core.ts';
import type { SessionRecord } from '../sessions-file.ts';
import type { ResumeSlots, RestartKind } from '../restart-prep.ts';
import { LAST_TEXT_MAX } from '../session-last-text.ts';
import type { Live } from './live.ts';

/** The prepared restart that went ahead (spec 5): its id, when, and whether it was «Cerrar Battuta». */
export type RestartDone = { id: string; at: number; kind?: 'close' };

/** What the restart uses of the session manager. */
export type RestartIo = Pick<SessionIo, 'd' | 'now' | 'live' | 'stopping' | 'save' | 'publishSummary' | 'writeOut' | 'send'>;

/**
 * A prepared restart of Battuta (spec 5), from its notice to the sessions that go on after it: the
 * marks it leaves on each session's record and what it keeps of its own while it waits.
 */
export class RestartCoordinator {
  private readonly io: RestartIo;
  /** The prepared restart that went ahead (spec 5), until the next start resumes its sessions; sessions.json keeps it. */
  done: RestartDone | null = null;
  /** Who got the notice of the prepared restart under way: told to go on if it is cancelled. */
  private noticed = new Set<string>();
  /** The prepared restart under way (spec 5), while it waits; null otherwise. */
  private preparing: string | null = null;
  /** Whether that restart resumes one waiting for the user (not after a deploy). */
  private markAsking = true;
  /** The prepared restart under way is «Cerrar Battuta»: its notices say a close. */
  private preparingClose = false;
  /**
   * Stopped cleanly by the restart that went ahead in this process: their lost proposals are
   * looked at again at the stop. Not a card of an earlier restart: its proposals are no longer here.
   */
  readonly notedLost = new Set<string>();

  constructor(io: RestartIo) {
    this.io = io;
  }

  /**
   * A prepared restart begins (spec 5; the gate is already closed): each session working now is told,
   * inside its turn, to finish the step, save its work and stop; it, one waiting for the user and one
   * with background or scheduled tasks are marked to be resumed after the restart. A routine's run is
   * neither told nor marked. Returns the ids marked.
   */
  async prepare(restartId: string, o: { markAsking?: boolean; kind?: RestartKind } = {}): Promise<string[]> {
    const marked: string[] = [];
    const notices: Promise<void>[] = [];
    this.noticed.clear();
    this.preparing = restartId;
    this.preparingClose = o.kind === 'close';
    this.markAsking = o.markAsking ?? true;
    for (const l of this.io.live.values()) {
      if (l.record.status !== 'open' || (!l.handle && !l.launching) || l.orphanPid || l.alsoOutside || l.record.origin === 'routine' || l.record.automation) continue;
      const asking = l.pending.size > 0 || l.state === 'requires_action';
      const working = !asking && this.turnUnderWay(l);
      if (!asking && !working && !l.tasks.size && !l.crons.length) continue;
      // After a deploy one still waiting for the user when it goes ahead keeps its card (`restartGoes`):
      // it is marked anyway, so if it is answered meanwhile it is told and resumed as one working.
      l.record.resumeAfterRestart = { id: restartId, ...(asking ? { asking: true as const } : {}) };
      marked.push(l.record.id);
      if (working) notices.push(this.notice(l, restartId));
    }
    await Promise.all(notices);
    if (marked.length) await this.io.save();
    return marked;
  }

  private turnUnderWay(l: Live): boolean {
    return l.state === 'running' || l.state === 'starting' || l.sent || !!l.launching;
  }

  /**
   * The notice, as Battuta's message into the turn under way; none if the turn ended meanwhile (it
   * would start one), nor if that prepared restart is over (cancelled, gone ahead).
   */
  private async notice(l: Live, restartId: string): Promise<void> {
    if (this.noticed.has(l.record.id)) return;
    if (!l.handle && l.launching) await l.launching.catch(() => {});
    const git = await (this.io.d.inGit?.(l.record.cwd) ?? Promise.resolve(false)).catch(() => false);
    if (this.preparing !== restartId || this.noticed.has(l.record.id)) return;
    if (!l.handle || l.pending.size || l.ending || !this.turnUnderWay(l)) return;
    this.noticed.add(l.record.id);
    // A close says so: whoever reads it must understand what happened.
    const notice = this.preparingClose ? (git ? 'engine.closeNoticeGit' : 'engine.closeNotice') : (git ? 'engine.restartNoticeGit' : 'engine.restartNotice');
    this.io.writeOut(l, l.handle, this.io.d.t(notice), undefined, true);
  }

  /** A deploy took the prepared restart over (spec 5): one still waiting for the user when it goes keeps its card. */
  adopted(restartId: string): void {
    if (this.preparing === restartId) { this.markAsking = false; this.preparingClose = false; }
  }

  /**
   * While a prepared restart waits (spec 5): a marked session that was waiting for the user and got
   * its answer is working again, so it is told to stop too, and is no longer one that must ask again.
   */
  follow(restartId: string): void {
    if (this.preparing !== restartId) return;
    for (const l of this.io.live.values()) {
      const mark = l.record.resumeAfterRestart;
      if (mark?.id !== restartId || !mark.asking || l.pending.size || l.state === 'requires_action') continue;
      l.record.resumeAfterRestart = { id: restartId };
      void this.io.save();
      if (this.turnUnderWay(l)) void this.notice(l, restartId);
    }
  }

  /**
   * The prepared restart goes ahead (spec 5): a marked session that stopped cleanly keeps a «Detenida
   * por el reinicio · Seguir» card; what the user left «Al acabar» in a marked one is tagged to go
   * after its resumed turn; and the restart is written with its time, so the next start resumes the
   * marked ones if it is recent enough. What is still working is cut by `shutdown`, as always.
   * Battuta already stopping (Ctrl+C) is not this restart: nothing is written.
   */
  async goes(restartId: string, kind?: RestartKind): Promise<void> {
    if (this.io.stopping() || this.preparing !== restartId) return;
    this.preparing = null;
    for (const l of this.io.live.values()) {
      const mark = l.record.resumeAfterRestart;
      if (mark?.id !== restartId) continue;
      if (l.record.status !== 'open') { delete l.record.resumeAfterRestart; continue; }
      // Whether it must ask again is how it is now: an answer may have come during the wait.
      if (l.pending.size && !this.markAsking) { delete l.record.resumeAfterRestart; continue; }
      l.record.resumeAfterRestart = { id: restartId, ...(l.pending.size ? { asking: true as const } : {}) };
      for (const q of l.queue) if (!q.held && !q.from) q.afterResume = true;
      // Stopped by a close: its card and the message when it goes on say a close, not a restart.
      if (kind === 'close') l.record.stoppedBy = 'close'; else delete l.record.stoppedBy;
      if (inFlightOf(l)) { noteLost(l, this.io.d.lostProposalsOf?.(l.record.id) ?? []); continue; }
      clearCut(l);
      l.record.interruptedByRestart = true;
      l.record.stoppedForRestart = true;
      noteLost(l, this.io.d.lostProposalsOf?.(l.record.id) ?? []);
      this.notedLost.add(l.record.id);
    }
    this.done = { id: restartId, at: this.io.now(), ...(kind === 'close' ? { kind } : {}) };
    await this.io.save();
  }

  /**
   * The prepared restart is cancelled, or did not restart (spec 5; the gate is open again): the marks,
   * the cards and the tags it put go, and each open session that got the notice is told to go on, now
   * or when its turn ends.
   */
  async cancel(restartId: string): Promise<void> {
    if (this.preparing === restartId) this.preparing = null;
    this.notedLost.clear();
    for (const l of this.io.live.values()) {
      if (l.record.resumeAfterRestart?.id !== restartId) continue;
      delete l.record.resumeAfterRestart;
      delete l.record.stoppedBy;
      if (l.record.stoppedForRestart) clearCut(l);
      // Noted when it went ahead: it did not restart after all, nothing was lost.
      delete l.record.lostProposals;
      for (const q of l.queue) delete q.afterResume;
    }
    if (this.done?.id === restartId) this.done = null;
    // Battuta stopping meanwhile: nobody is told to go on now (it would queue past the stop).
    const told = this.io.stopping() ? [] : [...this.noticed].filter((id) => this.io.live.get(id)?.record.status === 'open');
    this.noticed.clear();
    await this.io.save();
    const cancelled = this.preparingClose ? 'engine.closeCancelled' : 'engine.restartCancelled';
    await Promise.all(told.map((id) => this.io.send(id, this.io.d.t(cancelled), 'after', undefined, { battuta: true }).catch(() => {})));
  }

  /**
   * After «Cerrar Battuta» nothing goes on by itself at start: the person says so the first
   * time they look. Null if the last one was not a close; else when it was and the sessions that
   * `resumeAfterRestart` would take (the same rule, at most `max`), the order aside: one whose card
   * is gone («Seguir», a message of the person) is no longer counted.
   */
  afterClose(max: number): { at: number; ids: string[] } | null {
    const done = this.done;
    if (done?.kind !== 'close') return null;
    const ids = [...this.io.live.values()]
      .filter((l) => l.record.resumeAfterRestart?.id === done.id && l.record.status === 'open' && l.record.interruptedByRestart && !l.orphanPid && !l.alsoOutside)
      .slice(0, Math.max(0, max))
      .map((l) => l.record.id);
    return { at: done.at, ids };
  }

  /**
   * At start (spec 5): the sessions a prepared restart marked go on by themselves, if that restart is
   * the one written and is younger than `maxAgeMs`. At most `max`, those that answer to another before
   * their coordinators, started through the shared `slots`. Every mark is cleared and saved before
   * anything is sent, so a start that fails never resumes again; the card stays until the message
   * goes. One whose card is gone meanwhile («Seguir», dismissed) or that was closed is left alone.
   * Behind the resumed turn go what other sessions sent and what the user left «Al acabar» before this
   * restart (not what an earlier restart held: that waits for the user). Returns those that went on.
   */
  async resume(o: { maxAgeMs: number; max: number; slots: ResumeSlots; owner?: string; afterClear?: () => Promise<void> }): Promise<{ resumed: string[] }> {
    const done = this.done;
    const marked = [...this.io.live.values()].filter((l) => l.record.resumeAfterRestart);
    if (!done && !marked.length) return { resumed: [] };
    const fresh = !!done && this.io.now() - done.at <= o.maxAgeMs;
    const depth = (l: Live) => {
      let n = 0;
      const seen = new Set<string>();
      for (let at = l.record.parentId; at && !seen.has(at); at = this.io.live.get(at)?.record.parentId) { seen.add(at); n++; }
      return n;
    };
    // The text is chosen now, with the card as it is: «Seguir» pressed meanwhile clears it.
    const chosen = (fresh ? marked : [])
      .filter((l) => !l.record.automation && l.record.resumeAfterRestart!.id === done!.id && l.record.status === 'open' && !l.orphanPid && !l.alsoOutside)
      .map((l, i) => ({ l, i, d: depth(l), text: l.record.resumeAfterRestart!.asking ? withLost(l.record, this.io.d.t, this.io.d.t(l.record.stoppedBy === 'close' ? 'engine.resumeAskingClose' : 'engine.resumeAsking')) : resumeText(l.record, this.io.d.t) }))
      .sort((a, b) => b.d - a.d || a.i - b.i)
      .slice(0, Math.max(0, o.max));
    for (const l of marked) delete l.record.resumeAfterRestart;
    // Not going on now and without a card whose «Seguir» would say it: what it lost is not kept.
    for (const l of marked) if (!chosen.some((c) => c.l === l) && !l.record.interruptedByRestart) delete l.record.lostProposals;
    // What the user left goes by itself only behind a turn resumed now; anywhere else it waits for them.
    const going = new Set(chosen.map((c) => c.l));
    for (const l of this.io.live.values()) if (!going.has(l)) for (const q of l.queue) delete q.afterResume;
    this.done = null;
    await this.io.save();
    await o.afterClear?.();
    const resumed: string[] = [];
    await o.slots.run(o.owner ?? this.io.d.home, chosen.map(({ l, text }) => async () => {
      if (l.record.status !== 'open' || !l.record.interruptedByRestart || l.orphanPid || l.alsoOutside) {
        for (const q of l.queue) delete q.afterResume;
        if (!l.record.interruptedByRestart) delete l.record.lostProposals;
        void this.io.save();
        return;
      }
      // Waiting behind the resumed turn: what other sessions sent, and what the user left before it.
      const behind = l.queue.filter((q) => q.held && q.heldBy === 'restart' && (q.from || q.afterResume));
      for (const q of behind) { q.held = false; delete q.heldBy; delete q.afterResume; }
      try {
        await this.io.send(l.record.id, text, 'now', undefined, { battuta: true });
        resumed.push(l.record.id);
      } catch {
        for (const q of behind) if (l.queue.includes(q) && !q.held) { q.held = true; q.heldBy = 'restart'; if (!q.from) q.afterResume = true; }
      }
      void this.io.save();
      this.io.publishSummary(l);
    }));
    return { resumed };
  }
}

/** What a stop would cut now: the turn, background tasks, its own scheduled tasks; null if nothing. */
export function inFlightOf(l: Live): NonNullable<SessionRecord['inFlight']> | null {
  if (!l.handle) return null;
  // Battuta's own summary is no turn of the person's: a restart never takes it for cut (spec 6).
  const turn = l.contextHold?.phase !== 'summarising' && (l.state === 'running' || l.state === 'requires_action' || l.state === 'starting' || l.pending.size > 0);
  const tasks = [...l.tasks.values()].map((t) => t.description);
  const crons = l.crons.map((c) => ({ prompt: c.prompt, schedule: c.schedule }));
  if (!turn && !tasks.length && !crons.length) return null;
  // From the end, without copying the chat: this runs on every event of a turn.
  let text: string | undefined;
  for (let i = l.items.length - 1; turn && i >= 0; i--) {
    const it = l.items[i]!;
    if (it.kind === 'user' && it.origin === 'human') { text = it.text.slice(0, LAST_TEXT_MAX); break; }
  }
  return { turn, ...(text !== undefined ? { text } : {}), tasks, crons };
}
export function markCut(l: Live, f: NonNullable<SessionRecord['inFlight']>): void {
  l.record.interruptedByRestart = true;
  delete l.record.cutBy;
  delete l.record.stoppedForRestart;
  if (f.turn && f.text !== undefined) l.record.interruptedText = f.text;
  else delete l.record.interruptedText;
  if (f.tasks.length) l.record.cutTasks = f.tasks; else delete l.record.cutTasks;
  if (f.crons.length) l.record.cutCrons = f.crons; else delete l.record.cutCrons;
}
export function clearCut(l: Live): void {
  delete l.record.interruptedByRestart;
  delete l.record.stoppedBy;
  delete l.record.cutBy;
  delete l.record.stoppedForRestart;
  delete l.record.interruptedText;
  delete l.record.cutTasks;
  delete l.record.cutCrons;
  delete l.record.lostProposals;
}
/** What this session proposed and the restart loses, kept with its mark until the message says it. */
export function noteLost(l: Live, proposals: readonly string[]): void {
  const names = proposals.slice(0, 50).map((n) => n.slice(0, 300));
  if (names.length) l.record.lostProposals = names;
  else delete l.record.lostProposals;
}
/** The message that resumes it, with what it proposed and the restart lost: the same turn, none more. */
export function withLost(r: SessionRecord, t: T, text: string): string {
  const lost = r.lostProposals ?? [];
  if (!lost.length) return text;
  const list = lost.map((n) => `«${n}»`).join(', ');
  return `${text}\n\n${t(lost.length === 1 ? 'engine.lostProposalsOne' : 'engine.lostProposalsMany', { list })}`;
}
export function resumeText(r: SessionRecord, t: T): string {
  const what = [
    ...(r.interruptedText !== undefined ? [r.interruptedText ? t('engine.cutTurn', { text: r.interruptedText.slice(0, 2000) }) : t('engine.cutTurnNoText')] : []),
    ...(r.cutTasks ?? []).map((d) => t('engine.cutTask', { description: d })),
    ...(r.cutCrons ?? []).map((c) => t('engine.cutCron', { prompt: c.prompt, schedule: c.schedule })),
  ];
  // Stopped at a safe point by a prepared restart (spec 5): nothing was cut; it may have finished.
  const closed = r.stoppedBy === 'close';
  if (r.stoppedForRestart) return withLost(r, t, t(closed ? 'engine.resumeAfterClosePrepared' : 'engine.resumeAfterPrepared'));
  return withLost(r, t, t(r.cutBy === 'bypass-off' ? 'engine.resumeAfterBypassOff' : closed ? 'engine.resumeAfterClose' : 'engine.resumeAfterRestart', { what: (what.length ? what : [t('engine.cutTurnNoText')]).join('\n') }));
}
