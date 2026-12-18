import type { EngineEvent } from '../../shared/events.ts';
import type { SessionHandle } from '../../engine/engine.ts';
import { ASSISTANT_COMMANDS, type AssistantCommands } from '../../engine/assistant-commands.ts';
import { can, CAPABILITIES } from '../../shared/assistants.ts';
import type { ContextLimit } from '../../shared/context-limit.ts';
import type { SessionManagerDeps } from '../sessions.ts';
import type { ContextHold, Live } from '../session-runtime/index.ts';
import { nextStep } from './policy.ts';

type Result = Extract<EngineEvent, { type: 'result' }>;

/** What a person's sessions take of «Tamaño máximo de conversación» (spec 6). */
export interface ContextLimitDeps {
  /** The person's size, read at each end of a turn (a change holds from the next one); null: no limit. */
  size: () => ContextLimit | null;
  /** Starts the wait that gives up a measure (setTimeout, unref'd, unless given: tests run it by hand). */
  timer?: (run: () => void, ms: number) => { cancel(): void };
}

/** What the runner uses of the session manager. */
export interface ContextIo {
  d: Pick<SessionManagerDeps, 'contextLimit' | 'capabilities' | 'closedToNew' | 't' | 'newId'>;
  now(): number;
  /** Battuta is stopping: nothing new goes. */
  stopping(): boolean;
  /** The plan limit holds this session now (its provider's plan is the one limited). */
  planHolds(l: Live): boolean;
  /** A line of Battuta's in the session's chat. */
  notice(l: Live, text: string): void;
  flushAfter(l: Live): void;
  publishSummary(l: Live): void;
}

/** How long a measure may take: what waits in the queue is never held longer for it. */
export const MEASURE_MS = 10_000;

const defaultTimer = (run: () => void, ms: number) => {
  const timer = setTimeout(run, ms);
  timer.unref?.();
  return { cancel: () => clearTimeout(timer) };
};

/** The command that makes this session's assistant summarise, when its capability says the limit applies. */
function command(l: Live, io: ContextIo): string | null {
  // `contextLimit` decides, never the assistant's name.
  if (!can(l.record.assistant, 'contextLimit', io.d.capabilities ?? CAPABILITIES)) return null;
  return (ASSISTANT_COMMANDS as Record<string, AssistantCommands | undefined>)[l.record.assistant]?.summarise ?? null;
}

/**
 * Nothing keeps this session from a turn of Battuta's own: open and Battuta's alone, `h` still its
 * live process, quiet (no turn, no message on its way, nothing pending, no stop), no other step
 * waiting on its turn's end (a let-go, a turn taking a superseded one's place, a change of provider,
 * its assistant turned off), and Battuta open to new work, outside the plan limit.
 */
function free(l: Live, h: SessionHandle, io: ContextIo): boolean {
  return l.handle === h && h.alive && l.record.status === 'open' && l.state !== 'closed'
    && !l.interrupted && !l.ending && !l.releasing && !l.removing && !l.alsoOutside && !l.orphanPid
    && !l.relaunch && !l.successorPending && !l.offWaiting
    && !l.inTurn && !l.sent && !l.outgoingCount && !l.pending.size
    && !io.stopping() && !io.d.closedToNew?.() && !io.planHolds(l);
}

/**
 * A real turn ended (spec 6): with a size chosen, an assistant whose capability says the limit
 * applies, a turn that went well (not failed, stopped, denied, refused nor superseded) and the
 * session free, Battuta holds its queue (`contextHold`) while it measures, and asks for a summary at
 * 80 % or more. Anything else changes nothing, as without a limit.
 */
export function afterTurn(l: Live, e: Result, superseded: boolean, io: ContextIo): void {
  const size = io.d.contextLimit?.size() ?? null;
  const h = l.handle;
  if (size === null || !h || !e.ok || e.end || superseded || e.subtype === 'denied' || !command(l, io) || !free(l, h, io)) return;
  const hold: ContextHold = { phase: 'measuring' };
  l.contextHold = hold;
  void measure(l, h, size, hold, io);
}

async function measure(l: Live, h: SessionHandle, size: ContextLimit, hold: ContextHold, io: ContextIo): Promise<void> {
  const got = await measured(l, h, io);
  // Its process went meanwhile, and its hold with it: what comes after is not this measure's.
  if (l.contextHold !== hold) return;
  if (got === 'failed' || !free(l, h, io)) return release(l, io);
  const step = nextStep({ limit: size, used: got?.used ?? null });
  const cmd = command(l, io);
  if (step === 'summarise' && cmd && got) return summarise(l, h, cmd, hold, got.used, io);
  if (step === 'unmeasured' && !l.contextUnmeasured) {
    // Its model gives no measure: said once in this session, never in silence.
    l.contextUnmeasured = true;
    io.notice(l, io.d.t('engine.contextUnmeasured'));
  }
  release(l, io);
}

/** The context of the session now, null if its model gives none, or `failed` (an error, or no answer in MEASURE_MS). */
function measured(l: Live, h: SessionHandle, io: ContextIo): Promise<{ used: number } | null | 'failed'> {
  if (!h.contextUsage) return Promise.resolve(null);
  const ask = h.contextUsage.bind(h);
  return new Promise((resolve) => {
    const timer = (io.d.contextLimit?.timer ?? defaultTimer)(() => {
      console.error(`session ${l.record.id}: its context was not measured in ${MEASURE_MS / 1000} s; no summary after this turn`);
      resolve('failed');
    }, MEASURE_MS);
    ask().then((u) => { timer.cancel(); resolve(u); }, (err: unknown) => {
      timer.cancel();
      console.error(`session ${l.record.id}: its context could not be measured: ${err instanceof Error ? err.message : String(err)}`);
      resolve('failed');
    });
  });
}

/**
 * Battuta's own turn: the command goes straight to the process, never through the queue (which
 * would join it to what waits) nor as a message of the chat. The session reads working, as in any
 * turn; its result is not an answer (session-runtime/turn-end.ts).
 */
function summarise(l: Live, h: SessionHandle, cmd: string, hold: ContextHold, used: number, io: ContextIo): void {
  hold.phase = 'summarising';
  hold.before = used;
  hold.command = `/${cmd}`;
  const now = io.now();
  l.lastActivity = now;
  l.turnStartedAt = now;
  l.turnModel = l.model;
  delete l.turnOverage;
  l.inTurn = true;
  l.turnEffects = false;
  l.sent = true;
  h.send(hold.command, io.d.newId(), 'now');
  io.publishSummary(l);
}

/** Battuta is done with the session: what waits goes, in its order, as after any turn. */
function release(l: Live, io: ContextIo): void {
  delete l.contextHold;
  io.flushAfter(l);
  io.publishSummary(l);
}

/**
 * The result of Battuta's summary, its hold already gone (`before`: the context it had). Stopped:
 * nothing to say. Failed: said, and not tried again. Done: measured once more, and if it moved and is
 * still at 80 % or more, said; no second summary before the next real turn.
 */
export function afterSummary(l: Live, e: Result, before: number | undefined, io: ContextIo): void {
  if (l.interrupted) return;
  if (!e.ok) { io.notice(l, io.d.t('engine.contextSummaryFailed')); return; }
  const h = l.handle;
  const size = io.d.contextLimit?.size() ?? null;
  if (!h?.contextUsage || size === null || before === undefined) return;
  h.contextUsage().then((u) => {
    if (nextStep({ limit: size, used: u?.used ?? null, before }) === 'still-over') io.notice(l, io.d.t('engine.contextStillOver'));
  }, () => {});
}

/**
 * The summary of Battuta under way: the echo of its command (as an engine repeats what it was sent)
 * and the end of its turn are not for the chat, only the compact notice. Anything else that comes
 * meanwhile (a background task's notice) shows as always; the summary's own text each engine leaves
 * out itself.
 */
export function hiddenInSummary(l: Live, e: EngineEvent): boolean {
  const hold = l.contextHold;
  if (hold?.phase !== 'summarising') return false;
  if (e.type === 'result' || e.type === 'message-usage') return true;
  return e.type === 'user' && !e.parentToolUseId && e.text.trim() === hold.command;
}
