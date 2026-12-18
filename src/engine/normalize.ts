import type { Block, EngineEvent, Origin, TurnUsage } from '../shared/events.ts';
import { claudeToolCall } from './claude-tools.ts';

/**
 * Translates one SDK stream message into Battuta's events. Lenient on purpose:
 * unknown messages and fields are ignored, and fields the CLI adds without typing them
 * (model_usage_since_last_result) are used when present.
 */
type Any = Record<string, any>;
export interface NormalizeState {
  /** Cumulative cost per model at the previous result, to derive the per-turn cost. */
  lastModelUsage: Record<string, number> | null;
  /** Id of the assistant message being streamed. */
  streamingId?: string;
  /** What the provider itself charged during this turn (`usage.cost` in its answers), if it says. */
  providerCost: number | null;
  /** The usage `message_start` brought for the answer being streamed (input and cache). */
  startUsage?: Any | null;
  /**
   * The last answer's own figures. The SDK streams `message_delta` before the complete assistant
   * message, so they wait for it and go again after each of its frames (one per block), where the
   * chat has the answer to put them under.
   */
  answerUsage?: Extract<EngineEvent, { type: 'message-usage' }> | null;
  /** Id of the last main-conversation assistant message seen complete. */
  lastAssistantId?: string;
  /** A summary just began (`compact_boundary`): the synthetic message after it is the summary's text. */
  summaryNext?: boolean;
  /** Its compact notice was said and its «Compacted» has not come yet: one notice, whoever asked. */
  compactPending?: boolean;
  /** A «Compacted» came before its boundary: the boundary says no second notice. */
  compactSaid?: boolean;
  /** The boundary said the assistant summarised by itself: its «Compacted» notice says so too. */
  compactAuto?: boolean;
  /** The local command whose output may follow: the CLI writes the command and its output as two messages. */
  localCommand?: string;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** An error the stream brought: a string, or an object with a message and a type (Anthropic's own shape). */
function errorText(e: unknown): string {
  if (typeof e === 'string') return e;
  if (e && typeof e === 'object') {
    const o = e as Any;
    return str(o.message) ?? str(o.type) ?? JSON.stringify(e).slice(0, 500);
  }
  return String(e);
}
const errorReason = (e: unknown): string | undefined => (typeof e === 'string' ? e : str((e as Any)?.type));
const errorStatus = (e: unknown): number | undefined => (e && typeof e === 'object' ? num((e as Any)?.status) : undefined);

export function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((c: Any) => (c?.type === 'text' ? String(c.text ?? '') : '')).filter(Boolean).join('\n');
}

/**
 * The most of a tool's result that goes into one event, in characters: a command that prints
 * megabytes (a log, a whole file) made one event bigger than a tab may leave unread (4 MB,
 * server/events.ts) and filled the catch-up buffer. 256 K characters are at most about 1.5 MB as
 * JSON (control characters escaped), and the chat shows only the first 20 000 anyway; the whole
 * result stays in the session's transcript, and the model got it whole.
 */
export const TOOL_RESULT_MAX = 256 * 1024;

/** A tool's result, cut to TOOL_RESULT_MAX if longer (never in the middle of a character). */
function toolResultText(text: string): { text: string; cut?: true } {
  if (text.length <= TOOL_RESULT_MAX) return { text };
  const last = text.charCodeAt(TOOL_RESULT_MAX - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? TOOL_RESULT_MAX - 1 : TOOL_RESULT_MAX;
  return { text: text.slice(0, end), cut: true };
}

/**
 * A slash command or a skill as the user typed it. Claude Code records `/saludo Ana` as
 * `<command-message>saludo</command-message><command-name>/saludo</command-name><command-args>Ana</command-args>`;
 * the chat shows what was typed, and so it also matches the message waiting to be confirmed.
 */
export function commandText(text: string): string {
  const name = text.match(/<command-name>([^<]*)<\/command-name>/)?.[1]?.trim();
  if (!name || !/^\s*<command-/.test(text)) return text;
  const args = text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1]?.trim();
  const slash = name.startsWith('/') ? name : `/${name}`;
  return args ? `${slash} ${args}` : slash;
}

/** One block Claude Code writes around a local command: its caveat, its output or its error. */
const LOCAL_BLOCK = /<local-command-(caveat|stdout|stderr)>[\s\S]*?<\/local-command-\1>/gi;

/**
 * Claude Code wraps a local command's output (`/context`, `/cost`, `/compact`) in
 * `<local-command-stdout>` and its note about the command in `<local-command-caveat>`; the chat
 * shows the words, never the tags. A caveat alone says nothing and is left out. A «Compacted» is
 * the summary's own output, said with its compact notice, not as a message.
 */
export function localCommandText(text: string): { text: string; compact?: true; system?: true; hidden?: true } {
  // Only a message made of these blocks is the CLI's: a person who quotes one keeps the message.
  if (text.replace(LOCAL_BLOCK, '').trim()) return { text: text.trim() };
  const plain = text.replace(/<local-command-caveat>[\s\S]*?<\/local-command-caveat>/gi, '').trim();
  let compact = false;
  let found = false;
  const cleaned = plain.replace(/<local-command-(stdout|stderr)>([\s\S]*?)<\/local-command-\1>/gi, (_all, kind: string, body: string) => {
    found = true;
    if (kind.toLowerCase() === 'stdout' && /^Compacted\b/i.test(body.trim())) compact = true;
    return body.trim();
  }).trim();
  if (compact) return { text: cleaned, compact: true };
  if (found) return { text: cleaned, system: true };
  return plain ? { text: plain } : { text: '', hidden: true };
}

/**
 * The name of a local command as Claude Code writes its echo, `<command-name>/context</command-name>`:
 * without the slash, so the chat says «Salida de /context» the same live and read again.
 */
export function localCommandName(text: string): string | undefined {
  if (!/^\s*<command-/.test(text)) return undefined;
  const name = /<command-name>\s*\/?([^<\s]+)/.exec(text)?.[1]?.trim();
  return name || undefined;
}

/** The text the summary leaves after it, `<local-command-stdout>Compacted </local-command-stdout>`. */
export const isCompactOutput = (text: string): boolean => !!localCommandText(text).compact;

function originOf(m: Any): Origin {
  if (m.isSynthetic) return 'system';
  const kind = m.origin?.kind;
  // A task the session scheduled for itself (CronCreate, /loop) firing: «Lo lanzó la tarea programada X».
  if (kind === 'task-notification' && m.origin?.subkind === 'scheduled-trigger') return 'scheduled';
  return kind === 'human' || kind === 'peer' || kind === 'channel' ? kind : 'unknown';
}

const costs = (usage: unknown): Record<string, number> => {
  const out: Record<string, number> = {};
  if (usage && typeof usage === 'object') {
    for (const [model, u] of Object.entries(usage as Record<string, Any>)) out[model] = num(u?.costUSD) ?? 0;
  }
  return out;
};
const sum = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0);

/**
 * Claude Code prices a model it does not know at a guess (`costBasis: unknown`, SDK types): that
 * figure is never shown (spec 6).
 */
const guessed = (usage: unknown): boolean => !!usage && typeof usage === 'object'
  && Object.values(usage as Record<string, Any>).some((u) => u?.costBasis === 'unknown');

function turnCost(m: Any, state: NormalizeState): number | null {
  if (m.model_usage_since_last_result) return sum(costs(m.model_usage_since_last_result));
  if (!m.modelUsage) return null;
  const now = costs(m.modelUsage);
  const before = state.lastModelUsage ?? {};
  state.lastModelUsage = now;
  return Object.entries(now).reduce((acc, [model, c]) => acc + Math.max(0, c - (before[model] ?? 0)), 0);
}

function usageOf(u: Any | undefined): TurnUsage | null {
  if (!u) return null;
  const reasoning = num(u.output_tokens_details?.thinking_tokens);
  return {
    inputTokens: num(u.input_tokens) ?? 0,
    outputTokens: num(u.output_tokens) ?? 0,
    cacheReadTokens: num(u.cache_read_input_tokens) ?? 0,
    cacheCreationTokens: num(u.cache_creation_input_tokens) ?? 0,
    // Inside output_tokens, not a fifth quantity; absent when the provider does not report it.
    ...(reasoning !== undefined ? { reasoningTokens: reasoning } : {}),
  };
}

/**
 * The SDK's own notice that a background task finished: its summary as one line, its
 * XML out of the chat. `only` is true when the message held nothing else, so it is a system notice
 * (`origin: 'system'`) and not something the user wrote.
 */
export function taskNotice(text: string): { text: string; only: boolean } {
  const m = /<task-notification>([\s\S]*?)<\/task-notification>/.exec(text);
  if (!m) return { text, only: false };
  const body = m[1] ?? '';
  const one = (tag: string) => new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`).exec(body)?.[1]?.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() ?? '';
  const line = one('summary') || (one('status') ? `Background task: ${one('status')}` : 'Background task finished');
  const rest = text.replace(m[0], '').trim();
  return { text: rest ? `${line}\n${rest}` : line, only: !rest };
}

/** The call a task came from, when the CLI names it (older ones do not). */
const callOf = (m: Any): { toolUseId?: string } => (str(m.tool_use_id) ? { toolUseId: m.tool_use_id } : {});

export function normalize(msg: unknown, state: NormalizeState): EngineEvent[] {
  if (!msg || typeof msg !== 'object') return [];
  const m = msg as Any;
  switch (m.type) {
    case 'system':
      switch (m.subtype) {
        case 'init': {
          const init: EngineEvent = { type: 'init', sessionId: String(m.session_id ?? ''), model: String(m.model ?? ''), cwd: String(m.cwd ?? ''), permissionMode: String(m.permissionMode ?? 'default') };
          const reason = str(m.startup_failure_reason);
          return reason ? [init, { type: 'error', message: reason, reason }] : [init];
        }
        case 'session_state_changed':
          return m.state === 'idle' || m.state === 'running' || m.state === 'requires_action' ? [{ type: 'state', state: m.state }] : [];
        case 'status':
          return str(m.permissionMode) ? [{ type: 'mode', permissionMode: m.permissionMode }] : [];
        case 'task_started':
          return [{ type: 'task', phase: 'started', taskId: String(m.task_id), ...callOf(m), description: String(m.description ?? '') }];
        case 'task_progress':
          return [{ type: 'task', phase: 'progress', taskId: String(m.task_id), ...callOf(m), description: String(m.summary ?? m.description ?? '') }];
        case 'task_notification':
          return [{ type: 'task', phase: 'done', taskId: String(m.task_id), ...callOf(m), description: String(m.summary ?? ''), status: String(m.status ?? '') }];
        case 'compact_boundary': {
          state.summaryNext = true;
          const auto = m.compact_metadata?.trigger === 'auto';
          state.compactAuto = auto;
          // Its «Compacted» already said the notice (the other order): one compact, one notice.
          if (state.compactSaid) { state.compactSaid = false; delete state.compactAuto; return []; }
          state.compactPending = true;
          const pre = num(m.compact_metadata?.pre_tokens);
          return [{ type: 'compact', ...(pre === undefined ? {} : { preTokens: pre }), ...(auto ? { auto: true as const } : {}) }];
        }
        default:
          return [];
      }
    case 'stream_event': {
      const e = m.event as Any | undefined;
      if (e?.type === 'message_start') {
        state.streamingId = str(e.message?.id);
        if (!m.parent_tool_use_id) state.startUsage = e.message?.usage ?? null;
      }
      // A provider that reports its price sends it with the final usage of each answer, subagents included.
      const charged = e?.type === 'message_delta' ? num(e.usage?.cost) : undefined;
      if (charged !== undefined) state.providerCost = (state.providerCost ?? 0) + charged;
      // Only the main conversation streams into the chat; a subagent's partial text is skipped.
      if (m.parent_tool_use_id) return [];
      if (e?.type === 'message_delta' && state.streamingId) {
        // The answer's own figures: the delta's counts are final and win over the start's.
        const start = state.startUsage;
        state.startUsage = null;
        const u = { ...(start ?? {}), ...(e.usage ?? {}) } as Any;
        const fields = [u.input_tokens, u.output_tokens, u.cache_read_input_tokens, u.cache_creation_input_tokens].map(num);
        if (fields.every((f) => f === undefined)) return [];
        const ev: Extract<EngineEvent, { type: 'message-usage' }> = { type: 'message-usage', messageId: state.streamingId, tokens: fields.reduce<number>((a, f) => a + (f ?? 0), 0) };
        if (charged !== undefined) ev.costUsd = charged;
        state.answerUsage = ev;
        // Its frames already came (another order): now, under them.
        return state.lastAssistantId === ev.messageId ? [ev] : [];
      }
      if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta' && state.streamingId) {
        return [{ type: 'text-delta', messageId: state.streamingId, text: String(e.delta.text ?? '') }];
      }
      return [];
    }
    case 'assistant': {
      const content = Array.isArray(m.message?.content) ? m.message.content : [];
      const blocks: Block[] = [];
      for (const c of content as Any[]) {
        if (c?.type === 'text') blocks.push({ kind: 'text', text: String(c.text ?? '') });
        else if (c?.type === 'thinking') blocks.push({ kind: 'thinking', text: String(c.thinking ?? '') });
        else if (c?.type === 'tool_use') blocks.push({ kind: 'tool_use', id: String(c.id), name: String(c.name), input: c.input, toolCall: claudeToolCall(String(c.name), c.input) });
      }
      const ev: EngineEvent = { type: 'assistant', messageId: String(m.message?.id ?? m.uuid ?? ''), blocks, parentToolUseId: m.parent_tool_use_id ?? null };
      if (str(m.message?.model)) ev.model = m.message.model;
      if (ev.parentToolUseId) return [ev];
      state.lastAssistantId = ev.messageId;
      const usage = state.answerUsage?.messageId === ev.messageId ? state.answerUsage : null;
      const events: EngineEvent[] = usage ? [ev, { ...usage }] : [ev];
      // Structured first: the SDK says what failed, never a stderr guess.
      if (m.error) {
        const status = errorStatus(m.error);
        events.push({ type: 'error', message: errorText(m.error), reason: errorReason(m.error), ...(status !== undefined ? { apiStatus: status } : {}) });
      }
      return events;
    }
    case 'user': {
      const content = m.message?.content;
      const out: EngineEvent[] = [];
      if (Array.isArray(content)) {
        for (const c of content as Any[]) {
          if (c?.type === 'tool_result') out.push({ type: 'tool-result', toolUseId: String(c.tool_use_id), ...toolResultText(textOf(c.content)), isError: !!c.is_error });
        }
      }
      // A summary (spec 6): its text and its «Compacted» are not for the chat; the compact notice says it.
      const body = str(m.origin?.body) ?? textOf(content);
      const local = localCommandText(body);
      // The command is named by its echo (the transcript) or by its run (the live stream); its output
      // is the message after it, which keeps the name for its notice.
      const run = str(m.local_command_run?.command) ?? localCommandName(body);
      if (run) state.localCommand = run.replace(/^\//, '').split(/\s+/)[0];
      else if (!local.system && !local.compact) delete state.localCommand;
      const summary = !!m.isCompactSummary || (!!state.summaryNext && !!m.isSynthetic) || m.local_command_run?.command === 'compact';
      state.summaryNext = false;
      // The summary's own «Compacted», with or without its boundary and whatever the field order: one notice.
      if (local.compact) {
        const auto = state.compactAuto;
        delete state.compactAuto;
        delete state.localCommand;
        if (state.compactPending) { state.compactPending = false; return out; }
        state.compactSaid = true;
        return [...out, { type: 'compact', ...(auto ? { auto: true as const } : {}) }];
      }
      const command = commandText(local.text);
      // The summary's own /compact echo, when its boundary already came: one notice, no echo.
      if (state.compactPending && !summary && /^\/compact(\s|$)/.test(command)) return out;
      // The summary, its /compact line and its caveat keep the pending notice; a real message settles it.
      if (!summary && !local.hidden && !/^\/compact(\s|$)/.test(command)) { delete state.compactPending; delete state.compactSaid; delete state.compactAuto; }
      const notice = taskNotice(command);
      const text = summary || local.hidden ? '' : notice.text;
      if (text) {
        const ev: EngineEvent = { type: 'user', messageId: str(m.uuid) ?? null, text, origin: local.system || notice.only ? 'system' : originOf(m), replay: !!m.isReplay };
        // A local command's output says which command: «Salida de /context», never its raw tags.
        if (local.system && state.localCommand) ev.localCommand = state.localCommand;
        if (local.system) delete state.localCommand;
        if (str(m.origin?.name)) ev.fromName = m.origin.name;
        else if (str(m.origin?.fireReason)) ev.fromName = String(m.origin.fireReason).slice(0, 200);
        if (str(m.parent_tool_use_id)) ev.parentToolUseId = m.parent_tool_use_id;
        const at = str(m.timestamp) ? Date.parse(m.timestamp) : NaN;
        if (Number.isFinite(at)) ev.at = at;
        out.push(ev);
      }
      return out;
    }
    case 'result': {
      // A «Compacted» said on its own is one notice, and the turn it ends is done with it.
      state.compactSaid = false;
      delete state.compactAuto;
      delete state.localCommand;
      const computed = turnCost(m, state);
      const charged = state.providerCost;
      state.providerCost = null;
      const source = charged !== null ? 'provider' : guessed(m.model_usage_since_last_result ?? m.modelUsage) ? 'none' : computed === null ? 'none' : 'claude';
      const status = num(m.api_error_status);
      const failureReason = str(m.startup_failure_reason);
      const ok = m.subtype === 'success' && !m.is_error;
      // Cut by Claude Code (a stop, or a message sent «now»): taken over when a message waits behind it.
      const cut = !ok && (m.terminal_reason === 'aborted_streaming' || m.terminal_reason === 'aborted_tools');
      const end = cut ? ((num(m.queued_turn_count) ?? 0) > 0 ? 'superseded' as const : 'stopped' as const) : undefined;
      // A failure's own words: `result` of an error result, else its `errors`; never the answer.
      const errors = Array.isArray(m.errors) ? (m.errors as unknown[]).filter((x): x is string => typeof x === 'string' && !!x.trim()) : [];
      const error = ok || cut ? undefined : m.subtype === 'success' ? str(m.result) : errors.length ? errors.join('\n') : undefined;
      return [{
        type: 'result',
        ok,
        subtype: String(m.subtype ?? ''),
        text: m.is_error ? null : str(m.result) ?? null,
        ...(end ? { end } : {}),
        ...(error ? { error } : {}),
        durationMs: num(m.duration_ms) ?? 0,
        turnCostUsd: source === 'provider' ? charged : source === 'claude' ? computed : null,
        usage: usageOf(m.usage),
        costSource: source,
        ...(status !== undefined ? { apiStatus: status } : {}),
        ...(failureReason ? { failureReason } : {}),
      }];
    }
    case 'rate_limit_event': {
      const i = m.rate_limit_info as Any | undefined;
      if (!i || !['allowed', 'allowed_warning', 'rejected'].includes(i.status)) return [];
      const ev: EngineEvent = { type: 'rate-limit', status: i.status };
      if (num(i.resetsAt) !== undefined) ev.resetsAt = i.resetsAt;
      if (str(i.rateLimitType)) ev.limitType = i.rateLimitType;
      if (num(i.utilization) !== undefined) ev.utilization = i.utilization;
      // Extra usage: whether this request ran on it (the SDK sends isUsingOverage; overageInUse
      // when it comes), and whether it is on at all. They decide what holds and what lifts a limit.
      const inUse = typeof i.overageInUse === 'boolean' ? i.overageInUse : typeof i.isUsingOverage === 'boolean' ? i.isUsingOverage : undefined;
      if (inUse !== undefined) ev.overageInUse = inUse;
      if (['allowed', 'allowed_warning', 'rejected'].includes(i.overageStatus)) ev.overageStatus = i.overageStatus;
      if (str(i.overageDisabledReason)) ev.overageDisabledReason = i.overageDisabledReason;
      return [ev];
    }
    default:
      return [];
  }
}

/** A normalizer with its own state, one per live query. */
export function createNormalizer(): (msg: unknown) => EngineEvent[] {
  const state: NormalizeState = { lastModelUsage: null, providerCost: null };
  return (msg) => normalize(msg, state);
}
