import type * as Acp from '@agentclientprotocol/sdk';
import type { EngineEvent, ToolCallDetail, ToolCallView, TurnUsage } from '../../shared/events.ts';
import type { ToolCallContent, ToolCallLocation, ToolKind, Usage } from '../../shared/acp.ts';
import { TOOL_KINDS } from '../../shared/acp.ts';
import { EXPORT_FILE_TOOL, SHOW_FILE_TOOL, battutaAnswer } from '../../shared/show-file.ts';
import type { AcpDescriptor } from './descriptor.ts';

/**
 * ACP's session updates into Battuta's events (spec 3). ACP says less than Claude Code about a
 * turn, so the translator adds what the chat needs: the final message of each run of text, the
 * result of the turn and its cost. A tool call's view is ACP's own, field for field; what is read from
 * its raw input is only a command it carries (so that a change that also runs a command is never taken
 * for a plain edit), with the folder it runs in and what it is for.
 */

/** The most of a tool's output one event carries; the rest is cut, as with Claude Code. */
const RESULT_MAX = 100_000;
/** What an answer, a thought or a diff keeps: an agent cannot grow the page's memory without end. */
const TEXT_MAX = 1_000_000;

/** Its meta field is read only for the keys in the register (extensions.ts). */
type ToolFields = Pick<Acp.ToolCallUpdate, 'kind' | 'title' | 'locations' | 'content' | 'rawInput'> & { _meta?: unknown };

const fields = (rawInput: unknown): Record<string, unknown> | undefined => (rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput) ? rawInput as Record<string, unknown> : undefined);

/** The field names agents give a command (OpenCode's `command`; others' `cmd`, `script`). */
const COMMAND_FIELDS = ['command', 'cmd', 'script'] as const;

/** A command in an agent's raw input, whatever the agent calls its tool and the field. */
function commandOf(rawInput: unknown): string | undefined {
  const f = fields(rawInput);
  for (const k of COMMAND_FIELDS) {
    const c = f?.[k];
    if (typeof c === 'string') return c;
    if (Array.isArray(c) && c.length && c.every((x) => typeof x === 'string')) return c.join(' ');
  }
  return undefined;
}

/** The folder a command runs in (OpenCode's `workdir`, others' `cwd`). */
function workdirOf(rawInput: unknown): string | undefined {
  const f = fields(rawInput);
  const d = f?.workdir ?? f?.cwd;
  return typeof d === 'string' ? d : undefined;
}

/** What a command is for, when the agent says it (OpenCode's bash `description`); one short line at most. */
function descriptionOf(rawInput: unknown): string | undefined {
  const d = fields(rawInput)?.description;
  return typeof d === 'string' && d.trim() ? d.slice(0, 500) : undefined;
}

/**
 * What a fetch or a search went out with (OpenCode's `webfetch` `url`, a search's `query`), as Claude
 * Code's translator gives it: what Battuta writes in a held project's log of what left the computer.
 */
function webOf(rawInput: unknown): { url?: string; query?: string } {
  const f = fields(rawInput);
  const url = typeof f?.url === 'string' && /^https?:\/\//i.test(f.url) ? f.url.slice(0, 2048) : undefined;
  const query = typeof f?.query === 'string' && f.query.trim() ? f.query.slice(0, 500) : undefined;
  return { ...(url ? { url } : {}), ...(query ? { query } : {}) };
}

/**
 * ACP's tool call as Battuta's view: its own kind, title, files and changes; never invented. The
 * subagent behind it, only by the descriptor's reader of its meta (`subagentOf`); without one, ignored.
 */
export function viewFromAcp(t: ToolFields, prev?: ToolCallView, subagentOf?: AcpDescriptor['subagentOf']): ToolCallView {
  const kind: ToolKind = t.kind && (TOOL_KINDS as readonly string[]).includes(t.kind) ? t.kind : prev?.kind ?? 'other';
  // An empty list is no news: OpenCode announces a call empty and fills it in an update.
  const locations: ToolCallLocation[] | undefined = t.locations?.length ? t.locations.filter((l) => typeof l.path === 'string').map((l) => ({ path: l.path, ...(typeof l.line === 'number' ? { line: l.line } : {}) })) : prev?.locations;
  const fromContent = t.content?.flatMap((c): ToolCallContent[] => (c.type === 'diff' && typeof c.path === 'string' && typeof c.newText === 'string'
    ? [{ type: 'diff', path: c.path, oldText: c.oldText == null ? null : c.oldText.slice(0, TEXT_MAX), newText: c.newText.slice(0, TEXT_MAX) }]
    : []));
  const diffs = fromContent?.length ? fromContent : prev?.content;
  const command = commandOf(t.rawInput) ?? prev?.detail?.command;
  const workdir = command !== undefined ? workdirOf(t.rawInput) ?? prev?.detail?.workdir : undefined;
  const byAgent = subagentOf?.(t._meta)?.slice(0, 120) ?? prev?.detail?.byAgent;
  // What a command is for, in a line (OpenCode's bash `description`): its short title, as Claude Code's.
  const description = command !== undefined ? descriptionOf(t.rawInput) ?? prev?.detail?.description : undefined;
  const web = kind === 'fetch' ? webOf(t.rawInput) : {};
  const detail: ToolCallDetail = {
    ...prev?.detail, ...web, ...(command !== undefined ? { command } : {}), ...(description !== undefined ? { description } : {}),
    ...(workdir !== undefined ? { workdir } : {}), ...(byAgent !== undefined ? { byAgent } : {}),
  };
  return {
    kind,
    title: (t.title ?? prev?.title ?? kind).slice(0, 300),
    ...(locations?.length ? { locations } : {}),
    ...(diffs?.length ? { content: diffs } : {}),
    ...(Object.keys(detail).length ? { detail } : {}),
  };
}

/** The text a tool's result shows: its text content, or its raw output. */
export function resultText(t: Pick<Acp.ToolCallUpdate, 'content' | 'rawOutput'>): string {
  const texts = (t.content ?? []).flatMap((c) => (c.type === 'content' && c.content.type === 'text' ? [c.content.text] : []));
  if (texts.length) return texts.join('\n');
  if (t.rawOutput === undefined || t.rawOutput === null) return '';
  return typeof t.rawOutput === 'string' ? t.rawOutput : JSON.stringify(t.rawOutput);
}

/** The most cards one wrapping call gives. */
const WRAPPED_CARDS_MAX = 20;
const ANSWER_START = 'shown: v2 ';

/**
 * Battuta's answers in what a wrapping call returned, each whole: the answer itself; the JSON of what
 * its code returned (`Promise.allSettled`, an object, an array), its strings that are answers; or its
 * logged lines, each answer from its first line to the next one. Each one checked (`battutaAnswer`),
 * at most WRAPPED_CARDS_MAX.
 */
export function battutaAnswersIn(text: string): string[] {
  const out: string[] = [];
  const take = (s: string) => { if (out.length < WRAPPED_CARDS_MAX && battutaAnswer(s)) out.push(s); };
  const walk = (v: unknown, depth: number): void => {
    if (depth > 8 || out.length >= WRAPPED_CARDS_MAX) return;
    if (typeof v === 'string') { if (v.startsWith(ANSWER_START)) take(v); return; }
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    if (v && typeof v === 'object') for (const x of Object.values(v)) walk(x, depth + 1);
  };
  /** A piece of JSON (a whole result, or one logged line): its strings that are answers; false when it is not JSON. */
  const json = (piece: string): boolean => { try { walk(JSON.parse(piece), 0); return true; } catch { return false; } };
  const t = text.trim();
  if (/^[[{"]/.test(t) && json(t)) return out;
  // Its lines: an answer written as it is (from its first line to the next answer or JSON), or a logged
  // value written as JSON on one line (a string, an object, a list).
  let current: string[] | null = null;
  const flush = () => { if (current) take(current.join('\n')); current = null; };
  for (const line of text.split('\n')) {
    if (line.startsWith(ANSWER_START)) { flush(); current = [line]; continue; }
    if (/^[[{"]/.test(line) && line.includes(ANSWER_START)) { flush(); json(line); continue; }
    current?.push(line);
  }
  flush();
  return out;
}

/** The calls of Battuta's tools a wrapping call says it made (OpenCode: `rawOutput.metadata.toolCalls`), in order. */
function innerCalls(raw: unknown): { tool: 'show_file' | 'export_file'; path: string; caption: string }[] {
  const list = (raw as { metadata?: { toolCalls?: unknown } } | null)?.metadata?.toolCalls;
  if (!Array.isArray(list)) return [];
  return list.flatMap((c: unknown) => {
    const x = c as { tool?: unknown; status?: unknown; input?: { path?: unknown; caption?: unknown } };
    const tool = typeof x.tool === 'string' ? /(?:^|[._])(show_file|export_file)$/.exec(x.tool)?.[1] : undefined;
    if (!tool || x.status === 'error' || typeof x.input?.path !== 'string') return [];
    return [{ tool: tool as 'show_file' | 'export_file', path: x.input.path, caption: typeof x.input.caption === 'string' ? x.input.caption : '' }];
  });
}

const empty = (v: unknown) => v === undefined || v === null || (typeof v === 'object' && Object.keys(v as object).length === 0);

interface Tool {
  /** The name the card and the chat show. It may fall back to the agent's title. */
  name: string;
  /** The tool's programmatic name as the agent gave it, alone: never a title. Permissions use this one. */
  toolName: string;
  input: unknown;
  view: ToolCallView;
  drawn: boolean;
  done: boolean;
}

/** One session's translation, turn after turn. */
export class AcpTranslator {
  private turn = 0;
  private part = 0;
  private text = '';
  private thinking = '';
  private lastText = '';
  private startedAt = 0;
  private readonly tools = new Map<string, Tool>();
  /** The last usage_update: how full the context is, and what the session has cost so far. */
  usage: { used: number; size: number; cost: { amount: number; currency: string } | null } | null = null;
  /**
   * False from a summary's `completed` until the next `usage_update`: the measure it left is the one
   * from before the summary, and will not be known again until the assistant reports it (engine.ts).
   */
  private measureKnown = true;
  private costAtStart: number | null = null;
  /** What the session had cost in dollars before this process: 0 for a new one, null when unknown. */
  private costBase: number | null = 0;
  commands: { name: string; description: string }[] = [];
  /** While the agent tells a loaded conversation again: its updates fill the chat as a replay. */
  replaying = false;
  /** A replay Battuta already has: told by the agent, nothing drawn. */
  muted = false;
  configOptions: Acp.SessionConfigOption[] = [];
  private readonly emit: (e: EngineEvent) => void;
  private readonly now: () => number;
  private readonly launch: string;
  private readonly cards: AcpDescriptor['battutaCards'];
  private readonly subagentOf: AcpDescriptor['subagentOf'];
  private readonly compactionOf: AcpDescriptor['compactionOf'];
  /**
   * The context before a summary under way, kept from its `started` (the measure may move by its end);
   * undefined when no summary is under way, null when the measure was already unknown.
   */
  private compactPre: number | null | undefined = undefined;
  /** The summary under way was started by the agent itself. */
  private compactAuto = false;

  constructor(emit: (e: EngineEvent) => void, now: () => number = Date.now, launch = '0', cards?: AcpDescriptor['battutaCards'], subagentOf?: AcpDescriptor['subagentOf'], compactionOf?: AcpDescriptor['compactionOf']) { this.emit = (e) => { if (!this.muted) emit(e); }; this.now = now; this.launch = launch; this.cards = cards; this.subagentOf = subagentOf; this.compactionOf = compactionOf; }

  private messageId(): string { return this.replaying ? `acp-${this.launch}-replay-${this.part}` : `acp-${this.launch}-${this.turn}-${this.part}`; }

  /** A permission request's description of a call: noted, and its card brought up to date if drawn. */
  refresh(t: Acp.ToolCallUpdate): Tool {
    const before = this.tools.get(t.toolCallId);
    const snapshot = before ? { ...before } : undefined;
    const tool = this.noteTool(t);
    if (tool.drawn) this.draw(t.toolCallId, snapshot);
    return tool;
  }

  /**
   * A resumed conversation: what it had cost before, as kept by Battuta (null when unknown). The
   * agent's next total includes it, so its first turn is counted from there and not from nothing.
   */
  resumedAt(costSoFar: number | null): void {
    this.costBase = costSoFar !== null && Number.isFinite(costSoFar) && costSoFar >= 0 ? costSoFar : null;
  }

  /** A turn starts: what it costs is counted from here (from the base, before the first report). */
  startTurn(): void {
    this.turn++;
    this.part = 0;
    this.startedAt = this.now();
    const cost = this.usage?.cost;
    this.costAtStart = !cost ? this.costBase : cost.currency === 'USD' ? cost.amount : null;
  }

  /**
   * How full the context is, as its last `usage_update` said: null while there is none, while its
   * size is 0 (a model that gives no measure) and right after a summary, until the new one arrives.
   */
  measure(): { used: number; max: number; percent: number } | null {
    const u = this.usage;
    if (!this.measureKnown || !u || u.size <= 0) return null;
    return { used: u.used, max: u.size, percent: Math.round((u.used / u.size) * 100) };
  }

  /** A run of text or thinking ends (a tool call comes, or the turn ends): its final message. */
  private flush(): void {
    const blocks: Extract<EngineEvent, { type: 'assistant' }>['blocks'] = [];
    if (this.thinking.trim()) blocks.push({ kind: 'thinking', text: this.thinking });
    if (this.text.trim()) blocks.push({ kind: 'text', text: this.text });
    if (blocks.length) this.emit({ type: 'assistant', messageId: this.messageId(), parentToolUseId: null, blocks, ...(this.replaying ? { replay: true as const } : {}) });
    if (this.text.trim()) this.lastText = this.text;
    this.text = '';
    this.thinking = '';
    this.part++;
  }

  /** The tool call as the agent describes it now (a permission request may come before its card). */
  noteTool(t: Acp.ToolCallUpdate): Tool {
    const prev = this.tools.get(t.toolCallId);
    const tool: Tool = {
      name: t.name ?? prev?.name ?? t.title ?? prev?.view.title ?? 'tool',
      // A title is text the model writes: it may say «battuta_run_tool» on a shell. The programmatic
      // name is what a permission decides by; nothing else.
      toolName: t.name ?? prev?.toolName ?? '',
      input: !empty(t.rawInput) ? t.rawInput : prev?.input ?? {},
      view: viewFromAcp(t, prev?.view, this.subagentOf),
      drawn: prev?.drawn ?? false, done: prev?.done ?? false,
    };
    this.tools.set(t.toolCallId, tool);
    return tool;
  }

  /** Its card: drawn once, and brought up to date as the agent fills it in. */
  private draw(id: string, before?: Tool): void {
    const t = this.tools.get(id)!;
    if (!t.drawn) {
      this.flush();
      t.drawn = true;
      this.emit({ type: 'assistant', messageId: `tool-${id}`, parentToolUseId: null, blocks: [{ kind: 'tool_use', id, name: t.name, input: t.input, toolCall: t.view }] });
      return;
    }
    if (before && (JSON.stringify(before.view) !== JSON.stringify(t.view) || JSON.stringify(before.input) !== JSON.stringify(t.input))) {
      this.emit({ type: 'tool-update', toolUseId: id, input: t.input, toolCall: t.view });
    }
  }

  /** The loaded conversation was told: what it said last is not a turn of now. */
  endReplay(): void {
    this.flush();
    this.replaying = false;
    this.muted = false;
    this.lastText = '';
    this.part = 0;
  }

  update(u: Acp.SessionUpdate): void {
    switch (u.sessionUpdate) {
      case 'user_message_chunk':
        // Only when a loaded conversation is told again: the person's messages of then.
        if (this.replaying && u.content.type === 'text') { this.flush(); this.emit({ type: 'user', messageId: null, text: u.content.text, origin: 'human', replay: true }); }
        break;
      case 'agent_message_chunk':
        if (u.content.type === 'text') {
          const part = u.content.text.slice(0, Math.max(0, TEXT_MAX - this.text.length));
          if (!part) break;
          this.text += part;
          if (!this.replaying) this.emit({ type: 'text-delta', messageId: this.messageId(), text: part });
        }
        break;
      case 'agent_thought_chunk':
        if (u.content.type === 'text') this.thinking += u.content.text.slice(0, Math.max(0, TEXT_MAX - this.thinking.length));
        break;
      case 'tool_call':
      case 'tool_call_update': {
        const before = this.tools.get(u.toolCallId);
        const snapshot = before ? { ...before, view: before.view, input: before.input } : undefined;
        this.noteTool(u);
        this.draw(u.toolCallId, snapshot);
        this.finishTool(u);
        break;
      }
      case 'usage_update':
        this.usage = { used: u.used, size: u.size, cost: u.cost ? { amount: u.cost.amount, currency: u.cost.currency } : null };
        this.measureKnown = true;
        break;
      case 'available_commands_update':
        this.commands = u.availableCommands.map((c) => ({ name: c.name, description: c.description }));
        break;
      case 'config_option_update': {
        this.configOptions = u.configOptions;
        const model = currentValue(u.configOptions, 'model');
        if (model) this.emit({ type: 'model', model });
        break;
      }
      case 'session_info_update': {
        // Told again while the loaded conversation is replayed (session/load): it is a summary of the
        // past, not of now, and the chat says nothing (Battuta's record already keeps its notice).
        if (this.replaying) break;
        // A summary of the conversation (OpenCode's `opencode/compaction`): the chat says it once, when
        // it is done, with the context it had before — the same `compact` Claude Code gives. The measure
        // may already be the smaller one by then, so it is kept from the start.
        const how = this.compactionOf?.(u._meta);
        if (how?.status === 'started') {
          // Only a measure that is known: after another summary it is unknown until the agent reports
          // the new one, and the old number would be a lie (a second summary in a row says none).
          this.compactPre = this.measureKnown ? this.usage?.used ?? null : null;
          this.compactAuto = how.auto === true;
        } else if (how?.status === 'completed') {
          const pre = this.compactPre === undefined ? (this.measureKnown ? this.usage?.used ?? null : null) : this.compactPre;
          const auto = this.compactAuto || how.auto === true;
          this.emit({ type: 'compact', ...(typeof pre === 'number' ? { preTokens: pre } : {}), ...(auto ? { auto: true as const } : {}) });
          this.compactPre = undefined;
          this.compactAuto = false;
          // The measure that came last is the one from before the summary: unknown until the agent
          // reports the new one (the turn after, in OpenCode 2.3), never shown as the measure of now.
          this.measureKnown = false;
        } else if (how?.status === 'failed' || how?.status === 'cancelled') {
          this.compactPre = undefined;
          this.compactAuto = false;
        }
        break;
      }
      default:
        // plan, mode and the rest: not drawn yet (a plan has no event in Battuta yet).
        break;
    }
  }

  private finishTool(u: Pick<Acp.ToolCallUpdate, 'toolCallId' | 'status' | 'content' | 'rawOutput'>): void {
    const t = this.tools.get(u.toolCallId);
    if (!t || t.done || (u.status !== 'completed' && u.status !== 'failed')) return;
    t.done = true;
    const text = resultText(u);
    if (u.status === 'completed') this.cardOf(u.toolCallId, t, text);
    this.emit({ type: 'tool-result', toolUseId: u.toolCallId, text: text.slice(0, RESULT_MAX), isError: u.status === 'failed', ...(text.length > RESULT_MAX ? { cut: true as const } : {}) });
    if (u.status === 'completed') this.wrappedCards(u.toolCallId, t, text, u.rawOutput);
  }

  /**
   * A call this agent's traits say is Battuta's `show_file` or `export_file` (by the name it gives
   * them, or a call that wraps them), whose answer is Battuta's: it takes the name the chat draws a card
   * by, marked `via` its own name, with the path Battuta found and the caption it was given.
   */
  private cardOf(id: string, t: Tool, text: string): void {
    const tool = this.cards?.names[t.name];
    const target = tool ? battutaAnswer(text) : null;
    if (!tool || !target) return;
    const given = (t.input && typeof t.input === 'object' ? t.input : {}) as Record<string, unknown>;
    const caption = typeof given['caption'] === 'string' ? given['caption'] : '';
    this.emit({ type: 'tool-update', toolUseId: id, name: tool === 'show_file' ? SHOW_FILE_TOOL : EXPORT_FILE_TOOL, input: { path: target.path, caption, via: t.name } });
  }

  /**
   * A call of the agent's own that wraps others (OpenCode's code mode, `execute`): each of Battuta's
   * answers in what it returned (`battutaAnswersIn`: the answer itself, the JSON of what the code
   * returned, or the lines it logged) is a card of its own, after the call, which stays a call. Its
   * caption, when the agent says which calls it made (`rawOutput.metadata.toolCalls`, OpenCode's).
   */
  private wrappedCards(id: string, t: Tool, text: string, raw: unknown): void {
    if (!this.cards?.wrappers.includes(t.name)) return;
    const answers = battutaAnswersIn(text);
    if (!answers.length) return;
    const made = innerCalls(raw);
    answers.forEach((answer, n) => {
      const target = battutaAnswer(answer)!;
      // The inner call of that file (its path ends with the one Battuta found), else the one at its place.
      const call = made.find((c) => c.path === target.path || c.path.endsWith(`/${target.path}`)) ?? made[n];
      const card = `${id}:card:${n}`;
      this.emit({ type: 'assistant', messageId: `tool-${card}`, parentToolUseId: null, blocks: [{ kind: 'tool_use', id: card, name: call?.tool === 'export_file' ? EXPORT_FILE_TOOL : SHOW_FILE_TOOL, input: { path: target.path, caption: call?.caption ?? '', via: t.name } }] });
      this.emit({ type: 'tool-result', toolUseId: card, text: answer.slice(0, RESULT_MAX), isError: false });
    });
  }

  /**
   * The turn ended with this stop reason: the last message and the turn's result. `usage` is the
   * `usage` of `session/prompt`'s answer, as the agent sent it (unchecked). `error`: the words of the
   * agent's error when the prompt failed, kept apart from the answer. Battuta's own reasons
   * `superseded` (a message waiting behind it takes its place) and `stopped` (cut, nothing known to
   * wait), and ACP's `refusal`, are said as such.
   */
  endTurn(stopReason: string, usage?: unknown, error?: string): void {
    this.flush();
    const cost = this.usage?.cost;
    // Only dollars add up in Uso; a cost in another currency is not a zero (spec 6). A total that went
    // down (another conversation's, or one Battuta did not see) gives no price, never a negative one.
    const delta = cost?.currency === 'USD' && this.costAtStart !== null ? cost.amount - this.costAtStart : null;
    const turnCostUsd = delta !== null && delta >= 0 ? delta : null;
    this.emit({
      type: 'result', ok: stopReason === 'end_turn' || stopReason === 'max_tokens' || stopReason === 'max_turn_requests', subtype: stopReason,
      text: this.lastText || null,
      ...(stopReason === 'superseded' ? { end: 'superseded' as const } : stopReason === 'stopped' ? { end: 'stopped' as const } : stopReason === 'refusal' ? { end: 'refused' as const } : {}),
      ...(error ? { error } : {}), durationMs: this.now() - this.startedAt, turnCostUsd, usage: usageFromAcp(usage),
      costSource: turnCostUsd !== null ? 'provider' : 'none',
      // The session's running total, kept so a resumed conversation counts its next turn from it.
      ...(cost?.currency === 'USD' && Number.isFinite(cost.amount) && cost.amount >= 0 ? { sessionCostUsd: cost.amount } : {}),
      // A cost the agent gave in another currency: said as such, never taken for «no cost».
      ...(cost && cost.currency !== 'USD' ? { costCurrency: cost.currency } : {}),
    });
    this.lastText = '';
  }
}

/** A token count as ACP says it: a whole number, finite and not negative. */
const count = (x: unknown): number | undefined => (typeof x === 'number' && Number.isSafeInteger(x) && x >= 0 ? x : undefined);

/**
 * ACP's `usage` of a turn (unstable in ACP v1: `Usage` in src/shared/acp.ts) as Battuta keeps it:
 * the thought inside the output, as Claude reports it. Without valid input and output counts the
 * turn is «not reported» (null), never zeros; an optional count that is not one is left out, and
 * `totalTokens` is never read (the parts are summed where a total is needed).
 */
export function usageFromAcp(u: unknown): TurnUsage | null {
  if (!u || typeof u !== 'object' || Array.isArray(u)) return null;
  const f = u as Partial<Record<keyof Usage, unknown>>;
  const input = count(f.inputTokens);
  const output = count(f.outputTokens);
  if (input === undefined || output === undefined) return null;
  const thought = count(f.thoughtTokens);
  return {
    inputTokens: input,
    outputTokens: output + (thought ?? 0),
    cacheReadTokens: count(f.cachedReadTokens) ?? 0,
    cacheCreationTokens: count(f.cachedWriteTokens) ?? 0,
    ...(thought !== undefined ? { reasoningTokens: thought } : {}),
  };
}

/** The current value of the agent's option of that category (model, mode, the effort's). */
export function currentValue(options: Acp.SessionConfigOption[] | null | undefined, category: string): string | null {
  const o = (options ?? []).find((x) => x.category === category);
  if (!o || !('currentValue' in o)) return null;
  const v = (o as { currentValue?: unknown }).currentValue;
  return typeof v === 'string' ? v : null;
}

/** The values an option offers, each with its name. */
export function optionList(o: Acp.SessionConfigOption): { value: string; name: string; description?: string | null }[] {
  const raw = (o as { options?: unknown }).options;
  if (!Array.isArray(raw)) return [];
  // Options may come grouped.
  return raw.flatMap((x: unknown) => {
    const v = x as { value?: unknown; name?: unknown; description?: string | null; options?: unknown[] };
    if (Array.isArray(v.options)) return v.options as { value: string; name: string; description?: string | null }[];
    return typeof v.value === 'string' ? [{ value: v.value, name: String(v.name ?? v.value), description: v.description ?? null }] : [];
  });
}
export const optionValues = (o: Acp.SessionConfigOption) => optionList(o).map((x) => x.value);
