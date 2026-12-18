/**
 * Seen and «Para luego» (spec 6): when each chat was last looked at, and the quiet sessions left
 * without an answer that wait in Te toca's «Para luego» (once «Vistas sin contestar»). The data lives
 * in seen.json (persist.ts) and is read through `SessionIo`; only this run's last messages of the
 * person stay here.
 */
import type { SessionIo } from './core.ts';
import type { Live } from './live.ts';

/** What seen and «Para luego» use of the session manager. */
export type SeenIo = Pick<SessionIo, 'now' | 'live' | 'seen' | 'unanswered' | 'get' | 'saveSeen' | 'publishSummary'>;

export class SeenLists {
  private readonly io: SeenIo;
  /** When the person last wrote in each session (this run), so a Deshacer never brings back one answered. */
  private userSentAt = new Map<string, number>();

  constructor(io: SeenIo) {
    this.io = io;
  }

  /**
   * The chat was looked at. `left`: the person left a chat that was in Te toca without writing, so
   * it goes to «Vistas sin contestar» if Claude spoke last and nothing else waits.
   * Without it («Listo»), it is done: out of that list too. Returns what both were, for Deshacer.
   */
  async markSeen(id: string, o: { left?: boolean } = {}): Promise<{ before: number | null; unanswered: number | null }> {
    const l = this.io.get(id);
    const before = this.io.seen.get(id) ?? null;
    const unanswered = this.io.unanswered.get(id) ?? null;
    this.io.seen.set(id, this.io.now());
    if (!o.left) this.io.unanswered.delete(id);
    else if (this.canWaitUnanswered(l) && !this.io.unanswered.has(id)) this.io.unanswered.set(id, this.io.now());
    await this.io.saveSeen();
    this.io.publishSummary(l);
    return { before, unanswered };
  }

  async restoreSeen(id: string, before: number | null, unanswered?: number | null): Promise<void> {
    const l = this.io.get(id);
    if (before === null) this.io.seen.delete(id);
    else this.io.seen.set(id, before);
    if (unanswered !== undefined) {
      if (unanswered === null) this.io.unanswered.delete(id);
      else if ((this.userSentAt.get(id) ?? 0) < unanswered) this.io.unanswered.set(id, unanswered);
    }
    await this.io.saveSeen();
    this.io.publishSummary(l);
  }

  /**
   * Open, quiet, nothing asked, and a turn that ended well: what can wait in Te toca's «Para luego». A
   * failed or cut turn waits in «Te esperan» and is never set aside.
   */
  private canWaitUnanswered(l: Live): boolean {
    return l.record.status === 'open' && !l.pending.size && (l.state === 'idle' || l.state === 'dormant') && !!l.record.lastTurnAt && !l.record.interruptedByRestart && l.lastTurnOk !== false;
  }

  /**
   * The person wrote in it from its box, and the message was taken: answered, so out of
   * «Vistas sin contestar». Not Battuta's own messages (a scheduled one, «Pedir que lo junte»), nor
   * another session's.
   */
  answered(id: string): void {
    this.userSentAt.set(id, this.io.now());
    if (!this.io.unanswered.delete(id)) return;
    void this.io.saveSeen();
    const l = this.io.live.get(id);
    if (l) this.io.publishSummary(l);
  }

  /** «Listo» on one of «Vistas sin contestar»: out of it; what it was, for Deshacer. */
  async unansweredDone(id: string): Promise<number | null> {
    const l = this.io.get(id);
    const before = this.io.unanswered.get(id) ?? null;
    if (before === null) return null;
    this.io.unanswered.delete(id);
    await this.io.saveSeen();
    this.io.publishSummary(l);
    return before;
  }

  /** «Listo todas»: every one out at once; what they were, for Deshacer. */
  async unansweredDoneAll(): Promise<Record<string, number>> {
    // Only what the list shows: one hidden now (stopped again, working) keeps its place.
    const was = Object.fromEntries([...this.io.unanswered].filter(([id]) => { const l = this.io.live.get(id); return !!l && this.unansweredSince(l, this.isUnseen(l)) !== null; }));
    for (const id of Object.keys(was)) this.io.unanswered.delete(id);
    await this.io.saveSeen();
    for (const id of Object.keys(was)) this.io.publishSummary(this.io.live.get(id)!);
    return was;
  }

  /** Deshacer of «Listo» or «Listo todas»: back as they were, for the sessions still here. */
  async unansweredRestore(entries: Record<string, number>): Promise<void> {
    // Not one written in since it came in: that one was answered meanwhile.
    const back = Object.entries(entries).filter(([id, at]) => this.io.live.has(id) && (this.userSentAt.get(id) ?? 0) < at);
    for (const [id, at] of back) this.io.unanswered.set(id, at);
    await this.io.saveSeen();
    for (const [id] of back) this.io.publishSummary(this.io.live.get(id)!);
  }

  /** Since when it is in «Para luego», or null: open, quiet and not stopped again. Nothing takes it out by time. */
  unansweredSince(l: Live, unseen: boolean): number | null {
    const at = this.io.unanswered.get(l.record.id);
    if (at === undefined || unseen || !this.canWaitUnanswered(l)) return null;
    return at;
  }

  isUnseen(l: Live): boolean {
    return l.record.status === 'open' && !l.pending.size && (l.state === 'idle' || l.state === 'dormant') && !!l.record.lastTurnAt && l.record.lastTurnAt > (this.io.seen.get(l.record.id) ?? 0);
  }
}
