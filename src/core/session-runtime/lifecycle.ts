/**
 * A session's life in Battuta (spec 5 and 6): reopening, archiving and undoing it, removing it to the
 * trash and bringing it back, and Battuta's «go on» after a cut turn («Seguir») or a failed one
 * («Reintentar»), sent once. `ending` runs a close or an archive as one step; the marks `ending` and
 * `removing` keep their contract here.
 */
import { ASSISTANT_NAMES } from '../../shared/assistants.ts';
import { SessionRecordSchema } from '../sessions-file.ts';
import { mapLimit } from '../passes.ts';
import { blank, inFlight, type SessionIo } from './core.ts';
import { SessionError } from './deps.ts';
import type { Live } from './live.ts';
import { keepParentIfValid, type ParentIo } from './parent.ts';
import { clearCut, resumeText } from './restart.ts';
import type { SessionProcess } from './process.ts';

/** How long «Borrar» of an open session waits for its process to end; past it, it stays closed. */
const DELETE_WAIT_MS = 30_000;

/** `trial`: a draft's trial (removeTrial). `close`: an open one is closed first, waiting up to `waitMs`. */
export interface RemoveOptions { trial?: boolean; close?: boolean; waitMs?: number }

/** What a session's life uses of the session manager. */
export type LifecycleIo = ParentIo & Pick<SessionIo, 'now' | 'seen' | 'save' | 'saveSeen' | 'apply' | 'afterEnding' | 'ending' | 'checkOrphans' | 'orphans' | 'reopen' | 'ensureHandle' | 'refusedStart'>;

/**
 * Runs a close or an archive as one step: `ending` is set before any wait, so whatever
 * comes meanwhile waits for it (after one already under way, if any).
 */
export async function ending(l: Live, body: () => Promise<void>): Promise<void> {
  const before = l.ending;
  let done!: () => void;
  const mine = new Promise<void>((r) => { done = r; });
  l.ending = mine;
  try {
    await before;
    await body();
  } finally {
    if (l.ending === mine) l.ending = null;
    done();
  }
}

/** The session once any close or archive of it has ended; it may have been deleted meanwhile. */
export async function afterEnding(io: Pick<SessionIo, 'get'>, id: string): Promise<Live> {
  let l = io.get(id);
  while (l.ending) {
    await l.ending;
    l = io.get(id);
  }
  return l;
}

/** Why a start was refused before it was tried, in the chat's words. */
export function refusedStart(io: Pick<SessionIo, 'd'>, l: Live, code: string): string {
  if (code === 'assistant-unavailable') return io.d.t(io.d.assistantOffWhere?.(l.record.assistant) === 'server' ? 'engine.assistantOffServer' : 'engine.assistantOffHere', { assistant: ASSISTANT_NAMES[l.record.assistant] ?? l.record.assistant });
  if (code === 'stopping' || code === 'released' || code === 'orphan') return io.d.t(`engine.retryRefused.${code}` as never);
  return io.d.t('engine.retryRefused.other' as never, { code });
}

export class SessionLifecycle {
  private readonly io: LifecycleIo;
  /** The process of each session: archiving an open one closes it. */
  private readonly process: SessionProcess;

  constructor(io: LifecycleIo, process: SessionProcess) {
    this.io = io;
    this.process = process;
  }

  /** Retomar: open again; the process starts when it is written to. Refused while an orphan runs. */
  async reopen(id: string): Promise<void> {
    const l = await this.io.afterEnding(id);
    if (l.record.status === 'open') return;
    await this.io.checkOrphans();
    l.record.status = 'open';
    delete l.record.closedAt;
    delete l.record.archivedAt;
    delete l.record.statusBeforeArchive;
    if (l.state === 'closed') l.state = l.orphanPid ? 'orphan' : 'dormant';
    // Open again: its worktree, if the close sent it to the trash, comes out. A failure is said:
    // the session comes back anyway, but its worktree may not.
    await this.io.d.onStart?.(l.record.cwd, l.record.projectPath).catch((e: unknown) => {
      console.error(`after start: the worktree of ${l.record.id} did not come back: ${e instanceof Error ? e.message : String(e)}`);
    });
    await this.io.touch(l);
  }

  /** Archivar = close and hide now; Deshacer puts back what it was. */
  async archive(id: string): Promise<void> {
    const l = this.io.get(id);
    // Held for the whole of it: nothing resumes it between the close and «archived».
    await this.io.ending(l, async () => {
      const before = l.record.status === 'archived' ? l.record.statusBeforeArchive ?? 'closed' : l.record.status;
      if (l.record.status === 'open') await this.process.closeNow(l);
      l.record.status = 'archived';
      l.record.statusBeforeArchive = before;
      l.record.archivedAt = this.io.now();
      await this.io.touch(l);
    });
  }

  /**
   * «Vuelve sola con actividad nueva» (spec 6): an archived session whose transcript moved after it
   * was archived (resumed in the IDE, a message from elsewhere) comes back out of «Archivadas».
   */
  async wakeArchived(mtimeOf: (id: string) => Promise<number | null>): Promise<string[]> {
    const woke: string[] = [];
    const archived = [...this.io.live.values()].filter((l) => l.record.status === 'archived' && !!l.record.archivedAt && this.io.assistants.claudeFiles(l));
    // A slow transcript does not hold up the others: they are looked at a few at a time.
    const seen = await mapLimit(archived, 8, async (l) => ({ id: l.record.id, at: l.record.archivedAt!, m: await mtimeOf(l.record.id).catch(() => null) }));
    for (const { id, at, m } of seen) {
      // A few seconds of slack: archiving itself may touch the file.
      if (m !== null && m > at + 5_000) { await this.unarchive(id); woke.push(id); }
    }
    return woke;
  }

  async unarchive(id: string): Promise<void> {
    const l = await this.io.afterEnding(id);
    if (l.record.status !== 'archived') return;
    const before = l.record.statusBeforeArchive ?? 'closed';
    l.record.status = 'closed';
    delete l.record.archivedAt;
    delete l.record.statusBeforeArchive;
    if (before === 'open') await this.io.reopen(id);
    else await this.io.touch(l);
  }

  /**
   * A draft's trial let go (spec 6): removed as «Borrar» does, with one difference. Without Claude
   * Code's session registry folder (an install with only OpenCode, a fresh container) a normal session
   * is refused, since nothing can prove it is not running outside; a trial cannot be: Battuta started
   * it hidden and never hands it out. So a trial session (its `automation` mark), closed and with no
   * process of this Battuta's, is removed without that folder. Any other session, or any doubt: refused.
   */
  async removeTrial(id: string, o: { waitMs?: number } = {}): Promise<void> {
    const l = this.io.get(id);
    if (!l.record.automation) throw new SessionError('not-a-trial');
    // `waitMs`: just closed, its process may still be ending; waited for that long (never an open one).
    // Past it, remove() refuses it as still running, and it stays.
    if (o.waitMs && l.record.status !== 'open') {
      const until = Date.now() + o.waitMs;
      while ((l.handle || l.launching || l.closing || l.ending) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    }
    await this.remove(id, { trial: true });
  }

  /**
   * Borrar: the whole session to the trash for 7 days. Only closed or archived ones, unless `close`
   * asks to close an open one first (`closeAndRemove`).
   */
  async remove(id: string, o: RemoveOptions = {}): Promise<void> {
    const l = this.io.get(id);
    // Also one closed a moment ago, its process still ending: waited for instead of refused.
    if (o.close && (l.record.status === 'open' || l.closing || l.ending || this.deleting.has(id))) return this.closeAndRemove(l, o.waitMs);
    await this.removing(l, o.trial === true, async () => {
      if (this.io.d.trash) await this.io.d.trash.move(id, l.record, this.io.d.draftOf?.(id));
      // Battuta's record of its chat goes now, not to the trash; the assistant keeps its own copy.
      if (!this.io.assistants.claudeFiles(l)) await this.io.d.chatLog?.remove(id).catch(() => {});
    });
    await this.forget(id, false);
  }

  /** The open sessions being closed to be deleted: a second «Borrar» of one is the same one. */
  private readonly deleting = new Map<string, Promise<void>>();

  /**
   * Borrar an open one, in one operation: closed by the usual way (its worktree rule, its queue back
   * to its draft), then moved to the trash by the same `remove`, with its checks, once its process is
   * really gone. What would refuse it is looked at before closing. If it cannot be deleted in the end
   * it stays closed, and the refusal says so (`closed`): the person asked for one thing and got half.
   */
  private closeAndRemove(l: Live, waitMs = DELETE_WAIT_MS): Promise<void> {
    const id = l.record.id;
    const going = this.deleting.get(id);
    if (going) return going;
    const mine = this.closeThenRemove(l, waitMs).finally(() => { this.deleting.delete(id); });
    this.deleting.set(id, mine);
    return mine;
  }

  private async closeThenRemove(l: Live, waitMs: number): Promise<void> {
    const id = l.record.id;
    if (l.orphanPid || l.alsoOutside) throw new SessionError('still-running');
    if (await this.noRegistry()) throw new SessionError('unknown');
    await this.io.orphans.liveElsewhere(id, true).catch(() => { throw new SessionError('unknown'); });
    // A real clock: the sessions' own (`now`) may stand still in a test.
    const until = Date.now() + waitMs;
    // Not waited for here: its process may never end, and the close goes on by itself past the limit.
    // One already closed or closing: closeNow leaves it as it is.
    void this.io.ending(l, () => this.process.closeNow(l)).catch((e: unknown) => console.error(`delete: the close of ${id}:`, e));
    for (;;) {
      // Gone meanwhile (one that only waited for its first message, deleted from another tab): done.
      if (this.io.live.get(id) !== l) return;
      try {
        await this.remove(id);
        return;
      } catch (e) {
        if (!(e instanceof SessionError)) throw e;
        if (this.io.live.get(id) !== l) return;
        // Still ending, or its process still in the registry for a moment.
        const waits = e.code === 'still-running' || (e.code === 'still-open' && !!l.ending);
        if (!waits || Date.now() >= until) throw l.record.status === 'open' ? e : new SessionError(e.code, { ...e.extra, closed: true });
      }
      await new Promise<void>((r) => { setTimeout(r, 50); });
    }
  }

  /**
   * Borrar de verdad (a project erased for good by its app): the same checks as «Borrar», but nothing goes
   * to the trash: the assistant's own conversation (each where it keeps it, `eraseConversation`)
   * and Battuta's record of its chat are erased now. What could not be erased is answered; the
   * session is gone from Battuta either way.
   */
  async erase(id: string): Promise<string[]> {
    const l = this.io.get(id);
    const left: string[] = [];
    await this.removing(l, false, async () => {
      if (!this.io.d.eraseConversation) left.push('battuta:conversation');
      else left.push(...await this.io.d.eraseConversation(l.record));
      await this.io.d.chatLog?.remove(id).catch(() => { left.push('battuta:chat'); });
    });
    await this.forget(id, true);
    return left;
  }

  /** What «Borrar» and «Borrar de verdad» check before anything goes, and the mark while they run. */
  private async removing(l: Live, trial: boolean, run: () => Promise<void>): Promise<void> {
    if (l.record.status === 'open') throw new SessionError('still-open');
    // A process still writing to it would recreate the transcript.
    // A second «Borrar» while the first one runs: refused, never two trash entries.
    if (l.handle || l.launching || l.closing || l.ending || l.orphanPid || l.removing) throw new SessionError('still-running');
    // Marked before anything is awaited, and its draft read after the move:
    // a save that comes meanwhile is refused instead of accepted and then wiped with the session.
    l.removing = true;
    try {
      // «Could not read» the registry is not «no process», and neither is «no registry
      // folder»: refused, as for one of outside (5.7). A trial of a draft is the one exception, and only
      // when there is no registry folder at all: Battuta started it hidden and never hands it out, so
      // with no registry nothing outside can be running it (removeTrial).
      const noRegistry = await this.noRegistry();
      const trialWithoutRegistry = trial && !!l.record.automation && noRegistry;
      if (noRegistry && !trialWithoutRegistry) throw new SessionError('unknown');
      const other = trialWithoutRegistry ? null : await this.io.orphans.liveElsewhere(l.record.id, true).catch(() => { throw new SessionError('unknown'); });
      if (other) throw new SessionError('still-running');
      await run();
    } finally {
      l.removing = false;
    }
  }

  /** There is no folder where Claude Code lists its processes, or it cannot be looked at. */
  private async noRegistry(): Promise<boolean> {
    return !!this.io.d.registry && !!this.io.d.registryPresent && !(await this.io.d.registryPresent().catch(() => false));
  }

  /** The session gone from Battuta's lists, and everyone told (`erased`: nothing of it was kept). */
  private async forget(id: string, erased: boolean): Promise<void> {
    this.io.live.delete(id);
    this.io.seen.delete(id);
    await this.io.save();
    await this.io.saveSeen();
    this.io.d.onRemoved?.(id, erased);
    this.io.d.publish('session-removed', erased ? { id, erased } : { id });
  }

  /** Whether a record kept in the trash can come back: one this version reads. */
  restorable(raw: unknown): boolean {
    return SessionRecordSchema.safeParse(raw).success;
  }

  /** Brings back a session restored from the trash. */
  async restoreRecord(raw: unknown): Promise<string | null> {
    const ok = SessionRecordSchema.safeParse(raw);
    if (!ok.success) return null;
    const record = { ...ok.data, status: 'closed' as const, closedAt: ok.data.closedAt ?? this.io.now() };
    // Back from the trash it is a normal session: a trial's mark goes, and the link that named it
    // stops pointing here (or the next start would hide it again).
    delete record.automation;
    keepParentIfValid(this.io, record);
    this.io.live.set(record.id, blank(record, 'closed', record.updatedAt));
    await this.io.touch(this.io.live.get(record.id)!);
    return record.id;
  }

  /**
   * «Parada · Seguir»: tells the session what the restart cut and asks it to go
   * on where it left off (resending the message could repeat what was already done); or just drop
   * the card.
   */
  async resendInterrupted(id: string, send: boolean): Promise<void> {
    const l = this.io.get(id);
    if (send) {
      const r = l.record;
      await this.goOnOnce(l, resumeText(r, this.io.d.t), 'now', () => {
        if (!r.interruptedByRestart) return null;
        const cut = { interruptedText: r.interruptedText, cutTasks: r.cutTasks, cutCrons: r.cutCrons, cutBy: r.cutBy, stoppedForRestart: r.stoppedForRestart, lostProposals: r.lostProposals };
        clearCut(l);
        return () => {
          if (r.interruptedByRestart) return;
          r.interruptedByRestart = true;
          for (const [k, v] of Object.entries(cut)) if (v !== undefined) (r as Record<string, unknown>)[k] = v;
        };
      }).catch((e: unknown) => {
        // The person wrote first: that message already goes on from the cut, nothing more to send.
        if (!(e instanceof SessionError && e.code === 'overtaken')) throw e;
      });
    }
    clearCut(l);
    if (!send) this.io.seen.set(id, this.io.now());
    await this.io.saveSeen();
    await this.io.touch(l);
  }

  /**
   * «Reintentar» (spec 5): after a failed start, the session opens and starts again (a start that
   * fails again is said in the chat, as any); after a failed turn, Battuta asks it once to go on where
   * it left off, as «Seguir» does after a restart (resending the person's message could repeat what
   * was already done). With nothing failed (a later turn went well, another click already retried),
   * nothing is sent.
   */
  async retryTurn(id: string): Promise<void> {
    const l = await this.io.afterEnding(id);
    const r = l.record;
    // A failed turn (not a denial): the session goes on where it left off, reopened first if it closed since.
    const failedTurn = () => l.lastTurnOk === false && !r.lastTurnDenied;
    if (r.status !== 'open') {
      const turn = failedTurn();
      await this.io.reopen(id);
      if (!turn) {
        // A failed start: it starts again. One refused before it is tried (the assistant turned off,
        // Battuta stopping, the session let go) is said in the chat with its reason, and to the click;
        // one that fails while starting is said by the start itself.
        await this.io.ensureHandle(l, true).catch((e: unknown) => {
          if (!(e instanceof SessionError) || e.code === 'closed') return;
          this.io.apply(l, { type: 'error', message: this.io.refusedStart(l, e.code) });
          throw e;
        });
        return;
      }
    }
    const sent = await this.goOnOnce(l, this.io.d.t('engine.retryAfterError'), 'after', () => {
      if (!failedTurn() || inFlight(l)) return null;
      l.lastTurnOk = null;
      delete r.lastTurnOk;
      return () => {
        if (l.lastTurnOk !== null) return;
        l.lastTurnOk = false;
        r.lastTurnOk = false;
      };
    }, { battuta: true });
    if (!sent) throw new SessionError('nothing-to-retry');
  }

  /**
   * Battuta's «go on», sent once: `claim` takes the card before any wait, so a second click or another
   * tab finds nothing to take and sends nothing (false); it gives back how to put the card back, used
   * when the send fails. Right before it is written, it looks again: another turn begun since the
   * click (the person wrote, a queued message went) means it is not sent at all (SessionError
   * «overtaken»), and the card stays taken, as that turn answers for it.
   */
  private async goOnOnce(l: Live, text: string, mode: 'now' | 'after', claim: () => (() => void) | null, opts: { battuta?: boolean } = {}): Promise<boolean> {
    const putBack = claim();
    if (!putBack) return false;
    const begun = l.begun ?? 0;
    const quiet = () => (l.begun ?? 0) === begun && !l.pending.size;
    await this.io.touch(l);
    try {
      await this.io.send(l.record.id, text, mode, undefined, { ...opts, onlyIf: quiet });
    } catch (e) {
      if (e instanceof SessionError && e.code === 'overtaken') throw e;
      putBack();
      await this.io.touch(l);
      throw e;
    }
    return true;
  }
}
