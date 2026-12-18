/**
 * The common core of the session runtime: `SessionIo`, the one door every piece gets to the
 * session manager's state and its process primitives, and the small helpers they all call.
 */
import type { SessionHandle, SendWhen } from '../../engine/engine.ts';
import type { EngineEvent, PermissionMode } from '../../shared/events.ts';
import { applyChat, type ChatInput, type ChatItem } from '../../shared/chat.ts';
import type { SessionSummary } from '../../shared/api.ts';
import { canonicalClaudeModel, CLAUDE, parseRef, refOf } from '../../shared/models.ts';
import type { SessionRecord } from '../sessions-file.ts';
import type { SessionAssistants } from '../session-assistants.ts';
import type { SendOpts, SendResult, SessionManagerDeps } from './deps.ts';
import type { Live } from './live.ts';
import type { OrphanWatch } from './orphans.ts';
import type { RestartDone } from './restart.ts';

/**
 * What the session manager lends its pieces, one for all of them (they call one another a lot).
 * Its state is read through it at the moment of use, never kept: `seen` and `unanswered` are new
 * maps after a load, and `stopping` turns true once.
 */
export interface SessionIo {
  readonly d: SessionManagerDeps;
  now(): number;
  /** Every session Battuta keeps, by id. */
  readonly live: Map<string, Live>;
  /** When each chat was last opened (seen.json). */
  readonly seen: Map<string, number>;
  /** Since when each session is in «Para luego» (seen.json). */
  readonly unanswered: Map<string, number>;
  /** Battuta is stopping: nothing new goes, what is in flight is frozen. */
  stopping(): boolean;
  /** What the session's assistant says of its turns, its files and its limits (session-assistants.ts). */
  readonly assistants: SessionAssistants;
  /** Writes sessions.json now. */
  save(): Promise<void>;
  /** Marks activity for the next batched write. */
  saveSoon(): void;
  summary(l: Live): SessionSummary;
  apply(l: Live, e: ChatInput): void;
  touch(l: Live): Promise<void>;
  publishSummary(l: Live): void;
  // The process primitives.
  ensureHandle(l: Live, resume: boolean): Promise<SessionHandle>;
  writeOut(l: Live, h: SessionHandle, text: string, from?: string, battuta?: boolean, parts?: string[], when?: SendWhen, peerNow?: boolean): void;
  /** Lets go of a process that must be resumed, once nothing in it waits or works (`relaunchIfQuiet` below). */
  relaunchIfQuiet(l: Live, turnEnded?: boolean): Promise<void>;
  flushAfter(l: Live): void;
  send(id: string, text: string, mode: 'now' | 'after', from?: string, opts?: SendOpts): Promise<SendResult>;
  /** Retomar: opens a closed or archived session again (the manager's public `reopen`). */
  reopen(id: string): Promise<void>;
  /** Changes the session's permission mode (the manager's public `setMode`). */
  setMode(id: string, mode: PermissionMode): Promise<void>;
  /** The prepared restart that went ahead, until the next start resumes its sessions (sessions.json keeps it). */
  restartDone: RestartDone | null;
  /** Looks again at the sessions an outside process still runs (orphans). */
  checkOrphans(): Promise<boolean>;
  /** Writes seen.json (persist.ts). */
  saveSeen(): Promise<void>;
  /** The session, or SessionError('not-found'). */
  get(id: string): Live;
  /** The session once any close or archive of it has ended; it may have been deleted meanwhile. */
  afterEnding(id: string): Promise<Live>;
  /** The chat as the transcript (or Battuta's own record) has it, each proposal call followed by its card. */
  historyItems(l: Live): Promise<ChatItem[]>;
  /** Lets go of a session's process: what waits is released, its later events are ignored. */
  detach(l: Live, graceMs?: number): Promise<void>;
  /** Runs a close or an archive as one step: `ending` is set before any wait (the manager's `ending`). */
  ending(l: Live, body: () => Promise<void>): Promise<void>;
  /** An event of the session's process (the manager's `onEvent`). */
  onEvent(l: Live, e: EngineEvent): void;
  /** Why a start was refused before it was tried, in the chat's words. */
  refusedStart(l: Live, code: string): string;
  /** The sessions another process runs (orphans.ts): a launch looks for one and makes room. */
  readonly orphans: OrphanWatch;
}

export function blank(record: SessionRecord, state: SessionSummary['state'], at: number): Live {
  return {
    record, handle: null, state, items: [], queue: [], model: record.model ?? null, lastTurnCostUsd: null, lastText: record.lastText ?? null, interrupted: false, stateEvents: false,
    launching: null, pending: new Map(), modeAfterTool: null, started: false, lastPublished: '', tasks: new Map(), lastActivity: at, orphanPid: null,
    gen: 0, closing: null, ending: null, historyLoaded: false, alsoOutside: false, crons: [], lastTurnOk: record.lastTurnOk ?? null, lastAnswer: null, remoteUrl: null, commands: [],
    busySince: null, activity: null, costSource: null, lastTurnTokens: null, relaunch: false, sent: false, procProvider: null, startup: null, failStreak: 0,
  };
}

/**
 * Lets go of a process that must be resumed (another provider), once nothing in it is
 * waiting or working; `turnEnded` when called right at a turn's result (its state may still say
 * running). What waited «Al acabar» goes on to the new process, and the chat says what went.
 */
export async function relaunchIfQuiet(io: Pick<SessionIo, 'd' | 'save' | 'apply' | 'publishSummary' | 'ensureHandle' | 'flushAfter' | 'detach'>, l: Live, turnEnded = false): Promise<void> {
  if (!l.relaunch || !l.handle || l.pending.size || l.tasks.size || l.launching || l.sent) return;
  if (!turnEnded && (l.state === 'running' || l.state === 'requires_action' || l.state === 'starting')) return;
  const why = l.relaunch;
  const crons = l.crons;
  const remote = !!l.remoteUrl;
  l.state = 'dormant';
  await io.detach(l);
  // Its own scheduled tasks and Remote Control lived in that process.
  l.crons = [];
  if (remote) { l.remoteUrl = null; l.record.remoteControl = false; void io.save(); }
  if (why === 'outside') {
    const t = io.d.t;
    const lines = [
      t('engine.outsideResumed'),
      ...(crons.length ? [t('engine.outsideCrons', { list: crons.map((c) => t('engine.outsideCron', { prompt: c.prompt.slice(0, 200), schedule: c.schedule })).join('; ') })] : []),
      ...(remote ? [t('engine.outsideRemote')] : []),
    ];
    io.apply(l, { type: 'notice', text: lines.join(' ') });
  }
  io.publishSummary(l);
  if (l.record.status === 'open' && l.queue.some((q) => !q.held)) void io.ensureHandle(l, true).then(() => io.flushAfter(l)).catch(() => {});
}

/** The promise, or a rejection after `ms` (a process that never answers a mode change). */
export const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> => new Promise<T>((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('timeout')), ms);
  timer.unref?.();
  p.then((v) => { clearTimeout(timer); resolve(v); }, (e: unknown) => { clearTimeout(timer); reject(e); });
});

/**
 * The model part to store and pass to Claude Code: a versioned variant goes to the
 * alias of its family, the reference that answers; without a catalog (a cold start) it stays.
 * Another provider's ids are theirs and pass through.
 */
export function modelOf(io: Pick<SessionIo, 'd'>, provider: string, model: string): string {
  return provider === CLAUDE ? canonicalClaudeModel(model, io.d.catalogModels?.() ?? []) : model;
}

/** The reference as it is stored: canonical when the catalog lists the alias, the style kept. */
export function storedRef(io: Pick<SessionIo, 'd'>, ref: string): string {
  const { provider, model } = parseRef(ref);
  const kept = modelOf(io, provider, model);
  return kept === model ? ref : ref.includes('/') ? refOf(provider, kept) : kept;
}

/**
 * Brings a record's model to the reference that answers, once, so load and every
 * save leave `sessions.json` without a dead variant. Returns whether it changed.
 */
export function normalizeModel(io: Pick<SessionIo, 'd'>, record: SessionRecord): boolean {
  if (!record.model) return false;
  const next = storedRef(io, record.model);
  if (next === record.model) return false;
  record.model = next;
  return true;
}

/**
 * A message was written (or a process is starting for one) and the turn has not shown yet: the
 * state still reads idle, but a restart now would cut it (what «free» waits for).
 */
export function turnPending(io: Pick<SessionIo, 'live'>, id: string): boolean {
  const l = io.live.get(id);
  return !!l && (l.sent || !!l.launching);
}

/** A turn, something waiting for the user, a background task, a launch or another process finishing it. */
export function working(l: Live): boolean {
  return inFlight(l) || l.state === 'orphan' || l.tasks.size > 0;
}

/**
 * Something of this session's process is under way: a turn, something waiting
 * for the user, a start, a process launching, or a message written whose turn has not shown yet
 * (the state still reads idle). Hibernating, changing provider and relaunching all look at this.
 */
export function inFlight(l: Live): boolean {
  return l.state === 'starting' || l.state === 'running' || l.state === 'requires_action' || l.pending.size > 0 || !!l.launching || l.sent;
}

/**
 * What Battuta's own record of an ACP session's chat keeps: what stays in the chat. Not
 * the text on its way (its final message is kept), the limits, the state; not the cards of proposals
 * (rebuilt from their calls and outcomes, as for Claude Code) nor the questions, which do not outlive
 * their process.
 */
const LOGGED = new Set<string>(['user', 'assistant', 'tool-update', 'tool-result', 'message-usage', 'result', 'task', 'compact', 'error', 'closed', 'notice', 'local-user', 'local-user-cancelled', 'local-user-taken']);

export function apply(io: Pick<SessionIo, 'd' | 'now' | 'assistants'>, l: Live, e: ChatInput): void {
  l.items = applyChat(l.items, e);
  // An ACP session's chat, kept by Battuta as it goes; Claude Code keeps its own files.
  if (io.d.chatLog && LOGGED.has(e.type) && !io.assistants.claudeFiles(l)) {
    // Before its record is judged (or while it is stale) it waits, a bounded few, in its order.
    if (l.logState === 'ok') io.d.chatLog.append(l.record.id, io.now(), e);
    else if ((l.logHeld ??= []).length < 500) l.logHeld.push({ at: io.now(), e });
  }
  io.d.publish('chat', { sessionId: l.record.id, event: e });
}

/** Battuta's own record of the chat may be written to from now on: what waited goes first, in its order. */
export function logReady(io: Pick<SessionIo, 'd'>, l: Live): void {
  l.logState = 'ok';
  const held = l.logHeld ?? [];
  delete l.logHeld;
  for (const x of held) io.d.chatLog?.append(l.record.id, x.at, x.e);
}

export async function touch(io: Pick<SessionIo, 'now' | 'save' | 'publishSummary'>, l: Live): Promise<void> {
  l.record.updatedAt = io.now();
  await io.save();
  io.publishSummary(l);
}

/** Publishes the summary only when it changed, so streaming does not flood the event buffer. */
export function publishSummary(io: Pick<SessionIo, 'd' | 'summary'>, l: Live): void {
  const s = io.summary(l);
  const key = JSON.stringify(s);
  if (key === l.lastPublished) return;
  l.lastPublished = key;
  io.d.publish('session', s);
}
