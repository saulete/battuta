/**
 * A message to a session (spec 5 and 6): into its turn or into its queue, «Ahora» and «Al acabar»,
 * another session's «now», what the restart held going with it, and a start refused while its
 * assistant is off; «Cancelar» on a message still on its way, «Detener», a background task's ×, and
 * the queue's «Enviar ahora» and discard. What waits in the queue is accepted once it is on disk.
 */
import type { SessionHandle } from '../../engine/engine.ts';
import { withTimeout, type SessionIo } from './core.ts';
import { SessionError, type PeerNow, type SendOpts, type SendResult } from './deps.ts';
import type { Queued } from './live.ts';
import type { SessionStore } from './persist.ts';
import type { SessionProcess } from './process.ts';
import { peerNowWait } from './peer-now.ts';
import { queueInArrival, unholdRestart, waitsInPlace } from './queue.ts';

/** What sending uses of the session manager. */
export type SendIo = Pick<SessionIo, 'd' | 'now' | 'live' | 'get' | 'stopping' | 'assistants' | 'save' | 'apply' | 'publishSummary' | 'afterEnding' | 'relaunchIfQuiet' | 'reopen' | 'ensureHandle' | 'writeOut' | 'flushAfter' | 'send'>;

/** `before`: what was in its queue when the message arrived, so one decided again keeps its place. */
interface SendBox { notSaved: boolean; peerNow?: PeerNow; before?: ReadonlySet<string> }

/** How long «Cancelar» waits for the engine to say whether it withdrew a message. */
const CANCEL_TIMEOUT_MS = 5000;

export class SessionSender {
  private readonly io: SendIo;
  /** sessions.json: what waits in a queue is accepted once this very write reached the disk. */
  private readonly store: SessionStore;
  /** The process of each session: «Detener» cancels what waits for the person. */
  private readonly process: SessionProcess;

  constructor(io: SendIo, store: SessionStore, process: SessionProcess) {
    this.io = io;
    this.store = store;
    this.process = process;
  }

  /** Open to new work again (a hold ended): what waited «Al acabar» goes, as after a limit. */
  reopened(): void {
    for (const l of this.io.live.values()) {
      if (!l.queue.some((q) => !q.held)) continue;
      const busy = l.state === 'running' || l.state === 'requires_action' || l.state === 'starting';
      if (!busy && l.record.status === 'open' && !l.orphanPid) void this.io.ensureHandle(l, true).then(() => this.io.flushAfter(l)).catch(() => {});
    }
  }

  /**
   * A message to a session: into its turn, or into its queue. What waits in the queue is accepted once
   * it is on disk; when sessions.json could not be written it is kept all the same, and the answer
   * says so (`notSaved`): never an error, so nothing sends it again. `from`: the session it comes from
   * (an answer from one that answers to another), shown as such in the chat. `battuta`: Battuta's own
   * message (a prepared restart's, spec 5): shown as Battuta's, never the user taking part, and it
   * lets go nothing the restart held.
   */
  async send(id: string, text: string, mode: 'now' | 'after', from?: string, opts: SendOpts = {}): Promise<SendResult> {
    const box: SendBox = { notSaved: false, before: new Set(this.io.live.get(id)?.queue.map((q) => q.id)) };
    await this.sendNow(box, id, text, mode, from, opts);
    return { ...(box.notSaved ? { notSaved: true as const } : {}), ...(box.peerNow ? { peerNow: box.peerNow } : {}) };
  }

  private async sendNow(box: SendBox, id: string, text: string, mode: 'now' | 'after', from?: string, opts: SendOpts = {}): Promise<void> {
    const mine = opts.battuta ? { battuta: true as const } : {};
    // Battuta's «go on»: looked at again right before it is written or queued (another turn began).
    const overtaken = () => !!opts.onlyIf && !opts.onlyIf();
    if (!text.trim()) throw new SessionError('empty-message');
    // A close or an archive under way ends first; then the message resumes it.
    const l = await this.io.afterEnding(id);
    if (overtaken()) throw new SessionError('overtaken');
    if (l.releasing) throw new SessionError('released');
    if (l.orphanPid) throw new SessionError('orphan');
    if (l.alsoOutside) throw new SessionError('also-outside');
    // Its assistant turned off (whichever): a sleeping one does not start, never as another one; it stays
    // as it is, its chat and its record kept, says where it is turned on (or who decides), and starts
    // with the next message once it is on again.
    if (!l.handle && !l.launching && !this.io.assistants.ready(l.record.assistant)) {
      this.io.assistants.sayOff(l);
      // An answer of a session that answers to it, another session's message, «Al acabar»: kept in its
      // queue, and it goes once its assistant is on again; only the person's own message is refused.
      if (l.record.status === 'open' && (from || opts.battuta || mode === 'after')) {
        if (overtaken()) throw new SessionError('overtaken');
        queueInArrival(l, { id: this.io.d.newId(), text, held: false, createdAt: this.io.now(), ...(from ? { from } : {}), ...mine }, box.before);
        if (!(await this.store.saveKept())) box.notSaved = true;
        this.io.publishSummary(l);
        return;
      }
      this.io.publishSummary(l);
      throw new SessionError('assistant-unavailable');
    }
    // Another session's «now» (spec 6): into a running turn, as the person's «Ahora», unless it would
    // answer what waits for the person, undo a stop, pass the plan limit or a prepared restart, or
    // cut a stretch of work a second time; then it is «Al acabar», and the answer says why.
    if (opts.peerNow && from && !opts.battuta && mode === 'now') {
      const wait = peerNowWait(l, this.io);
      if (wait) {
        mode = 'after';
        if (wait !== 'quiet') box.peerNow = wait;
      }
    }
    // Closed to new work: what would start a turn is refused; «Al acabar» waits in the
    // queue (it goes when it opens again, or is held after the restart), also an answer from one
    // that answers to a closed coordinator; a message into a running turn, or one answering what is
    // pending, goes.
    const working = l.state === 'running' || l.state === 'requires_action' || l.state === 'starting';
    if (this.io.d.closedToNew?.() && !l.pending.size && mode === 'now' && !working) throw new SessionError('stopping');
    if (l.relaunch && l.state !== 'running') await this.io.relaunchIfQuiet(l);
    // Writing in a closed or archived session resumes it (spec 6).
    if (l.record.status !== 'open') await this.io.reopen(id);
    if (l.orphanPid) throw new SessionError('orphan');
    // What the restart held from other sessions goes with this message (spec 6); never with a
    // command, which must reach Claude Code alone, nor while a turn is being cut (it stays held).
    const cutting = () => l.interrupted && (l.state === 'running' || l.state === 'requires_action' || l.state === 'starting');
    const release = () => opts.battuta || text.trim().startsWith('/') || cutting() || this.io.stopping() ? 0 : unholdRestart(l, { sessions: true });
    // Another session's «now» never answers what waits for the person, even one that came meanwhile.
    if (l.pending.size && opts.peerNow && mode === 'now') { mode = 'after'; box.peerNow = 'pending'; }
    if (l.pending.size && mode === 'after') {
      // «Al acabar» never answers what is pending: it waits in the queue.
      release();
      if (overtaken()) throw new SessionError('overtaken');
      l.queue.push({ id: this.io.d.newId(), text, held: false, createdAt: this.io.now(), ...(from ? { from } : {}), ...mine });
      if (!(await this.store.saveKept())) box.notSaved = true;
      this.io.publishSummary(l);
      return;
    }
    if (l.pending.size) {
      // Writing with something pending closes it with the message, which reaches Claude as the answer.
      if (text.trim().startsWith('/')) throw new SessionError('pending-first');
      // What the restart held from other sessions goes when this turn ends.
      if (release()) { void this.io.save(); this.io.publishSummary(l); }
      // An ACP agent takes no reason with a refusal: the card is closed, and the message goes to it
      // as any other (joining its turn where it can, else when the turn ends).
      const acp = this.io.assistants.traits(l).rulesSyntax === 'acp' && !!l.handle;
      if (!acp) this.io.apply(l, { type: 'local-user', id: `local-${this.io.d.newId()}`, text, delivered: true });
      for (const p of [...l.pending.values()]) {
        const msg = this.io.d.t('engine.userWrote', { message: text });
        p.settle(p.ask === 'question' ? 'unanswered' : 'denied', p.ask === 'question' ? { deny: msg } : { behavior: 'deny', message: msg }, text);
      }
      // After the turn the closed card ends, as its own: it never joins (nor cuts) that turn.
      if (acp) this.io.writeOut(l, l.handle!, text, from, opts.battuta, [text], 'after');
      return;
    }
    // Battuta measures or summarises it (spec 6, «Tamaño máximo»): «now» waits behind that, as «Al acabar».
    if (l.contextHold) mode = 'after';
    const busy = l.state === 'running' || l.state === 'requires_action' || l.state === 'starting';
    // Looked at again after the awaits above: it may have closed meanwhile.
    const gated = this.io.d.closedToNew?.() ?? false;
    // «Al acabar» with another provider waiting for this process to go (a background task keeps it):
    // it waits in the queue and goes with the new one (spec 6).
    if (mode === 'after' && (busy || gated || l.relaunch === 'provider' || l.contextHold)) {
      release();
      // While Battuta stops, what arrives is held by the restart, as what already waited.
      const held = l.interrupted || this.io.stopping();
      if (overtaken()) throw new SessionError('overtaken');
      l.queue.push({ id: this.io.d.newId(), text, held, ...(held && this.io.stopping() ? { heldBy: 'restart' as const } : {}), createdAt: this.io.now(), ...(from ? { from } : {}), ...mine });
      if (!(await this.store.saveKept())) box.notSaved = true;
      this.io.publishSummary(l);
      return;
    }
    if (gated && !busy) throw new SessionError('stopping');
    // A process waiting to be let go (another provider) that still has a message in
    // flight: a new turn on it would leave with it once the first ends. It waits in the
    // queue and goes to the next process, as «Al acabar».
    if (l.relaunch && (l.sent || l.launching || l.state === 'starting')) {
      release();
      if (overtaken()) throw new SessionError('overtaken');
      l.queue.push({ id: this.io.d.newId(), text, held: false, createdAt: this.io.now(), ...(from ? { from } : {}), ...mine });
      if (!(await this.store.saveKept())) box.notSaved = true;
      this.io.publishSummary(l);
      return;
    }
    // What the restart held from other sessions (an instruction of its coordinator, an answer to
    // it) goes first, oldest first, in the same message (spec 6): this one waits behind it in the
    // queue, and the queue goes as «Al acabar» would (the plan limit still holds it).
    const released = l.queue.filter((q) => q.held && q.heldBy === 'restart' && q.from);
    if (release()) {
      const item: Queued = { id: this.io.d.newId(), text, held: false, createdAt: this.io.now(), ...(from ? { from } : {}), ...mine };
      if (overtaken()) throw new SessionError('overtaken');
      l.queue.push(item);
      // Started before any await, so a message arriving meanwhile sees it working and waits behind;
      // awaited as it is, so this one goes on before another that awaits the same launch.
      const starting = this.io.ensureHandle(l, true);
      starting.catch(() => {});
      void this.io.save();
      this.io.publishSummary(l);
      let got: { h: SessionHandle } | { e: unknown };
      try { got = { h: await starting }; } catch (e) { got = { e }; }
      // Not delivered (no process, or it closed or was let go meanwhile): what it let go is held by
      // the restart again, so it still goes first with the next message.
      const undo = () => {
        l.queue = l.queue.filter((q) => q !== item);
        for (const q of released) if (l.queue.includes(q) && !q.held) { q.held = true; q.heldBy = 'restart'; }
        void this.io.save();
        this.io.publishSummary(l);
      };
      if ('e' in got) { undo(); if (got.e instanceof SessionError && got.e.code === 'assistant-unavailable') return this.sendNow(box, id, text, mode, from, opts); throw got.e; }
      if (l.releasing) { undo(); throw new SessionError('released'); }
      if (l.ending || l.handle !== got.h) { undo(); return this.sendNow(box, id, text, mode, from, opts); }
      l.interrupted = false;
      this.io.flushAfter(l);
      return;
    }
    // From here to `starting` there is no await: a hold sees this session as working.
    // Its assistant turned off while it started: decided again (what is not the person's waits in the queue).
    // Awaited as it is (no step added): what turning it off does meanwhile keeps its order.
    let h: SessionHandle | undefined;
    try { h = await this.io.ensureHandle(l, true); } catch (e) { if (!(e instanceof SessionError && e.code === 'assistant-unavailable')) throw e; }
    // Being let go meanwhile («Llevar a la terminal»): the message never reaches a process that is closing.
    if (l.releasing) throw new SessionError('released');
    // Closed (or its process let go) in the moment before writing: never into a process that is
    // going (a fast close); the message starts over, after the close, and resumes it.
    if (l.ending || !h || l.handle !== h) return this.sendNow(box, id, text, mode, from, opts);
    // «Al acabar» (what other sessions send, too) never takes over a turn that starts meanwhile.
    if (overtaken()) throw new SessionError('overtaken');
    // Another session's «now» joined this stretch while this one waited (the same launch): «Al acabar».
    if (opts.peerNow && mode === 'now' && l.inTurn && l.peerNow) {
      box.peerNow = 'once';
      return this.sendNow(box, id, text, 'after', from, opts);
    }
    // Said as joined only when it is written right now into the running turn (not behind a recipe's read).
    const joins = !!opts.peerNow && mode === 'now' && l.inTurn;
    if (joins && !l.outgoingCount) box.peerNow = 'joined';
    this.io.writeOut(l, h, text, from, opts.battuta, [text], mode, joins);
  }

  /**
   * «Cancelar» on a message of the person still on its way: withdrawn from the engine if it
   * has not taken it, and then gone from the chat (never in the transcript, so not after a restart
   * either). False once taken: the message stays, marked taken, and stopping the turn is what is left.
   * Only the person's own messages: never another session's or Battuta's.
   */
  async cancelMessage(id: string, messageId: string): Promise<boolean> {
    const l = this.io.get(id);
    const item = l.items.find((x) => x.kind === 'user' && x.id === messageId);
    if (!item || item.kind !== 'user' || !item.pending || item.origin !== 'human' || item.battuta || !messageId.startsWith('local-')) throw new SessionError('not-found');
    const h = l.handle;
    // Always asked: `taken` only hides the buttons. An engine that does not answer in time: taken.
    const asked = h?.cancel ? h.cancel(messageId.slice('local-'.length)).catch(() => false) : Promise.resolve(false);
    const ok = await withTimeout(asked, CANCEL_TIMEOUT_MS).catch(() => false);
    // A late yes: withdrawn after all, so its echo will never come; it leaves the chat then.
    if (!ok) void asked.then((late) => { if (late && l.items.some((x) => x.kind === 'user' && x.id === messageId && x.pending)) this.io.apply(l, { type: 'local-user-cancelled', id: messageId }); });
    // Delivered meanwhile (its echo came while waiting for the answer): nothing to do.
    const now = l.items.find((x) => x.kind === 'user' && x.id === messageId);
    if (!now || now.kind !== 'user' || !now.pending) return false;
    this.io.apply(l, ok ? { type: 'local-user-cancelled', id: messageId } : { type: 'local-user-taken', id: messageId });
    // Nothing else on its way and no turn running: it is not waiting for a message any more.
    if (ok && l.state !== 'running' && !l.items.some((x) => x.kind === 'user' && x.pending)) { l.sent = false; this.io.publishSummary(l); }
    return ok;
  }

  /** The × of a background task (spec 6): stops that task only. */
  async stopTask(id: string, taskId: string): Promise<void> {
    const l = this.io.get(id);
    if (!l.handle || !l.tasks.has(taskId)) throw new SessionError('not-found');
    await l.handle.stopTask(taskId);
  }

  async interrupt(id: string): Promise<void> {
    const l = this.io.get(id);
    if (!l.handle) return;
    l.interrupted = true;
    this.process.cancelPending(l);
    for (const q of l.queue) q.held = true;
    await this.io.save();
    this.io.publishSummary(l);
    await l.handle.interrupt();
  }

  /**
   * «Enviar ahora» from the queue. `notSaved`: the queue as it is now is not on disk, so after
   * a restart it could be back in the queue.
   */
  async sendQueued(id: string, qid: string): Promise<SendResult> {
    const l = this.io.get(id);
    const q = l.queue.find((x) => x.id === qid);
    if (!q) throw new SessionError('not-found');
    if (l.record.status !== 'open') throw new SessionError('closed');
    // Its assistant off: refused before it leaves its place, so the queue keeps its order.
    if (await this.io.assistants.offNow(l)) throw new SessionError('assistant-unavailable');
    // While Battuta measures or summarises it, the message stays in its place and goes in its order after that.
    if (waitsInPlace(l, q)) { this.io.publishSummary(l); return (await this.store.saveKept()) ? {} : { notSaved: true }; }
    l.queue = l.queue.filter((x) => x.id !== qid);
    const kept = await this.store.saveKept();
    try {
      const r = await this.io.send(id, q.text, 'now', q.from);
      return kept && !r.notSaved ? {} : { notSaved: true };
    } catch (e) {
      l.queue.unshift(q);
      await this.io.save();
      throw e;
    } finally {
      this.io.publishSummary(l);
    }
  }

  /** Out of the queue. `notSaved`: not on disk, so after a restart it would be back in the queue. */
  async discardQueued(id: string, qid: string): Promise<SendResult> {
    const l = this.io.get(id);
    l.queue = l.queue.filter((x) => x.id !== qid);
    const kept = await this.store.saveKept();
    this.io.publishSummary(l);
    return kept ? {} : { notSaved: true };
  }
}
