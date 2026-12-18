/**
 * The session manager's types and its one runtime class, `SessionError`: what every piece of the
 * session runtime and the callers of `SessionManager` share. sessions.ts re-exports them.
 */
import type { Engine, SessionLimits } from '../../engine/engine.ts';
import type { HeldLimits } from '../../shared/session-limits.ts';
import type { EngineEvent, Effort } from '../../shared/events.ts';
import type { ChatInput } from '../../shared/chat.ts';
import type { AskView, SaveFailure, SessionSummary, StartupView } from '../../shared/api.ts';
import type { T } from '../../shared/i18n/t.ts';
import type { ProjectInstructions } from '../../system/folder-trust/index.ts';
import type { SessionRecord } from '../sessions-file.ts';
import type { PermissionRules } from '../permissions.ts';
import type { Trusted } from '../access.ts';
import type { AssistantId } from '../../shared/assistants.ts';
import type { ChatLogRead } from '../../system/chat-log.ts';
import type { LevelPiece, ResolvedLevel } from '../../shared/levels.ts';
import type { CostSource } from './turn-cost.ts';

export class SessionError extends Error {
  readonly code: string;
  /** What the answer carries besides its reason (the folder a worktree could not be made in). */
  readonly extra: Record<string, unknown> | undefined;
  constructor(code: string, extra?: Record<string, unknown>) {
    super(code);
    this.code = code;
    this.extra = extra;
  }
}

/** What the user answers to a card (spec 6). Only decisions and answers: never a tool input. */
export type AskAnswer =
  | { kind: 'permission'; decision: 'allow' | 'deny' | 'always' | 'always-any' | 'accept-edits'; message?: string }
  | { kind: 'question'; answers: Record<string, string[]>; other?: Record<string, string> }
  | { kind: 'plan'; decision: 'build' | 'build-accept' | 'revise'; message?: string };

/**
 * How another session's «now» went (spec 6): `joined`, into the running turn; or why it waits as
 * «Al acabar»: `pending` (a request waits for the person, which only the person answers), `once`
 * (one «now» already went into this stretch of work), `stopped` (the person stopped it), `limit`
 * (the plan limit) or `closing` (a prepared restart). Absent: it went as «Al acabar» would.
 */
export type PeerNow = 'joined' | 'pending' | 'once' | 'stopped' | 'limit' | 'closing';
/** What send() says: `notSaved`, the message is in the queue but sessions.json could not be written. */
export interface SendResult { notSaved?: true; peerNow?: PeerNow }
/**
 * `battuta`: Battuta's own message; `onlyIf`: written or queued only while it holds (else SessionError
 * «overtaken»); `peerNow`: another session's «now» (`send_to_session`, spec 6), never the person's
 * «Enviar ahora» on a message of another session waiting in the queue.
 */
export interface SendOpts { battuta?: boolean; onlyIf?: () => boolean; peerNow?: boolean }

export interface RegistryView { pid: number; sessionId: string; alive: boolean; /** When it registered (ms). */ startedAt?: number | null }

/** Moves a deleted session (transcript, subagents, tool results) to Battuta's trash and back. */
export interface SessionTrash {
  /** `draft`: what is in its box, kept with it in the trash. */
  move(sessionId: string, record: SessionRecord, draft?: string): Promise<void>;
}

export interface SessionManagerDeps {
  /** The engine of Claude Code, and of any assistant not in `engines`. */
  engine: Engine;
  /** Each assistant's engine (spec 5); a session uses its assistant's, else `engine`. */
  engines?: Partial<Record<import('../../shared/assistants.ts').AssistantId, Engine>>;
  /** Claude Code's registry of live processes, to find orphans (spec 5). */
  registry?: () => Promise<RegistryView[]>;
  /** Its folder is there: «Borrar» takes «no folder» as «cannot tell» (spec 5). */
  registryPresent?: () => Promise<boolean>;
  terminate?: (pid: number) => Promise<void>;
  trash?: SessionTrash;
  /**
   * «Borrar de verdad»: what the session's assistant keeps of it, erased where that assistant keeps
   * it, with what Battuta keeps of it beside its record; what could not be erased, as codes.
   */
  eraseConversation?: (record: SessionRecord) => Promise<string[]>;
  /**
   * Hibernation (spec 5): idle minutes before closing, and how many processes may live. `idleMsFor`: an
   * assistant whose processes are capped lets go of its own sooner (OpenCode's).
   */
  hibernate?: { idleMs: number; maxLive: number; idleMsFor?: Partial<Record<AssistantId, number>> };
  rules: PermissionRules;
  /**
   * The names of the proposals of this session still waiting for an answer, which a restart loses:
   * the message that resumes it says which.
   */
  lostProposalsOf?: (sessionId: string) => string[];
  /**
   * The chat of a session that has no live process, from its transcript (spec 4); `truncated`: only
   * its end was read.
   */
  history?: (sessionId: string) => Promise<EngineEvent[] | { events: EngineEvent[]; truncated: boolean }>;
  /**
   * Battuta's own record of the chat of a session whose assistant keeps no files Battuta reads (an
   * ACP agent): written as the chat goes, read to show a sleeping one.
   */
  chatLog?: { append(id: string, at: number, e: ChatInput): void; read(id: string): Promise<ChatLogRead | null>; remove(id: string): Promise<void> };
  /**
   * What was appended to a session's transcript after a byte offset, or written since a time (ms)
   * for the first read; and where the next read starts.
   */
  transcriptSince?: (sessionId: string, from: { offset: number } | { sinceMs: number }) => Promise<{ offset: number; events: EngineEvent[] } | null>;
  /** The project (main checkout) a folder belongs to. */
  projectOf?: (cwd: string) => Promise<string>;
  /** The forbidden places (spec 6): never a session's folder. */
  forbidden?: string[];
  /** A session closed (its process gone): the worktree rule runs. Cerrar waits for it. */
  onClosed?: (record: SessionRecord) => void | Promise<void>;
  /** Writes sessions.json (writeJsonAtomic unless given: tests make it fail). */
  writeJson?: (file: string, data: unknown) => Promise<void>;
  /** sessions.json could not be written (or, null, it was again): for Estado. */
  onSaveFailure?: (failure: SaveFailure | null) => void;
  /** The waits before writing it again after a failure (tests make them short). */
  saveRetryMs?: number[];
  /** Starts the wait before that write (setTimeout, unref'd, unless given: tests run it by hand). */
  saveRetryTimer?: (run: () => void, ms: number) => { cancel(): void };
  /** How long activity waits before one batched write (500 ms) and the timer that runs it (tests). */
  saveSoonMs?: number;
  saveSoonTimer?: (run: () => void, ms: number) => { cancel(): void };
  /** How long a close waits for that rule at most (default 30 s): nothing waits for ever on a hung git. */
  closeRuleMs?: number;
  /** Tools Battuta offers its sessions (propose_routine…), bound to the session that calls them. */
  tools?: (sessionId: string) => import('../../engine/engine.ts').BattutaTool[];
  /**
   * The gateway's own tools that the engine must not ask about by itself (find_tools, run_tool):
   * Battuta checks inside them, with the person's per-tool permissions.
   */
  gatewayTools?: readonly string[];
  /** The connector gateway: the one MCP server a session sees. */
  mcp?: () => { url: string; keyFor(sessionId: string): string; rotate?(sessionId: string): string; revoke?(sessionId: string): void } | null;
  /** Context every session gets at start: what Battuta is and how to use its tools. */
  startContext?: string;
  /**
   * The same context for one session, when it differs (a builder is told less): read at each start,
   * and preferred to `startContext` when it gives something.
   */
  startContextFor?: (sessionId: string) => string | undefined;
  /**
   * Folder trust, asked at every start of a Claude Code process: whether the folder's settings
   * that run something are trusted with their current content, the whole's fingerprint, and the
   * project's instructions for a start without them. `fingerprint` reads it again right before the
   * spawn; `beforeRecheck` is the tests' way into the gap between the two.
   */
  folderTrust?: {
    /** `assistant`: whose instruction files are read (the instructions table, never its name). */
    check(cwd: string, assistant: string): Promise<{ trusted: boolean; fingerprint: string; instructions: ProjectInstructions | null }>;
    fingerprint(cwd: string): Promise<string>;
    /** The project's instructions alone, for a start that goes without its settings after all. */
    instructions(cwd: string, assistant: string): Promise<ProjectInstructions | null>;
    beforeRecheck?: () => Promise<void>;
  };
  /** A process is about to start in this folder, or its session opens again (a worktree in the trash comes out of it). */
  onStart?: (cwd: string, projectPath: string) => Promise<void>;
  /**
   * A new worktree, made by Battuta before the session starts, whatever its assistant (spec 6): for
   * the folder a session was asked in, where it works instead and how to undo it if the session is
   * not made after all. Rejects with a SessionError (`worktrees-off`, `forbidden`, `not-a-repo`,
   * `repo-untrusted`, `branch-taken`, `worktree-name-taken`, `worktree-no-permission`, `worktree-no-folder`, `worktree-failed`). Without it, only Claude Code goes to a new worktree, making its own (`--worktree`).
   */
  newWorktree?: (cwd: string, name: string) => Promise<{ cwd: string; undo(): Promise<void> }>;
  /** What was waiting in the queue of a session that closed goes back to its box as a draft (spec 6). */
  onDraft?: (sessionId: string, text: string) => void;
  /**
   * A recipe by its `/battuta:` name, for an assistant with no `/battuta:` of its own: its body,
   * pasted after the person's line. Null when it cannot be read now: then nothing is sent. `sessionId`:
   * the session it goes to (a recipe's trial gets its draft's body).
   */
  recipeFor?: (name: string, sessionId: string) => Promise<{
    name: string; title: string; body: string; otherFiles: string[];
    /** The recipe's folder, for an assistant that gets its other files copied for it. */
    folder?: string;
    /** The files copied for it, with the path it reads each one at. */
    files?: { name: string; path: string }[];
    /** What was left out of the copy, and why (`link`, `secret`, `deep`, `big`). */
    left?: { name: string; why: string }[];
  } | 'skill' | null>;
  /** What is written in a session's box now, kept when it is let go. */
  draftOf?: (sessionId: string) => string;
  /** «Saltarse los permisos» is allowed in Ajustes (spec 6): a session coming back keeps it only then. */
  allowBypass?: () => boolean;
  /** How long a process may take to change its permission mode on leaving «Saltarse los permisos» (default 10 s). */
  modeTimeoutMs?: number;
  /** Models and sign-in from a process that just started (shared by all sessions). */
  onCatalog?: (c: import('../../shared/api.ts').Catalog) => void;
  /** Another assistant's catalog when one of its sessions opens (OpenCode's model list). */
  onAssistantCatalog?: (assistant: AssistantId, c: import('../../shared/api.ts').Catalog) => void;
  /**
   * The effort levels another assistant's model has, by Battuta's reference, as its engine said
   * them when the model was chosen: on Battuta's scale; null, it offers no effort for that model.
   */
  onAssistantLevels?: (assistant: AssistantId, ref: string, levels: Effort[] | null) => void;
  /**
   * Claude Code's models as the last process listed them: a reference to a versioned
   * variant is stored and run as the alias of its family, the one the provider answers to.
   */
  catalogModels?: () => readonly { value: string }[];
  /** The title Claude Code gave the conversation, if any (it replaces the first message's, spec 6). */
  title?: (sessionId: string) => Promise<string | null>;
  /** Until when the plan limit holds (ms), or null (spec 6): queued messages wait for it. */
  limitedUntil?: () => number | null;
  /** Extra usage is on (charged): under a limit, the person's message says it will spend it. */
  overageEnabled?: () => boolean;
  /**
   * The cap on a coordinator session (spec 6): `spend` one forwarded answer (false at
   * the cap: it is held «cap» until «Seguir»), and the copies of what the user wrote to the sessions
   * that answer to it, which go with the next answer it gets.
   */
  coordination?: { spend: (coordinatorId: string) => boolean; takeCopies: (coordinatorId: string) => { name: string; text: string }[] };
  /** A request waits for the person (spec 6, phase 3): its coordinator may answer it first. */
  onAsk?: (sessionId: string, ask: AskView) => void;
  /**
   * A permission was allowed once (not always): its rule, as the card would save it, so a routine's
   * trial can offer it when it ends. Never called for a connector's tool or a card without a rule.
   */
  onAllowedOnce?: (sessionId: string, o: { id: string; rule: string; tool?: string }) => void;
  /**
   * Nothing new may start (a hold before a deploy, or a drain on SIGTERM): no new
   * session, no message that starts a turn, no «Al acabar» sent. Answers still go.
   */
  closedToNew?: () => boolean;
  /** The folder is in a git repository: the notice of a prepared restart mentions a commit (spec 5). */
  inGit?: (cwd: string) => Promise<boolean>;
  /** Every finished turn, for Uso (spec 6). */
  onTurn?: (t: { at: number; sessionId: string; projectPath: string; assistant: AssistantId; model: string | null; provider: string; costUsd: number | null; costSource: CostSource; usage: import('../../shared/events.ts').TurnUsage | null; ok: boolean; startedAt?: number; overageInUse?: boolean }) => void;
  /** How many finished turns a session has, for the panel's columns; refreshed per turn, not per state. */
  turnsOf?: (id: string) => number;
  /** What a session made in its «Automatizar» tab, bounded: the title's icons and its cards. */
  automations?: (id: string) => NonNullable<SessionSummary['automations']>;
  /** Its «Automatizar» draft, when it holds something: the cards mark it (null when none). */
  automationDraft?: (id: string) => NonNullable<SessionSummary['automationDraft']> | null;
  /**
   * What a session of another provider gets in its environment (spec 6): address, key and models.
   * Throws when the provider is gone or has no key.
   */
  providerEnv?: (provider: string, model: string) => Promise<Record<string, string>>;
  /**
   * The limits an app holds a project to (spec 6, «Los límites de un proyecto»): whether its
   * sessions may use the web, and the models they may run (null: any). Null: no limits. Waits until
   * its app has started, so a session resumed at start is held to them too.
   */
  projectLimits?: (projectPath: string) => Promise<HeldLimits | null>;
  /** The installed apps' tools that only read or leave something the person decides on: no card (core/apps). */
  freeTools?: () => readonly string[];
  /** Whether a provider serves that assistant: a session of it takes models only from those. */
  assistantServes?: (assistant: string, provider: string) => boolean;
  /**
   * Whether an assistant other than Claude Code is on for this person now: their choice,
   * where whoever runs the server allows it. Off: none of its sessions starts; nothing is deleted.
   */
  assistantOn?: (assistant: string) => boolean;
  /** The assistant a session gets when none is named: the first one ready; Claude Code without it. */
  defaultAssistant?: () => AssistantId;
  /** Resolves a launch through the model levels (spec 6, phase 2); absent, as before. */
  resolveLaunch?: (piece: LevelPiece) => ResolvedLevel & { notice?: string | null };
  /** A turn failed (not a denial or a stop): the reserve decides whether it is retried (spec 6, phase 2). */
  onTurnFailed?: (id: string, info: { effects: boolean }) => void;
  /** Where an assistant that is off is turned on: Ajustes, or whoever runs the server. */
  assistantOffWhere?: (assistant: string) => 'settings' | 'server';
  /**
   * What a session of an assistant that is not Claude Code starts with: its process's own
   * variables and its own name for the model. Throws a sentence already in the person's language.
   */
  assistantLaunch?: (assistant: string, session: { id: string; cwd: string; model?: string | undefined; limits?: SessionLimits | undefined }) => Promise<{ env: Record<string, string>; model?: string; readsInside?: (toolName: string, input: unknown) => Promise<boolean> }>;
  /**
   * Whether an absolute path is a file Battuta attached to that session (its attachments folder, its
   * list), with read_document's checks: a read of it goes with no card, with any assistant.
   */
  attachedFile?: (sessionId: string, cwd: string, path: string) => Promise<boolean>;
  /**
   * «Confiar en lo que hago en mi ordenador» (spec 6): whether the person lets this session do it
   * without a card. The one door is the person's access core (`Access.trusted`); absent: never.
   */
  trusted?: (sessionId: string, what: Trusted) => boolean;
  /** A flat-rate provider: its turns show tokens, not money. */
  flatRate?: (provider: string) => boolean;
  /** A provider on this machine or network (its address is local): a 0 from it is a price. */
  localProvider?: (provider: string) => boolean;
  /** Battuta's id of a provider an assistant calls by its own name (OpenCode's `moonshotai` is `kimi`). */
  providerId?: (assistant: string, name: string) => string;
  /** The provider's display name, for the localized start-up notice. */
  providerName?: (id: string) => string;
  /** `account` (the CLI's own sign-in) or `key` (Anthropic's key). */
  claudeAuth?: () => 'account' | 'key';
  /** The Anthropic key from the secret store, only when `claudeAuth` is `key`. */
  claudeKey?: () => Promise<string | null>;
  /** The app-wide start-up state: a generic runtime failure on a Claude session shows its reason. */
  globalStartup?: () => StartupView | null;
  /**
   * Claude Code looked at again (its `--version`s; the whole of Estado's check only when that changed
   * the answer): a launch after a failed or warned one runs it first. Launches at once share one.
   */
  recheckEngine?: () => Promise<void>;
  /** How many checks of Claude Code have finished (this one or Estado's). */
  engineChecks?: () => number;
  /** Every engine event of a session, with its folder (the files a command made) and its record (its traces). */
  onEngineEvent?: (sessionId: string, cwd: string, e: EngineEvent, record: SessionRecord) => void;
  /** A session deleted with «Borrar» (also with its project): what only it used goes too (the copies of its links). */
  onRemoved?: (sessionId: string, erased: boolean) => void;
  /** Plan limits as the SDK reports them (spec 6). */
  onLimit?: (e: Extract<EngineEvent, { type: 'rate-limit' }>) => void;
  /** A notification for something that now waits for the user (spec 6). */
  notify: (n: { sessionId: string; askId: string; title: string; body: string }) => void;
  home: string;
  env: Record<string, string | undefined>;
  /** Several people: the person's author, as GIT_AUTHOR and GIT_COMMITTER variables. */ gitEnv?: () => Record<string, string>;
  /** macOS without the command line tools: a folder to put first on PATH at each launch. */
  pathPrefix?: () => Promise<string | null>;
  claudePath: string | undefined;
  appVersion: string;
  publish: (type: string, data: unknown) => void;
  newId: () => string;
  t: T;
  now?: () => number;
  /** «Tamaño máximo de conversación» (spec 6): the person's size, read at each end of a turn. */
  contextLimit?: import('../context-limit/index.ts').ContextLimitDeps;
  /** What each assistant can do (CAPABILITIES unless given: a test's third assistant); never its name. */
  capabilities?: import('../../shared/assistants.ts').CapabilityTable;
}
