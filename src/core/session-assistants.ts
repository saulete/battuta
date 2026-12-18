import { ASSISTANT_COMMANDS, type AssistantCommands } from '../engine/assistant-commands.ts';
import { CLAUDE_CODE_TRAITS, NO_TRAITS, type Engine, type EngineTraits, type SessionHandle } from '../engine/engine.ts';
import { ASSISTANT_MODEL_SOURCE, ASSISTANT_NAMES, CAPABILITIES, can, type AssistantId, type Capability } from '../shared/assistants.ts';
import { CLAUDE, parseRef } from '../shared/models.ts';
import type { SessionManagerDeps } from './sessions.ts';
import type { Live } from './session-runtime/index.ts';

/**
 * What the sessions do with their assistant (spec 5): turned off, they let their process go and
 * sleep; turned on again, what waited in their queues goes. Every assistant by its id, the same way.
 * `SessionManager` (sessions.ts) stays the door and gives each step what it uses of it.
 */
export interface SessionAssistantsIo {
  d: Pick<SessionManagerDeps, 'assistantOffWhere' | 't' | 'engine' | 'engines' | 'assistantOn' | 'history' | 'chatLog' | 'closedToNew' | 'mcp' | 'providerEnv' | 'providerId' | 'limitedUntil' | 'capabilities'>;
  lives(): Iterable<Live>;
  /** Why a start of this session was refused with its assistant off, in the chat's words. */
  refused(l: Live): string;
  notice(l: Live, text: string): void;
  detach(l: Live): Promise<void>;
  save(): Promise<void>;
  publishSummary(l: Live): void;
  ensureHandle(l: Live, resume: boolean): Promise<SessionHandle>;
  flushAfter(l: Live): void;
}

/**
 * Whose engine the default one (`d.engine`) is: Claude Code's, which takes `CLAUDE_CODE_TRAITS`. A fact
 * of the engine, not the assistant something new is made with (`DEFAULT_ASSISTANT`), which may change
 * without taking Claude Code's sessions away from their engine and their history.
 */
const DEFAULT_ENGINE_OWNER = 'claude-code';

export function sessionAssistants(io: SessionAssistantsIo) {
  /**
   * An assistant's own engine here: its entry in `engines`, or the default engine (`engine`) for the
   * assistant it is, its owner (`DEFAULT_ENGINE_OWNER`); none for any other (its engine not here). Never another's.
   */
  const ownEngine = (assistant: string): Engine | undefined => (io.d.engines as Record<string, Engine | undefined> | undefined)?.[assistant] ?? (assistant === DEFAULT_ENGINE_OWNER ? io.d.engine : undefined);

  /**
   * The traits of this session's own engine: as it declares them. The default engine,
   * Claude Code's, has Claude Code's unless it says others; any other engine that declares none, or
   * none here, has none.
   */
  const traits = (l: Live): EngineTraits => {
    const own = ownEngine(l.record.assistant);
    if (!own) return NO_TRAITS;
    return own.traits ?? (own === ownEngine(DEFAULT_ENGINE_OWNER) ? CLAUDE_CODE_TRAITS : NO_TRAITS);
  };

  /** The engine a process of this session runs on (spec 5): only asked of one that may start or runs. */
  const engineOf = (l: Live): Engine => ownEngine(l.record.assistant) ?? io.d.engine;

  /** Its conversation lives in Claude Code's files: history, titles and follow-up read them. */
  // As its own engine says; with no engine here, never (its chat is Battuta's record).
  const claudeFiles = (l: Live): boolean => traits(l).transcripts === 'claude-code';

  /** Whether its chat can be read while it sleeps: Claude Code's files, or Battuta's own record. */
  const hasHistory = (l: Live): boolean => {
    // A Claude Code session waiting for its first message keeps its row in its record (historyItems).
    if (claudeFiles(l) && l.record.unstarted && l.record.waitingRow) return true;
    return claudeFiles(l) ? !!io.d.history : !!io.d.chatLog;
  };

  /** The history reader for this session, only when its conversation is in Claude Code's files. */
  const historyOf = (l: Live): SessionManagerDeps['history'] => (claudeFiles(l) ? io.d.history : undefined);

  const providerEnv = async (provider: string, model: string): Promise<Record<string, string>> => {
    if (!io.d.providerEnv) throw new Error(io.d.t('providers.error.not-found' as never, { name: provider }));
    try {
      return await io.d.providerEnv(provider, model);
    } catch (e) {
      const code = (e as { code?: unknown }).code;
      const err = new Error(io.d.t(`providers.error.${typeof code === 'string' ? code : 'unreachable'}` as never, { name: provider }));
      // The structured code survives the translated sentence: the start-up classifier uses it, not the text.
      throw Object.assign(err, { providerCode: typeof code === 'string' ? code : 'unreachable' });
    }
  };

  /**
   * Battuta's recipes are its own `/battuta:` commands (ASSISTANT_COMMANDS); otherwise, or for an
   * assistant this Battuta does not know, a recipe's body is pasted after its line.
   */
  const battutaCommands = (l: Live): boolean => (ASSISTANT_COMMANDS as Record<string, AssistantCommands | undefined>)[l.record.assistant]?.battutaCommands === true;

  /**
   * Where what a process of this session offers goes: the page's single catalog from the assistant whose
   * own models are that catalog, on its own account (Claude Code on Claude's); nowhere from it on another
   * provider (it lists its models as that provider's); the assistant's own from any other.
   */
  const catalogTo = (l: Live, provider: string): 'page' | 'assistant' | null => {
    const own = (ASSISTANT_MODEL_SOURCE as Record<string, { provider: string; source: 'catalog' | 'free' } | null | undefined>)[l.record.assistant];
    if (own?.source !== 'catalog') return 'assistant';
    return own.provider === provider ? 'page' : null;
  };

  /** Whether an assistant can do that, as the capability table says (the injected one in tests). */
  const able = (assistant: string, capability: Capability): boolean => can(assistant, capability, io.d.capabilities ?? CAPABILITIES);

  /** The provider whose models an assistant brings itself (ASSISTANT_MODEL_SOURCE), not a card; null: none. */
  const ownProvider = (assistant: string): string | null => (ASSISTANT_MODEL_SOURCE as Record<string, { provider: string } | null | undefined>)[assistant]?.provider ?? null;

  /**
   * Who serves the session's turns, for Uso and the page: its model's provider; a model that names no
   * provider card is its assistant's own (Claude Code's account, OpenCode's free models;
   * ASSISTANT_MODEL_SOURCE), and an assistant without one there is its own provider, never Claude.
   */
  const providerOf = (l: Live): string => {
    const p = parseRef(l.record.model ?? '').provider;
    return p === CLAUDE ? ownProvider(l.record.assistant) ?? l.record.assistant : p;
  };

  /**
   * Claude's plan limit holds this session now: it is limited, its assistant has the plan's limits
   * (rateLimits) and the session runs on Claude's account.
   */
  const planHolds = (l: Live): boolean => !!io.d.limitedUntil?.() && able(l.record.assistant, 'rateLimits') && providerOf(l) === CLAUDE;

  /** Its engine says its model as a `<provider>/<model>` ref (EngineTraits.modelRefs). */
  const modelRefs = (l: Live): boolean => traits(l).modelRefs;

  /**
   * The provider of the turn that ends: that of the model it says it ran on, in Battuta's name for it,
   * when its engine says a ref (it can change mid-conversation); otherwise the session's.
   */
  const turnProvider = (l: Live, model: string | null): string => {
    if (!modelRefs(l) || !model?.includes('/')) return providerOf(l);
    const name = parseRef(model).provider;
    return io.d.providerId?.(l.record.assistant, name) ?? name;
  };

  /** Whether sessions of that assistant may start: with its own engine here, while it is on. */
  const ready = (assistant: string): boolean => !!ownEngine(assistant) && (io.d.assistantOn?.(assistant) ?? true);

  /** How many of an assistant's sessions have a process now, for «N sesiones en marcha». */
  const running = (assistant: AssistantId): number => {
    let n = 0;
    for (const l of io.lives()) if (l.record.assistant === assistant && (l.handle || l.launching)) n++;
    return n;
  };

  /**
   * An assistant turned off: its sessions let their process go and say so. At once when
   * idle or waiting for the person (the card withdrawn: what waits is answered «no»); after the turn
   * when one runs. They stay, sleeping, until it is on again; never another assistant's, nothing deleted.
   */
  const off = async (assistant: AssistantId): Promise<void> => {
    const name = ASSISTANT_NAMES[assistant] ?? assistant;
    const letGo = async (l: Live) => {
      l.offWaiting = false;
      if (ready(assistant)) return;
      // Where it is turned on again, or who decides when the server took it away.
      io.notice(l, io.d.assistantOffWhere?.(assistant) === 'server' ? io.refused(l) : io.d.t('engine.assistantOff', { assistant: name }));
      l.offNoticed = true;
      if (l.state !== 'closed') l.state = 'dormant';
      await io.detach(l);
      // Its Remote Control and its own scheduled tasks lived in that process: never a dead link
      // kept, nor resumed after a restart while it is off.
      l.crons = [];
      if (l.remoteUrl || l.record.remoteControl) { l.remoteUrl = null; l.record.remoteControl = false; void io.save(); }
      io.publishSummary(l);
    };
    for (const l of [...io.lives()]) {
      if (l.record.assistant !== assistant || (!l.handle && !l.launching)) continue;
      // A process starting with no turn (Remote Control): once it is up, a turn ends first if one began.
      if (l.launching && !l.inTurn && l.state === 'starting') {
        if (l.offWaiting) continue;
        l.offWaiting = true;
        const started = l.launching;
        void started.then(() => {
          if (l.inTurn || l.state === 'running') { const before = l.onTurnEnd; l.onTurnEnd = () => { before?.(); void letGo(l); }; } else void letGo(l);
        }, () => {});
        continue;
      }
      const busy = (l.state === 'running' || l.state === 'starting' || l.inTurn) && !l.pending.size;
      if (busy) {
        // Once per turn, however many times it is turned off meanwhile.
        if (l.offWaiting) continue;
        l.offWaiting = true;
        const before = l.onTurnEnd;
        l.onTurnEnd = () => { before?.(); void letGo(l); };
        continue;
      }
      await letGo(l);
    }
  };

  /**
   * An assistant turned on again: its sessions say «off» again if it goes, and what waited in their
   * queue (an answer of a session that answers to one, «Al acabar») goes now.
   */
  const backOn = (assistant: AssistantId): void => {
    for (const l of io.lives()) {
      if (l.record.assistant !== assistant) continue;
      l.offNoticed = false;
      // Closed to new work (Battuta waiting to restart): it goes when it opens again (`reopened`).
      if (l.record.status === 'open' && !l.orphanPid && !l.alsoOutside && !l.ending && !l.handle && !io.d.closedToNew?.() && l.queue.some((q) => !q.held)) {
        // Off again while it started: nothing goes into that process (turning it off lets it go).
        void io.ensureHandle(l, true).then(() => { if (ready(assistant)) io.flushAfter(l); }).catch(() => {});
      }
    }
  };

  /**
   * Its assistant turned off while it was starting: no error line and no close; it sleeps with its
   * queue as it was and says so once. The start is then refused (assistant-unavailable) by the manager.
   */
  const asleep = (l: Live): void => {
    l.launching = null;
    l.offWaiting = false;
    if (l.state !== 'closed') l.state = 'dormant';
    sayOff(l);
    io.publishSummary(l);
  };

  /**
   * Its assistant is off and it has no process: what is sent waits, or is refused. A start under way
   * with the assistant off is waited for first, and it is decided once it ends (up, or asleep again).
   */
  const offNow = async (l: Live): Promise<boolean> => {
    if (l.launching && !ready(l.record.assistant)) await l.launching.catch(() => {});
    return !l.handle && !l.launching && !ready(l.record.assistant);
  };

  /**
   * A process up: no longer starting. One that came through its assistant's own launch is looked at
   * again, as before that launch: with its assistant off since, that process goes (a new generation,
   * so nothing it says reaches the session), nothing is written into it, and the session sleeps
   * (false). Claude Code's engine starts its own process: as always, turning it off lets it go, after
   * the turn when a message started one.
   */
  const started = (l: Live, h: SessionHandle, ownLaunch: boolean): boolean => {
    l.launching = null;
    if (!ownLaunch || ready(l.record.assistant)) return true;
    l.gen++;
    void h.close().catch(() => {});
    io.d.mcp?.()?.revoke?.(l.record.id);
    asleep(l);
    return false;
  };

  /** Its chat says, once until it is on again, where its assistant is turned on (or who decides). */
  const sayOff = (l: Live): void => {
    if (l.offNoticed) return;
    l.offNoticed = true;
    io.notice(l, io.refused(l));
  };

  return {
    able, battutaCommands, catalogTo, providerEnv, ownProvider, providerOf, turnProvider, modelRefs, planHolds,
    ownEngine, traits, engineOf, claudeFiles, hasHistory, historyOf, ready, running, off, backOn, asleep, sayOff, offNow, started,
  };
}

/** What the piece answers, for the session runtime's steps that ask it. */
export type SessionAssistants = ReturnType<typeof sessionAssistants>;
