import type { EngineEvent } from '../../shared/events.ts';
import type { Classified } from '../startup-classify.ts';
import type { SessionManagerDeps } from './deps.ts';
import type { SessionAssistants } from '../session-assistants.ts';
import { composeDetail } from '../../shared/startup.ts';
import { setLastText } from '../session-last-text.ts';
import { turnCost } from './turn-cost.ts';
import { afterTurn, afterSummary, type ContextIo } from '../context-limit/index.ts';
import type { Live } from './live.ts';

type Result = Extract<EngineEvent, { type: 'result' }>;

/** What the end of a turn uses of the session manager: its dependencies, its clock and its own steps. */
export interface TurnEndIo extends ContextIo {
  d: Pick<SessionManagerDeps, 'onTurn' | 'onTurnFailed' | 'notify' | 'title' | 'coordination' | 'flatRate' | 'localProvider' | 't' | 'newId' | 'contextLimit' | 'closedToNew' | 'limitedUntil'>;
  now(): number;
  live(id: string): Live | undefined;
  classifyFor(l: Live, input: { source: 'result'; message?: string | null; apiStatus?: number | null; failureReason?: string | null }): Classified | null;
  setUp(l: Live, c: Classified | null): void;
  /** What the session's assistant says of its turns and its files (session-assistants.ts). */
  assistants: Pick<SessionAssistants, 'turnProvider' | 'modelRefs' | 'claudeFiles'>;
  relaunchIfQuiet(l: Live, turnEnded: boolean): Promise<void>;
  flushAfter(l: Live): void;
  saveSoon(): void;
  publishSummary(l: Live): void;
  send(id: string, text: string, mode: 'after', from: string): Promise<unknown>;
  touch(l: Live): Promise<void>;
}

/**
 * A turn's result reaches the session (spec 6): its outcome, its cost, the queue's next step, the
 * answer to its coordinator and the notice of a failure. `e` is the event the chat then shows, with
 * the figures and words added here. True when a limit met by the person's message keeps what others
 * sent waiting, which the chat says.
 */
export function turnResult(l: Live, e: Result, io: TurnEndIo): boolean {
  // Battuta's own summary ended: by the mark, never by its empty text.
  if (l.contextHold?.phase === 'summarising') { summaryResult(l, e, io); return false; }
  let limitWaits = false;
  // A failed turn is classified from its structured reason (or the engine's error words, never
  // its answer), so the chat says what is wrong in the same words as Estado; a good turn clears
  // the last issue. A stop the user asked for is not a failure (the SDK calls it
  // error_during_execution too); nor a turn a later message took over (`superseded`), nor one the
  // model refused (said as such). Ended because a permission was denied: the engine
  // said why in the chat; nothing to tell as a failure.
  if (e.subtype === 'denied') l.record.lastTurnDenied = true; else delete l.record.lastTurnDenied;
  // Not done, as a failure is (a routine's run fails, it waits in «Te toca»), but in its own words.
  if (e.end === 'refused') l.record.lastTurnRefused = true; else delete l.record.lastTurnRefused;
  // Cut with nothing known to wait behind it: taken over if a message went «now» into this turn,
  // else a stop. A turn the person stopped is «stopped», however the engine says it was cut.
  if (e.end === 'stopped' && l.nowInTurn && !l.interrupted) e.end = 'superseded';
  if (l.interrupted && !e.ok && e.subtype !== 'denied') e.end = 'stopped';
  delete l.nowInTurn;
  const superseded = e.end === 'superseded';
  // The queue waits for the turn that takes its place (its result clears this).
  l.successorPending = superseded;
  if (!e.ok && !l.interrupted && e.subtype !== 'denied' && !e.end) {
    const c = io.classifyFor(l, { source: 'result', message: e.error ?? e.subtype, apiStatus: e.apiStatus, failureReason: e.failureReason });
    // Only «it failed», after this turn already said why: what it said stays, and is not said again.
    const vague = !c || c.code === 'generic' || c.code === 'turn-failed';
    if (!(vague && l.turnSaid)) {
      io.setUp(l, c);
      // A real limit met by the person's message: what others sent keeps waiting, and the chat says so.
      limitWaits = c?.code === 'limit' && l.queue.some((q) => q.heldBy === 'limit' || (!q.held && (q.from || q.battuta)));
      if (c) {
        e.code = c.code;
        if (c.vars) e.vars = c.vars;
        // The subtype is no reason (it says only that the turn failed): without the error's words, nothing.
        if (e.error) e.detail = composeDetail(e.error);
      }
    }
  } else if (e.ok) {
    io.setUp(l, null);
  }
  delete l.turnSaid;
  l.activity = null;
  // Taken over by the message that runs next: no outcome of its own (that turn gives one).
  const effects = l.turnEffects === true;
  delete l.turnEffects;
  l.lastTurnOk = superseded ? null : e.ok;
  if (!e.ok && !l.interrupted && e.subtype !== 'denied' && !superseded) io.d.onTurnFailed?.(l.record.id, { effects });
  if (!l.stateEvents && l.state !== 'closed') {
    l.state = 'idle';
    // No «idle» of its own comes: quiet now, unless a turn takes a superseded one's place.
    if (!l.successorPending) delete l.peerNow;
  }
  spend(l, e, io);
  // The model of another provider was chosen during the turn: this process goes now.
  // Not after a superseded turn: the turn that took its place runs in this same process.
  if (l.relaunch && !superseded) queueMicrotask(() => void io.relaunchIfQuiet(l, true));
  if (e.text) setLastText(l, e.text);
  if (superseded) delete l.record.lastTurnOk; else l.record.lastTurnOk = e.ok;
  l.record.updatedAt = io.now();
  l.record.lastTurnAt = io.now();
  void io.saveSoon();
  // What waits for the work to end (a let-go, a restart) waits for the turn that took its place.
  if (!superseded) {
    l.onTurnEnd?.();
    delete l.onTurnEnd;
  }
  queueMicrotask(() => io.flushAfter(l));
  // «Responde a» (spec 6): a finished answer of a session that answers to another goes to its
  // coordinator, after what it is doing.
  if (e.ok && !l.interrupted && e.text) l.lastAnswer = e.text;
  if (e.ok && !l.interrupted && e.text && l.record.parentId) {
    const coordinator = io.live(l.record.parentId);
    // Only an open coordinator gets it (spec 6): a closed one is not woken nor
    // reopened by an answer, wherever the session that answers lives.
    if (coordinator && coordinator.record.status === 'open') forwardAnswer(l, coordinator, e.text, io);
  }
  // «Ha fallado» (spec 6): native notices are only for what waits in «Te esperan». A turn that
  // ended well is a result in «Para ver» (or its coordinator's), without a notice; never for an
  // interrupted turn, nor one a later message took over, nor while a message of its queue is about to run.
  if (!e.ok && !l.interrupted && !superseded && e.end !== 'stopped' && e.subtype !== 'denied' && !l.queue.some((q) => !q.held)) {
    io.d.notify({ sessionId: l.record.id, askId: `turn-${l.record.id}`, title: l.record.name, body: io.d.t(e.end === 'refused' ? 'notify.refused' : 'notify.failed') });
  }
  // «Tamaño máximo» (spec 6): measured now, and summarised before anything that waits.
  afterTurn(l, e, superseded, io);
  // Claude Code's own title replaces the one from the first message (never one the user chose).
  if (l.record.nameSource === 'first-message' && io.d.title && io.assistants.claudeFiles(l)) {
    void io.d.title(l.record.id).then(async (title) => {
      const clean = title?.trim().slice(0, 120);
      if (!clean || l.record.nameSource !== 'first-message' || clean === l.record.name) return;
      l.record.name = clean;
      l.record.nameSource = 'claude';
      await io.touch(l);
    }, () => {});
  }
  return limitWaits;
}

/**
 * The result of Battuta's summary (spec 6, «Tamaño máximo»): no answer. Its spend counts (Uso), its
 * process is quiet again and what waits for a turn's end goes, in its order; it changes neither the
 * card's last text, nor «Para ver» (`lastTurnAt`), nor how the last turn went, nor the issue shown;
 * it goes to no coordinator and gives no notice, failed or not.
 */
function summaryResult(l: Live, e: Result, io: TurnEndIo): void {
  const before = l.contextHold?.before;
  delete l.contextHold;
  delete l.nowInTurn;
  delete l.turnSaid;
  delete l.turnEffects;
  l.activity = null;
  if (!l.stateEvents && l.state !== 'closed') {
    l.state = 'idle';
    if (!l.successorPending) delete l.peerNow;
  }
  spend(l, e, io);
  if (l.relaunch) queueMicrotask(() => void io.relaunchIfQuiet(l, true));
  void io.saveSoon();
  l.onTurnEnd?.();
  delete l.onTurnEnd;
  queueMicrotask(() => io.flushAfter(l));
  afterSummary(l, e, before, io);
}

/**
 * What a turn cost (spec 6): the session's figures, the record Uso keeps (`onTurn`), and the same
 * figure on the event the chat shows, with where it comes from. The turn is over from here.
 */
function spend(l: Live, e: Result, io: TurnEndIo): void {
  const { model, provider, source, cost, tokens } = turnCost({ assistant: l.record.assistant, model: l.model, turnModel: l.turnModel, modelRefs: io.assistants.modelRefs(l), providerOf: (m) => io.assistants.turnProvider(l, m), flatRate: (p) => !!io.d.flatRate?.(p), localProvider: (p) => !!io.d.localProvider?.(p), result: e });
  if (e.sessionCostUsd !== undefined) l.record.assistantCostUsd = e.sessionCostUsd;
  l.costSource = source;
  l.lastTurnTokens = tokens;
  l.lastTurnCostUsd = cost;
  l.record.totalCostUsd += cost ?? 0;
  io.d.onTurn?.({ at: io.now(), sessionId: l.record.id, projectPath: l.record.projectPath, assistant: l.record.assistant, model, provider, costUsd: cost, costSource: source, usage: e.usage, ok: e.ok, ...(l.turnStartedAt !== undefined ? { startedAt: l.turnStartedAt } : {}), ...(l.turnOverage !== undefined ? { overageInUse: l.turnOverage } : {}) });
  delete l.turnStartedAt;
  delete l.turnOverage;
  delete l.turnModel;
  l.inTurn = false;
  l.failStreak = 0;
  l.deniedToolUses?.clear();
  // The chat shows the same figure and says where it comes from.
  e.costSource = source;
  e.turnCostUsd = cost;
}

/**
 * A finished answer of a session that answers to `coordinator` goes to it, «Al acabar» (spec 6),
 * with the copies of what the user wrote meanwhile. At the cap (Battuta's forwarding is the
 * ping-pong path) it waits in its queue, held «cap», for «Seguir»; with the coordinator not Battuta's
 * alone (ending outside it, or open also outside), held «outside», and it goes by itself once it is
 * again (`unholdOutside`). Both are kept on disk, so a restart loses none.
 */
export function forwardAnswer(answering: Live, coordinator: Live, text: string, io: TurnEndIo): void {
  // Being let go: it leaves Battuta's sessions, and a coordinator let go gets no answers (they stay
  // in the session that answered), as one already gone.
  if (coordinator.releasing) return;
  const copies = io.d.coordination?.takeCopies(coordinator.record.id) ?? [];
  const also = copies.length ? `\n\n${io.d.t('engine.userWroteToChildren', { list: copies.map((c) => io.d.t('engine.userWroteToChild', { name: c.name, text: c.text })).join('\n') })}` : '';
  const message = io.d.t('engine.childAnswered', { name: answering.record.name, text: text.slice(0, 20_000) }) + also;
  const capped = !!io.d.coordination && !io.d.coordination.spend(coordinator.record.id);
  if (capped || coordinator.orphanPid || coordinator.alsoOutside) {
    coordinator.queue.push({ id: io.d.newId(), text: message, held: true, heldBy: capped ? 'cap' : 'outside', createdAt: io.now(), from: answering.record.name });
    void io.saveSoon();
    io.publishSummary(coordinator);
    return;
  }
  void io.send(coordinator.record.id, message, 'after', answering.record.name).catch(() => {});
}
