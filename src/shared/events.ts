import type { StartupCode } from './api.ts';
import type { ToolCallContent, ToolCallLocation, ToolKind } from './acp.ts';

/**
 * Battuta's own event vocabulary (spec 3). engine/ translates the SDK stream into these; the
 * transcript reader will produce the same ones, so the chat looks the same after a reload.
 * SDK types never cross engine/.
 */
export type SessionState = 'idle' | 'running' | 'requires_action';
export type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'bypassPermissions' | 'auto';
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
/** Why a turn that did not finish is no failure (see the `result` event). */
export type TurnEnd = 'superseded' | 'refused' | 'stopped';
export type Origin ='human' | 'peer' | 'channel' | 'scheduled' | 'system' | 'unknown';

/** A tool call as the page draws it, whatever the assistant: ACP v1's names where ACP has them (spec 3). */
export interface ToolCallView {
  kind: ToolKind;
  /** Human-readable: the tool's own name, cleaned by the assistant's translator. */
  title: string;
  locations?: ToolCallLocation[];
  content?: ToolCallContent[];
  /** What ACP has no field for, Battuta's own: a command, a search, a subagent. */
  detail?: ToolCallDetail;
}
export interface ToolCallDetail {
  command?: string; description?: string; pattern?: string; searchPath?: string; url?: string; query?: string; agent?: string;
  /** The folder a command runs in, when the agent says it (ACP's raw input). */
  workdir?: string;
  /** The subagent that makes this call, when it is not the session's own assistant. */
  byAgent?: string;
}

export type Block =
  | { kind: 'text'; text: string }
  | { kind: 'thinking'; text: string }
  /** `name` and `input`: the assistant's own, opaque outside its translator (`input` is ACP's `rawInput`). */
  | { kind: 'tool_use'; id: string; name: string; input: unknown; toolCall?: ToolCallView };

export interface TurnUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  /**
   * The reasoning tokens inside `outputTokens`, when the provider reports them (Anthropic:
   * `usage.output_tokens_details.thinking_tokens`). Absent means «not reported», never zero.
   */
  reasoningTokens?: number;
  /** The provider gave no counts: these are an estimate (the text sent and the output cap). */
  estimated?: true;
}

export type EngineEvent =
  | { type: 'init'; sessionId: string; model: string; cwd: string; permissionMode: PermissionMode | string }
  | { type: 'state'; state: SessionState }
  | { type: 'text-delta'; messageId: string; text: string }
  /** `replay`: a message of a conversation told again by its agent on resuming (ACP's session/load), not one of now. */
  | { type: 'assistant'; messageId: string; blocks: Block[]; parentToolUseId: string | null; model?: string; replay?: true }
  /**
   * `at`: when it was written (ms), when the source says (a transcript line does). `localCommand`:
   * a local command's output, named after the command it came from (`context`, `cost`), so the chat
   * shows it as its notice, never the raw tags.
   */
  | { type: 'user'; messageId: string | null; text: string; origin: Origin; fromName?: string; replay: boolean; parentToolUseId?: string; at?: number; localCommand?: string }
  /** `cut`: only the start of a result too big for one event (TOOL_RESULT_MAX); the whole one is in the transcript. */
  | { type: 'tool-result'; toolUseId: string; text: string; isError: boolean; cut?: true }
  /** A tool call the agent filled in after announcing it (an ACP agent): its card brought up to date. */
  /**
   * A tool call filled in. `name`: only from an assistant's translator, when its traits say the call is
   * Battuta's tool (or wraps it) and the answer is Battuta's: the name the chat draws its card by.
   */
  | { type: 'tool-update'; toolUseId: string; input?: unknown; toolCall?: ToolCallView; name?: string }
  /**
   * What one answer of the main conversation used, from its final usage (`message_delta`): all its
   * tokens, and `costUsd` only when the provider itself priced it (spec 6).
   */
  | { type: 'message-usage'; messageId: string; tokens: number; costUsd?: number }
  /** `toolUseId`: the call that started it, when the assistant names it (the chat draws the task on that call's row). */
  | { type: 'task'; phase: 'started' | 'progress' | 'done'; taskId: string; toolUseId?: string; description: string; status?: string }
  | { type: 'rate-limit'; status: 'allowed' | 'allowed_warning' | 'rejected'; resetsAt?: number; limitType?: string; utilization?: number; overageInUse?: boolean; overageStatus?: 'allowed' | 'allowed_warning' | 'rejected'; overageDisabledReason?: string }
  /** `by`: who asked for it when the stream says (Battuta's own limit, or the person); `auto`: the assistant did it by itself. */
  | { type: 'compact'; preTokens?: number; by?: 'battuta' | 'person'; auto?: true }
  | { type: 'model'; model: string }
  /**
   * An ACP agent's effort for the model chosen now: `model` as the agent names it; `levels`, that
   * model's levels on Battuta's scale (`[]`: only levels off the scale; null: it offers no effort);
   * `applied`, the level in force on the scale (null: the model's own default, or none); `dropped`, the
   * chosen level when the model can take none.
   */
  | { type: 'effort'; model: string; levels: Effort[] | null; applied: Effort | null; dropped?: Effort }
  | { type: 'mode'; permissionMode: PermissionMode | string }
  | { type: 'result'; ok: boolean; subtype: string; text: string | null; durationMs: number; turnCostUsd: number | null; usage: TurnUsage | null; costSource?: 'provider' | 'claude' | 'plan' | 'none'; /** The cost came in this other currency (not in dollars): not summed, not a zero. */ costCurrency?: string; /** An ACP agent's running total of the session, in dollars: kept, so a resume counts from it. */ sessionCostUsd?: number; apiStatus?: number; failureReason?: string; code?: StartupCode; vars?: Record<string, string>; detail?: string;
    /**
     * Why a turn that did not finish is no failure of the assistant, in neutral words each translator
     * gives: `superseded`, a message waiting behind it took its place (it runs next); `stopped`, it was
     * cut with no message known to wait behind it (the session decides whether one it wrote took its
     * place, else it reads as stopped); `refused`, the model declined to answer. Absent on a turn that
     * finished or failed.
     */
    end?: TurnEnd;
    /** The engine's own words for a failed turn, kept apart from `text` (the answer, never an error). */
    error?: string }
  /** The engine's own failure: the message it gave, the stderr tail only for «Detalle», and the classified code. */
  | { type: 'error'; message: string; detail?: string; apiStatus?: number; reason?: string; code?: StartupCode; vars?: Record<string, string> }
  /** A line from the engine's adapter, not from the model (the Library's bridge says it could not load). */
  | { type: 'notice'; text: string }
  /**
   * Battuta's own: this start goes without the project's settings, because the folder is not
   * trusted with what it brings now, or what it brings changed right before the start.
   */
  | { type: 'folder-trust'; fingerprint: string; reason: 'untrusted' | 'changed' | 'new-worktree' }
  /** The session's own scheduled tasks (CronCreate, ScheduleWakeup, /loop), from its Stop hook (SDK test 9). */
  | { type: 'crons'; crons: { id: string; schedule: string; recurring: boolean; prompt: string }[] }
  | { type: 'closed'; reason: 'ended' | 'error' | 'closed' };
