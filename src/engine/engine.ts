import type { EngineEvent, Effort, PermissionMode, ToolCallView } from '../shared/events.ts';

/** The only contract between Battuta and the Agent SDK (spec 3). */
import type { ZodType } from 'zod';

/** What a tool may say about its call for the trace: names and times, never its input or answer. */
export interface ToolCallMeta {
  trace?: {
    /** A connector behind `run_tool`, by its name; its own call and the person's card, in ms. */
    connector?: { name: string; tool: string; callMs?: number; permissionMs?: number; transport?: 'tcp' | 'pipe' };
  };
}

/** A tool Battuta offers to its own sessions (an in-process MCP server named «battuta»). */
export interface BattutaTool {
  name: string;
  description: string;
  shape: Record<string, ZodType>;
  /** It only reads (MCP `readOnlyHint`): changes nothing, so it never needs the user's yes. */
  readOnly?: boolean;
  /** Its answer to the model; `isError` (MCP) when the call was refused. `signal`: the turn went. */
  run(args: Record<string, unknown>, signal?: AbortSignal, meta?: ToolCallMeta): Promise<string | { text: string; isError: true }>;
}

export interface LaunchOptions {
  sessionId: string;
  cwd: string;
  /** Resume an existing conversation with this id instead of starting a new one. */
  resume: boolean;
  model?: string;
  effort?: Effort;
  /** Ultracode from the start (spec 6). */
  ultracode?: boolean;
  permissionMode: PermissionMode;
  /** New worktree name (extraArgs.worktree). */
  worktree?: string;
  /** Path of the claude executable; undefined uses the one bundled with the SDK. */
  claudePath?: string;
  /** Full, already-filtered environment for the child (spec 2). */
  env: Record<string, string | undefined>;
  scheduledRun?: boolean;
  tools?: BattutaTool[];
  /**
   * The connector gateway: the one MCP server a session sees,
   * `battuta`, over HTTP on 127.0.0.1, never a file of the engine's. With it, `tools` go through the
   * gateway; without it, the engine keeps its in-process server (tests and the fake engine).
   */
  mcp?: { url: string; keyFor(sessionId: string): string };
  /**
   * Appended to the session's base instructions (at start and on resume), without replacing them:
   * what Battuta is and how its tools are meant to be used. Not for service sessions.
   */
  startContext?: string;
  /**
   * The project's own settings: hooks, MCP servers, permissions, environment. False while the
   * folder is not trusted: only the user's settings load. Absent: loaded, as before.
   */
  projectSettings?: boolean;
  /**
   * The project's CLAUDE.md, read by Battuta for a session started without the project's settings
   * (which would have loaded it): appended after the start context. Only with projectSettings false.
   */
  projectInstructions?: string;
  /**
   * A hidden service session (spec 6 Nube): only these built-in tools, no settings, hooks, MCP
   * servers or CLAUDE.md, and nothing written to Claude Code's transcripts. A short question uses
   * it with no tools, its own system prompt and one turn; its folder is empty, with no project.
   */
  service?: { tools: string[]; systemPrompt?: string; maxTurns?: number };
  /**
   * Plugin packages to load, by absolute folder (the Library's bridge): handed to the
   * engine at launch, never written into its settings.
   */
  plugins?: string[];
  /**
   * Right before a tool that may change files runs (Write, Edit, MultiEdit, NotebookEdit, Bash):
   * Historial keeps the version there was. Awaited, briefly; it never stops the tool. It tells which
   * of the files it was given it could not keep (`missed`); nothing when Historial is off. `unchecked`:
   * files the engine's own checks left out before asking (never read); Historial decides which of
   * them, and of the files it could not keep, are worth a notice, once per session and reason.
   */
  beforeTool?: (toolName: string, input: Record<string, unknown>, toolCall?: ToolCallView, unchecked?: string[]) => Promise<BeforeToolResult | void>;
  /**
   * The assistant's own id of the conversation, to resume it, when it is not Battuta's (an ACP agent
   * gives its own in `session/new`); Claude Code takes Battuta's id.
   */
  assistantSessionId?: string;
  /**
   * What the conversation had cost in dollars, as its assistant last said (an ACP agent's running
   * total): a resumed one counts its next turn from it. Absent when Battuta never saw it.
   */
  costSoFar?: number;
  /**
   * Battuta still has the chat of this conversation (its process ended, Battuta did not restart): an
   * engine that can resume without telling it again does so, and nothing shows twice.
   */
  chatKept?: boolean;
  /** Says a notice in the person's language (the key of a text in i18n); an engine without it says it in English. */
  say?: (key: string, vars?: Record<string, string>) => string;
  /**
   * «Aceptar ediciones» for an engine that applies Battuta's permission modes itself (ACP): whether
   * this edit (its files checked as show_file does) or this terminal command (one that plainly only
   * reads inside the folder, read from the agent's raw `input`) passes without asking (spec 5).
   * Claude Code applies its own modes and never calls it.
   */
  acceptEdits?: (toolCall: ToolCallView, input?: unknown) => Promise<boolean>;
  /**
   * An engine that asks Battuta before every read and search (OpenCode): whether this one,
   * by the assistant's own tool name and input, is inside the session's folder, so it is answered
   * «once» with no card and nothing in the chat. In every mode; anything that fails is a card.
   */
  readsInside?: (toolName: string, input: unknown) => Promise<boolean>;
  /**
   * The files of a change that pass the same checks, real and absolute; null when any does not. An
   * engine that applies the modes itself keeps Historial's version only of these.
   */
  checkedPaths?: (toolCall: ToolCallView) => Promise<string[] | null>;
  /**
   * An assistant that is not Claude Code: the variables its process gets past the allowlist, by
   * name (its folders, its configuration), the person it runs for (their data folder: the caps count by
   * it), and how it says something in the chat before it has started (waiting for a place, downloading).
   */
  agentEnv?: Record<string, string>;
  owner?: string;
  notice?: (text: string) => void;
  /**
   * The start waits for a place: shown while it lasts (with the session's that hold one of the
   * person's places), null once it ends. Not kept: a live state, never in the chat's record.
   */
  placeWait?: (w: { cap: 'person' | 'total'; running: number; limit: number; since: number } | null) => void;
  /**
   * At the person's own cap: puts to sleep their session of this assistant idle longest (never one that
   * works or waits for them) to make room, and gives its name; null when there is none.
   */
  makeRoom?: () => string | null;
  /** Aborted when the start is given up (the session closed, let go, Battuta stopping): a wait ends. */
  signal?: AbortSignal;
  /** The limits of a session whose project its app holds to them, kept by the engine whatever the mode (see SessionLimits). */
  limits?: SessionLimits;
}

/**
 * The limits of a session of a project with limits (spec 6, «Los límites de un proyecto»), the same for every assistant;
 * each engine keeps them with its own means, never by a note alone. Given at all: no MCP server but
 * Battuta's. `web` false: none of the assistant's own web search, fetch or terminal (a command could
 * download). `model`: the one model the project's limits allow it to run, its subagents included.
 */
export interface SessionLimits { web: boolean; model: string | null }

/** Why Historial kept no version of a file: the reason a chat notice tells. */
export type HistoryMiss = 'outside' | 'forbidden' | 'too-big' | 'late' | 'failed';
/** A file Historial could not keep, worth a notice in the chat. */
export interface HistoryMissed { path: string; why: HistoryMiss }
/** What Historial did before a tool: the files it could not keep a version of that are worth a notice. */
export interface BeforeToolResult { missed: HistoryMissed[] }

/**
 * What an engine is, beyond what it can do (spec 5): which of Battuta's Claude Code–shaped parts
 * apply to it. An engine that says nothing is Claude Code's.
 */
export interface EngineTraits {
  /**
   * «Permitir siempre» rules are written in this syntax for its tools: Claude Code's (`Bash(…)` and the
   * rest), ACP's (only commands in the session's folder, `Shell(…)`); null: it gets no rules.
   */
  rulesSyntax: 'claude-code' | 'acp' | null;
  /** Its conversations are Claude Code's files: Battuta reads them for history, titles and follow-up. */
  transcripts: 'claude-code' | null;
  /** The prefix Battuta's own tools have for it when nothing else can take that name; null: they ask. */
  battutaToolPrefix: string | null;
  /**
   * The model it says it runs on is a `<provider>/<model>` ref in its own names for providers, said
   * whenever it changes (an ACP agent): a turn keeps the one it started on and is that provider's.
   * False: the raw id its provider was sent, said as each turn starts (Claude Code's SDK), whose
   * provider is the session's (a raw id may have a slash, OpenRouter's say, that is no provider).
   */
  modelRefs: boolean;
  /**
   * Its process loads the folder's own settings that run something (hooks, MCP servers, permissions,
   * as Claude Code's `.claude/` and `.mcp.json`) and takes `projectSettings`: Battuta asks whether the
   * folder is trusted first. False: it starts without them (OpenCode turns its project's off).
   */
  projectSettings: boolean;
  /**
   * Its process takes a provider card's address and key from Battuta, in its environment (Claude Code's
   * SDK: an Anthropic-compatible card, or the Anthropic key), and the card is checked when that is
   * built. False: the assistant's own launch gives its process its environment, and a model of a card
   * that does not serve it is refused when it is chosen (an ACP agent).
   */
  providerEnv: boolean;
}
export const CLAUDE_CODE_TRAITS: EngineTraits = { rulesSyntax: 'claude-code', transcripts: 'claude-code', battutaToolPrefix: 'mcp__battuta__', modelRefs: false, projectSettings: true, providerEnv: true };
/**
 * An engine with none of Battuta's Claude Code–shaped parts: no rules, transcripts, prefix, refs, folder
 * settings nor provider environment (so the Anthropic key never reaches it).
 */
export const NO_TRAITS: EngineTraits = { rulesSyntax: null, transcripts: null, battutaToolPrefix: null, modelRefs: false, projectSettings: false, providerEnv: false };

/** What a plugin reload found (the Library's bridge checks its package with it). */
export interface PluginReload {
  plugins: { name: string; version?: string; path: string; source?: string }[];
  errorCount: number;
  commands: string[];
}

export interface PermissionRequest {
  /** The assistant's own tool name and input: opaque outside its translator. */
  toolName: string;
  input: Record<string, unknown>;
  /** The neutral view of the call (spec 3): what the card shows and decides by. */
  toolCall: ToolCallView;
  toolUseId?: string;
  agentId?: string;
  /** The SDK's suggested rule, as text, for display only (spec 6). */
  suggestion?: string;
  title?: string;
  blockedPath?: string;
}
export type PermissionAnswer = { behavior: 'allow'; updatedInput?: Record<string, unknown> } | { behavior: 'deny'; message: string };

export interface QuestionRequest {
  toolUseId: string;
  /** The assistant's own name of its question tool: opaque, never shown as a label. */
  toolName: string;
  input: Record<string, unknown>;
  /** The neutral view of the question tool's call (spec 3). */
  toolCall: ToolCallView;
}
/**
 * `answers`: each question's answer as one text. `picked` and `other`: the same answer as chosen on the
 * card, its options and its free answer apart, for an engine that gives the answer back by field.
 */
export type QuestionAnswer = { answers: Record<string, string>; picked?: Record<string, string[]>; other?: Record<string, string> } | { deny: string };

export interface EngineCallbacks {
  /**
   * Its events as they come. An engine whose assistant can summarise (`summarise` in
   * ASSISTANT_COMMANDS) emits a `compact` event — with `preTokens`, the context before it, when it
   * knows it — every time the conversation is summarised, whoever asked: Battuta's «Tamaño máximo»,
   * the person from the menu or the assistant itself (spec 6, test/engine-contract.test.ts).
   */
  onEvent(e: EngineEvent): void;
  /** Waits without a time limit; the signal aborts if the turn is interrupted. */
  onPermission(r: PermissionRequest, signal: AbortSignal): Promise<PermissionAnswer>;
  onQuestion(r: QuestionRequest, signal: AbortSignal): Promise<QuestionAnswer>;
}

/** When a message written to a session may run: see `SessionHandle.send`. */
export type SendWhen = 'now' | 'after';

export interface SessionHandle {
  /**
   * Writes a message now (mid-turn if a turn is running). `uuid`: its id for the engine, which the
   * echo of the message carries and `cancel` takes. `when`: `now` (the default) may take over or join
   * the running turn, as the person's «Ahora»; `after` never cuts nor joins it: it runs once that
   * turn ends (what another session or Battuta sends, what waited «Al acabar»).
   */
  send(text: string, uuid?: string, when?: SendWhen): void;
  /**
   * Withdraws a message the engine has not taken yet: true when it will never reach it;
   * false once taken, or when the engine cannot withdraw messages.
   */
  cancel?(uuid: string): Promise<boolean>;
  interrupt(): Promise<void>;
  setModel(model: string | undefined): Promise<void>;
  setPermissionMode(mode: PermissionMode): Promise<void>;
  /** Effort and ultracode in the running process (spec 6); null effort: the model's own. */
  setEffort(effort: Effort | null, ultracode: boolean): Promise<void>;
  stopTask(taskId: string): Promise<void>;
  /** Ends the input and waits (graceMs, default 10 s) for the process to exit; kills it only if it does not (spec 5). */
  close(graceMs?: number): Promise<void>;
  /**
   * Remote Control (spec 5): the session opens in the Claude app with the returned link. Absent when
   * this SDK has no such call (it is not in its types: SDK test 1).
   */
  remoteControl?(enabled: boolean, name: string): Promise<{ url: string } | null>;
  /**
   * How full the context window is (spec 6), from the last answer's usage: cheap. After a `compact`,
   * the measure is the new one or null, never the one from before the summary.
   */
  contextUsage?(): Promise<{ used: number; max: number; percent: number } | null>;
  /** Models, slash commands and sign-in, as this process reports them. */
  catalog?(): Promise<import('../shared/api.ts').Catalog>;
  /** Reads the plugin packages again from disk, without restarting; `add`: more packages to load too. */
  reloadPlugins?(add?: string[]): Promise<PluginReload>;
  readonly alive: boolean;
}

export interface Engine {
  /** What it is (spec 5); absent: Claude Code's. */
  readonly traits?: EngineTraits;
  launch(opts: LaunchOptions, cb: EngineCallbacks): Promise<SessionHandle>;
  /** Writes the session title into Claude Code's transcript, so the IDE shows it too. */
  rename(sessionId: string, title: string): Promise<void>;
}
