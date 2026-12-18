/**
 * Sessions whose conversation another process runs (spec 5): «Acabando fuera de Battuta» (an
 * orphan) and «Abierta también fuera de Battuta» (followed from its transcript), ending that
 * process, hibernating idle ones and putting one to sleep to make room for another under the cap.
 */
import { setLastText } from '../session-last-text.ts';
import { inFlight, type SessionIo } from './core.ts';
import { SessionError, type RegistryView } from './deps.ts';
import type { Live } from './live.ts';
import { newFromOutside } from './outside.ts';
import { unholdOutside, wakeQueue, type QueueIo } from './queue.ts';

/** A session used this recently is not put to sleep to make room for another. */
const ROOM_MIN_IDLE_MS = 30_000;

/** What orphans, following outside, hibernating and making room use of the session manager. */
export type OrphansIo = QueueIo & Pick<SessionIo, 'd' | 'now' | 'live' | 'get' | 'assistants' | 'apply' | 'touch' | 'publishSummary' | 'historyItems' | 'relaunchIfQuiet' | 'detach' | 'checkOrphans'>;

export class OrphanWatch {
  private readonly io: OrphansIo;

  constructor(io: OrphansIo) {
    this.io = io;
  }

  /**
   * «Acabando fuera de Battuta» (spec 5): a Battuta session whose conversation still has a live
   * process that is not ours. While it lasts, nothing is resumed (one conversation, one process).
   */
  private orphanCheck: Promise<boolean> | null = null;
  private orphanNext: Promise<boolean> | null = null;
  checkOrphans(given?: RegistryView[]): Promise<boolean> {
    // One reading at a time: a slow old reading never lands after a newer one. A call made while
    // one runs gets a fresh reading after it, never the older one (a flaky test showed it).
    if (!this.orphanCheck) {
      this.orphanCheck = this.readOrphans(given).finally(() => { this.orphanCheck = null; });
      return this.orphanCheck;
    }
    this.orphanNext ??= this.orphanCheck.catch(() => false).then(() => { this.orphanNext = null; return this.io.checkOrphans(); });
    return this.orphanNext;
  }

  /**
   * A fresh look at the registry for one conversation: is a process alive with it right now?
   * `strict`: a reading that fails throws instead of passing for «nobody», where the
   * answer decides whether something is moved away.
   */
  async liveElsewhere(id: string, strict = false): Promise<RegistryView | undefined> {
    // Claude Code's registry of processes says nothing of another assistant's conversation.
    const own = this.io.live.get(id);
    if (!this.io.d.registry || (own && !this.io.assistants.claudeFiles(own))) return undefined;
    const reg = strict ? await this.io.d.registry() : await this.io.d.registry().catch(() => [] as RegistryView[]);
    return reg.find((r) => r.alive && r.sessionId === id);
  }

  private async readOrphans(given?: RegistryView[]): Promise<boolean> {
    // The caller may have read the registry for its own look: one reading serves both ticks.
    const reg = given ?? (this.io.d.registry ? await this.io.d.registry().catch(() => null) : null);
    if (!reg) return false;
    // One index for the whole reading: a session finds its entries without scanning the list again.
    const bySession = new Map<string, RegistryView[]>();
    for (const r of reg) {
      if (!r.alive) continue;
      const list = bySession.get(r.sessionId);
      if (list) list.push(r);
      else bySession.set(r.sessionId, [r]);
    }
    let any = false;
    for (const l of this.io.live.values()) {
      if (!this.io.assistants.claudeFiles(l)) continue;
      const entries = bySession.get(l.record.id) ?? [];
      // Ours, live: a second process with it means someone resumed it outside Battuta.
      if (l.handle) {
        const also = entries.length > 1;
        if (also) {
          if (!l.alsoOutside) { l.alsoOutside = true; this.io.publishSummary(l); }
          if (l.outside) l.outside.missed = false;
          // The newer process is the other one: what it wrote counts from when it registered.
          await this.followOutside(l, Math.max(0, ...entries.map((r) => r.startedAt ?? 0)) || this.io.now() - 5000);
        } else if (l.alsoOutside) {
          // One reading without it may be its registry file being rewritten: gone after two in a row.
          if (l.outside && !l.outside.missed) { l.outside.missed = true; await this.followOutside(l); }
          else await this.endOutside(l);
        }
        continue;
      }
      // Without our process there is nothing «also» open: that notice ends here.
      const wasOutside = l.alsoOutside || !!l.orphanPid;
      if (l.alsoOutside) { l.alsoOutside = false; l.outside = null; this.io.publishSummary(l); }
      // Starting or still exiting: the process in the registry may be ours.
      if (l.launching || l.closing) continue;
      const pid = entries[0]?.pid ?? null;
      if (pid !== l.orphanPid) {
        l.orphanPid = pid;
        if (pid) l.state = 'orphan';
        else if (l.state === 'orphan') l.state = l.record.status === 'open' ? 'dormant' : 'closed';
        this.io.publishSummary(l);
      }
      // Nothing of it outside any more: the answers kept for it go (and one «Seguir» let go meanwhile),
      // starting it as an answer does. Only when that ends, never at every look.
      if (!pid && (unholdOutside(l, this.io) || wasOutside)) wakeQueue(l, this.io);
      if (pid) any = true;
    }
    return any;
  }

  /**
   * «Abierta también fuera de Battuta»: our process gets no turns, the other one writes
   * the transcript. Like an outside session, it is read on every look at the registry: the first
   * time, what was written since the other process registered; then only what was appended. A line
   * already in the chat (our own process writes there too, mid-turn or from a scheduled task) is
   * skipped by its identity, so nothing shows twice.
   */
  private async followOutside(l: Live, sinceMs?: number): Promise<void> {
    if (!this.io.assistants.claudeFiles(l) || !this.io.d.transcriptSince || !l.handle) return;
    if (!l.outside && !l.historyLoaded && this.io.assistants.historyOf(l)) {
      // A chat never opened has its history loaded first, so what comes next lands after it.
      const before = await this.io.historyItems(l);
      if (!l.historyLoaded) { l.items = [...before, ...l.items]; l.historyLoaded = true; }
    }
    const from = l.outside ? { offset: l.outside.offset } : { sinceMs: sinceMs ?? this.io.now() - 5000 };
    const r = await this.io.d.transcriptSince(l.record.id, from).catch(() => null);
    if (!r || !l.alsoOutside || !l.handle) return;
    if (!l.outside) {
      // Our own messages that may still reach the transcript: those of the turn in progress.
      const busy = l.state === 'running' || l.state === 'requires_action' || l.state === 'starting';
      let ownFrom = l.items.length;
      if (busy) { ownFrom = 0; for (let i = l.items.length - 1; i >= 0; i--) if (l.items[i]!.kind === 'turn') { ownFrom = i + 1; break; } }
      l.outside = { offset: r.offset, ownFrom, ownMet: new Map(), changed: false, missed: false };
    } else l.outside.offset = r.offset;
    const o = l.outside;
    let moved = false;
    for (const e of r.events) {
      if (!newFromOutside(l, e)) continue;
      this.io.apply(l, e);
      // The conversation moved there only once someone wrote there: our own lines read before the
      // stream brings them (its copy is then skipped), a scheduled task of ours or an IDE that just
      // reopened the folder never count (they must not close our process for nothing).
      if (e.type === 'user' && e.origin === 'human') o.changed = true;
      if (!o.changed) continue;
      moved = true;
      if (e.type === 'assistant') { const text = e.blocks.filter((b) => b.kind === 'text').map((b) => (b as { text: string }).text).join('\n').trim(); if (text) setLastText(l, text); }
    }
    if (moved) {
      // It is in use, from the other side: it moves up in the list.
      l.lastActivity = this.io.now();
      await this.io.touch(l);
    }
  }

  /**
   * The other process left. A last read first: an answer written just before the
   * window closed still shows. If the conversation moved there, our process does not know it and
   * its next turn would hang off an old point of the transcript: it goes, like hibernating, and the
   * next message resumes from the whole transcript. Mid-turn or with something waiting, at the end.
   */
  private async endOutside(l: Live): Promise<void> {
    await this.followOutside(l);
    const changed = !!l.outside?.changed;
    l.alsoOutside = false;
    l.outside = null;
    // The answers kept for it go as «Al acabar» (also one «Seguir» let go meanwhile): with the new
    // process if it goes (relaunchIfQuiet), else now or after its turn.
    unholdOutside(l, this.io);
    this.io.publishSummary(l);
    if (!changed || !l.handle) { wakeQueue(l, this.io); return; }
    l.relaunch = 'outside';
    await this.io.relaunchIfQuiet(l);
  }

  /** «Pararlo…» (after the page confirms): ends that process; the session can then be resumed. */
  async stopOrphan(id: string): Promise<void> {
    const l = this.io.get(id);
    if (!l.orphanPid || !this.io.d.terminate) throw new SessionError('not-orphan');
    // Read again right before ending it: the pid must still be this conversation's process.
    const now = await this.liveElsewhere(id);
    if (!now || now.pid !== l.orphanPid) { await this.io.checkOrphans(); throw new SessionError('not-orphan'); }
    await this.io.d.terminate(now.pid);
    await new Promise((r) => setTimeout(r, 300));
    await this.io.checkOrphans();
  }

  /**
   * Hibernation (spec 5): closes idle processes cleanly; they resume when written to. Never with a
   * turn, something pending, a background task or something to send.
   */
  async hibernateIdle(): Promise<void> {
    // The minute's turn: summaries of sessions in a turn are recalculated so a quiet signal
    // appears or goes; publishSummary sends only the ones whose JSON changed.
    for (const l of this.io.live.values()) if (l.inTurn) this.io.publishSummary(l);
    const opts = this.io.d.hibernate;
    if (!opts) return;
    const now = this.io.now();
    const quiet = (l: Live) => this.quiet(l);
    const alive = [...this.io.live.values()].filter((l) => l.handle);
    const idleMs = (l: Live) => opts.idleMsFor?.[l.record.assistant] ?? opts.idleMs;
    const victims = alive.filter((l) => quiet(l) && now - l.lastActivity >= idleMs(l));
    const over = alive.length - victims.length - opts.maxLive;
    if (over > 0) victims.push(...alive.filter((l) => quiet(l) && !victims.includes(l)).sort((a, b) => a.lastActivity - b.lastActivity).slice(0, over));
    await Promise.all(victims.map((l) => this.putToSleep(l)));
  }

  /**
   * Its process may be let go now: idle, nothing in flight, waiting or to send. A session with scheduled
   * tasks of its own keeps its process: they die with it (spec 5).
   */
  private quiet(l: Live): boolean {
    return !!l.handle && !l.alsoOutside && l.state === 'idle' && !inFlight(l) && !l.tasks.size && !l.crons.length && !l.remoteUrl && !l.queue.some((q) => !q.held);
  }

  /** Dormant at once (nothing else picks it meanwhile), then its process let go; writing resumes it. */
  private putToSleep(l: Live): Promise<void> {
    l.state = 'dormant';
    this.io.publishSummary(l);
    return this.io.detach(l);
  }

  /**
   * A start of `l` held up by the person's cap: their session of the same assistant idle longest
   * goes to sleep to make room, never one used in the last half minute (four used in turn would wake
   * one another on every message). Its name, or null. Picked and marked before any await.
   */
  makeRoomFor(l: Live): string | null {
    const now = this.io.now();
    const victim = [...this.io.live.values()]
      .filter((x) => x !== l && x.record.assistant === l.record.assistant && this.quiet(x) && now - x.lastActivity >= ROOM_MIN_IDLE_MS)
      .sort((a, b) => a.lastActivity - b.lastActivity)[0];
    if (!victim) return null;
    void this.putToSleep(victim).catch(() => {});
    this.io.apply(l, { type: 'notice', text: this.io.d.t('engine.placeMade', { name: victim.record.name }) });
    return victim.record.name;
  }
}
