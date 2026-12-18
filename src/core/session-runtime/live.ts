import type { SessionHandle, PermissionAnswer, QuestionAnswer } from '../../engine/engine.ts';
import type { Effort, PermissionMode, ToolCallView } from '../../shared/events.ts';
import type { ChatItem, ChatInput, AskOutcome } from '../../shared/chat.ts';
import type { AskView, CommandOption, SessionSummary, StartupCode } from '../../shared/api.ts';
import type { SessionRecord } from '../sessions-file.ts';
import type { CostSource } from './turn-cost.ts';

/** `from`: the session it comes from (an answer forwarded to its coordinator), so it shows as theirs when it goes. */
export interface Queued { id: string; text: string; held: boolean; heldBy?: 'stop' | 'limit' | 'cap' | 'restart' | 'outside'; createdAt: number; from?: string; battuta?: true; afterResume?: true }
export type ConnectorDecision = 'allow' | 'always' | 'deny' | 'cancelled';
export interface Pending extends AskView {
  toolUseId?: string;
  settle: (outcome: AskOutcome, answer: PermissionAnswer | QuestionAnswer, note?: string) => void;
  /** A connector's tool waiting for the person: its answer, and the promise the call waits on. */
  connectorWait?: { wait: Promise<ConnectorDecision>; resolve: (a: ConnectorDecision) => void };
  connectorAbort?: AbortSignal;
}

/**
 * Battuta at work on a session's context after a real turn (spec 6, «Tamaño máximo»): measuring
 * it, then summarising it, with `before` the context it had and `command` what it sent. In memory
 * only: a restart never tries it again.
 */
export interface ContextHold { phase: 'measuring' | 'summarising'; before?: number; command?: string }

/** A session as Battuta keeps it while it runs: its saved record and what lives only in memory. */
export interface Live {
  record: SessionRecord;
  handle: SessionHandle | null;
  /**
   * The effort level its process applied, which may differ from the chosen one (medium → high);
   * null: none on Battuta's scale; unset: not said (no process, or an engine that does not say it).
   */
  appliedEffort?: Effort | null;
  state: SessionSummary['state'];
  items: ChatItem[];
  queue: Queued[];
  model: string | null;
  lastTurnCostUsd: number | null;
  lastText: string | null;
  interrupted: boolean;
  pending: Map<string, Pending>;
  /** Its start waits for a place: live only, shown in its summary. */
  placeWait?: NonNullable<SessionSummary['placeWait']>;
  /**
   * Bumped by every change of its permission mode Battuta makes: a change that waited
   * for its process and finds a later one leaves the record to that later one.
   */
  modeSeq?: number;
  /**
   * Leaving «Saltarse los permisos»: the change under way, one at a time, and how many
   * times in a row the process said it still skips them (back to 0 when it reports another mode or a
   * new process starts). Past `MAX_BYPASS_REFUSALS` it is let go, as when it does not answer.
   */
  leavingBypass?: Promise<void> | null;
  bypassRefusals?: number;
  /** The process reported «Saltarse los permisos» (setting off) since the last change Battuta sent it. */
  bypassReported?: boolean;
  /** «Construir y aceptar»: set this mode again once the plan tool has run. */
  modeAfterTool: { toolUseId: string; mode: PermissionMode } | null;
  /** The query reached init: a 'closed' before it means the launch failed. */
  started: boolean;
  /** A process of this run of Battuta started for it: its chat is in memory, not just notices. */
  ranHere?: boolean;
  /** Its assistant was turned off during its turn: its process goes when the turn ends. */
  offWaiting?: boolean;
  /** Its assistant's «off» notice already said since it was turned off: said once. */
  offNoticed?: boolean;
  /** Why its last start failed, when it is one a routine says (its model gone from the assistant's list). */
  startError?: 'model-gone';
  /** Its chat came whole from Battuta's own record (an ACP session): no replay needed. */
  chatLogged?: boolean;
  /**
   * Battuta's record of its chat: `unknown` until read and judged, `ok` to write to,
   * `stale` when a Battuta that kept none went on with the session (dropped when the conversation is
   * asked for again). Until `ok`, what reaches the chat waits in `logHeld`, so a line written now
   * never makes an old record look fresh.
   */
  logState?: 'unknown' | 'ok' | 'stale';
  logHeld?: { at: number; e: ChatInput }[];
  /** The record read and judged once, whoever asks first (a look, a resume, a coordinator). */
  logRead?: Promise<ChatItem[]>;
  /** It has no record to show: the first look says so. */
  chatMissing?: boolean;
  /** Messages waiting for a recipe's body to be read before they go, in order. */
  outgoing?: Promise<void>;
  outgoingCount?: number;
  lastPublished: string;
  /** Once the CLI sends session_state_changed, it alone decides the state. */
  stateEvents: boolean;
  launching: Promise<SessionHandle> | null;
  /** The content of the folder last said to be started without its settings: said once each. */
  trustNoticed?: string;
  /** Gives up a start still waiting (a place for its process, its program's download). */
  launchAbort?: AbortController;
  /** Background tasks still running (a session with any never hibernates). */
  tasks: Map<string, { description: string; startedAt: number }>;
  /** Last time anything happened in it (for hibernation). */
  lastActivity: number;
  orphanPid: number | null;
  onTurnEnd?: () => void;
  /** Bumped every time a process is attached or detached: events of an old process are ignored. */
  gen: number;
  /** A detached process still exiting: nothing new is launched until it has gone. */
  closing: Promise<void> | null;
  /**
   * Cerrar or Archivar under way, set the moment it starts and kept until it has ended,
   * the worktree rule included: a message, Retomar, Remote Control or a model change wait for it,
   * and then resume the session.
   */
  ending: Promise<void> | null;
  historyLoaded: boolean;
  /** «Abierta también fuera de Battuta»: another live process has this conversation (spec 5). */
  alsoOutside: boolean;
  /**
   * While it is also open outside: where the next transcript read starts, from which
   * chat item a message of Battuta's own may still reach the transcript, how many of those were
   * already met there, and whether anything came that our process does not know. Null otherwise.
   */
  outside?: { offset: number; ownFrom: number; ownMet: Map<string, number>; changed: boolean; missed: boolean } | null;
  /** The session's own scheduled tasks, from its last Stop (spec 6 «En sesión»). */
  crons: { id: string; schedule: string; recurring: boolean; prompt: string }[];
  lastTurnOk: boolean | null;
  /** The last answer that went well (not failed, not stopped): what a coordinator gets on attaching (spec 6). */
  lastAnswer: string | null;
  /** Remote Control's link while this process has it on. */
  remoteUrl: string | null;
  /** Why it cannot run; null while nothing is wrong. */
  startup: { code: StartupCode; vars?: Record<string, string> } | null;
  /** This turn already said why it failed (an error event): its result adds nothing vaguer. */
  turnSaid?: boolean;
  /**
   * A turn was superseded and the one that took its place has not ended: what waits in the queue
   * stays there (saved, held by «Parar», kept by a restart) until that turn's result.
   */
  successorPending?: boolean;
  /** A message was written «now» into this turn while it ran: a cut of it is that message taking its place. */
  nowInTurn?: boolean;
  /**
   * Another session's «now» went into this stretch of work (spec 6): one only, until the session is
   * quiet again; a second one waits «Al acabar», so no session cuts another over and over.
   */
  peerNow?: boolean;
  /** How many messages were written or turns began on their own: Battuta's «go on» is not sent once another began. */
  begun?: number;
  /** Its last launch in this run: the checks of Claude Code finished by then, and whether it ran with a warning about it. */
  lastLaunch?: { checks: number; engineWarned: boolean };
  /** The slash commands this session's process offers (its project's skills included). */
  commands: CommandOption[];
  /** The last time the commands were asked again, the Library changes seen and the ask in flight. */
  commandsAt?: number;
  commandsV?: number;
  commandsAsk?: { v: number; done: Promise<void> };
  /** «Devolver al IDE» in progress. */
  releasing?: boolean;
  /** Borrar in progress: moving to the trash. */
  removing?: boolean;
  /** When the current turn started (the rail's «3 min»), null when it is not working. */
  busySince: number | null;
  /** The tool call running now, for «Trabajando: edita …» (spec 6 En marcha). */
  activity: { id: string; name: string; input: Record<string, unknown>; toolCall: ToolCallView } | null;
  costSource: CostSource | null;
  lastTurnTokens: number | null;
  /**
   * The process is let go once quiet, and the next message resumes it: another provider was chosen
   * mid-turn (spec 6), the conversation moved in another process meanwhile, or its project's limits changed.
   */
  relaunch: false | 'provider' | 'outside' | 'limits';
  /** A message was written and the process has not yet said its turn started. */
  sent: boolean;
  /** When the turn under way was written, and whether its last limit notice said extra usage. */
  turnStartedAt?: number;
  turnOverage?: boolean;
  /** The model the turn in course started on: one chosen meanwhile is the next turn's. */
  turnModel?: string | null;
  /** A turn is under way: from a write or the engine saying so, until its result or the process ending. */
  inTurn?: boolean;
  /** Real (`tool`) tool errors in a row in the current turn; a good result or a new turn starts at 0. */
  failStreak?: number;
  /** Tool calls Battuta refused (a permission or a plan): their error result is not a real failure. */
  deniedToolUses?: Set<string>;
  /** A tool with effects completed in this turn: its turn is never repeated, only resumed. */
  turnEffects?: boolean;
  /** The provider this session's process was launched with (spec 6): it may differ while a switch waits. */
  procProvider: string | null;
  /**
   * Battuta measures or summarises its context (context-limit/): its queue waits, a «now» waits
   * «Al acabar», and the summary's result is not an answer. Gone when that ends or its process does.
   */
  contextHold?: ContextHold;
  /** Its model gave no measure and the chat said so: said once per live session. */
  contextUnmeasured?: true;
}
