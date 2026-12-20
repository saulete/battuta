import type { Block, EngineEvent, Origin, ToolCallView, TurnEnd } from './events.ts';
import type { SkillDraft, SessionDraft } from './api.ts';
import { composeDetail } from './startup.ts';

/** What the chat shows. Built by one pure reducer, the same on the server and in the page. */
export type ChatItem =
  | { kind: 'user'; id: string; text: string; origin: Origin; fromName?: string; pending: boolean; failed?: boolean; /** When it was written (ms), when known. */ at?: number; /** Battuta's own (a prepared restart's, spec 5), not Claude Code's. */ battuta?: true; /** On its way, but the engine took it: it can no longer be withdrawn. */ taken?: true; /** Another session's, written into the running turn (a «now», spec 6). */ joined?: true; /** A local command's output: the command it came from, for its notice. */ localCommand?: string }
  /** `model`: what the message itself says it was written with, when it says it. */
  | { kind: 'assistant'; id: string; text: string; streaming: boolean; model?: string; /** That answer's own figures, when the live stream gave them. */ usage?: { tokens: number; costUsd?: number } }
  | { kind: 'thinking'; id: string; text: string }
  /** `toolCall`: the neutral view the page draws by (spec 3); `name` and `input` are the assistant's own. */
  | { kind: 'tool'; id: string; name: string; input: unknown; toolCall?: ToolCallView; running: boolean; result?: { text: string; isError: boolean; cut?: true }; parentToolUseId?: string }
  /**
   * `toolUseId`: the call that started it, when known; the chat draws it on that call's row.
   * `description` is its latest words (how it ended, once it did); `startedAs`, what it was called
   * when it started, kept when those words changed.
   */
  | { kind: 'task'; id: string; toolUseId?: string; description: string; startedAs?: string; status: string }
  | { kind: 'turn'; id: string; ok: boolean; subtype: string; costUsd: number | null; durationMs: number; costSource?: 'provider' | 'claude' | 'plan' | 'none'; tokens?: number | null; end?: TurnEnd }
  | { kind: 'notice'; id: string; notice: 'compact' | 'limit' | 'limit-warning' | 'error' | 'info' | 'startup' | 'folder-trust'; text?: string; at?: number; code?: import('./api.ts').StartupCode; vars?: Record<string, string>; detail?: string; /** A compact notice: whether Battuta asked for it, and whether the assistant did it by itself. */ by?: 'battuta'; auto?: true }
  /**
   * The proposal cards: `restored` when Battuta drew it again from the transcript after a restart:
   * «transcript» with its proposal's id, «old» from a call that did not carry one.
   */
  | { kind: 'proposal'; id: string; routine: RoutineDraft; status: 'waiting' | 'created' | 'discarded'; restored?: 'transcript' | 'old' }
  /** A skill for the Library a session proposed with propose_skill: saved or not by the user. */
  | { kind: 'skill-proposal'; id: string; skill: SkillDraft; status: 'waiting' | 'saved' | 'discarded'; restored?: 'transcript' | 'old' }
  /** A session that would answer to this one, proposed with propose_session (spec 6): launched or not by the user. */
  | { kind: 'session-proposal'; id: string; draft: SessionDraft; status: 'waiting' | 'launched' | 'discarded'; sessionId?: string; restored?: 'transcript' | 'old' }
  | { kind: 'ask'; id: string; ask: AskKind; toolName: string; input: Record<string, unknown>; toolCall?: ToolCallView; rule: string | null; acceptEdits: boolean; outside?: string[]; source?: PageSourceCard; sources?: PageSourceGroup[]; status: 'waiting' | AskOutcome; note?: string };

export type AskKind = 'permission' | 'question' | 'plan';
/** A routine a session proposes with Battuta's tool (spec 6): the user creates it or not. */
export interface RoutineDraft {
  name: string; kind: 'ai' | 'script' | 'flow'; schedule: string; prompt?: string; command?: string[]; notify?: 'problems' | 'files' | 'always'; missed?: 'once' | 'skip'; replaces?: string;
  /** A flow: its folder's name in `.battuta-project/flujos/` (the card is built by the server, GET …/proposals/:id/flow). */
  flujo?: string;
  /** A flow that takes the place of this AI routine («Pasarla a pasos»): paused when the flow is created. */
  converts?: string;
  /** A change that moves its routine to this other project of the person's (the card says «Pasa al proyecto…»). */
  projectPath?: string;
  /** A flow: who wrote its examples' answers, the user or the session. */
  answers?: 'user' | 'session';
  /** How each run works, as the session suggests it; `why`, its reason. */
  model?: string; effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'; permissionMode?: 'default' | 'acceptEdits' | 'auto' | 'bypassPermissions'; where?: 'main' | 'worktree'; why?: string;
  /** Which assistant runs it; absent, Claude Code. */
  assistant?: 'claude-code' | 'opencode';
  /** A script: what its trial run did; or that it sends something and was not run. */
  tested?: string; sends?: boolean;
  /** An AI routine that launches a recipe of the Library, with the values the session knows. */
  recipe?: import('./api.ts').RoutineRecipeRef;
}
export type AskOutcome = 'allowed' | 'allowed-always' | 'accepted-edits' | 'denied' | 'answered' | 'unanswered' | 'built' | 'built-accepting' | 'revised' | 'cancelled';
/**
 * A page's source as one card asked for it before a page's new sources went on one card (spec 6,
 * «Páginas»): only drawn again, folded, in a chat that has it.
 */
export interface PageSourceCard {
  /** A web address (`connector` is then its origin and `tool` its `GET /path`), a program (`connector` its file, `tool` its command); a connector's tool otherwise. */
  kind?: 'http' | 'script';
  label: string; says: string; system?: string; connector: string; tool: string; arguments: Record<string, unknown>;
  /** The keys a web address or a program names, and whether the person keeps each one (for its origin, or for programs): the card asks for the others. */
  secrets?: { name: string; kept: boolean }[];
}

/**
 * One approval of a page's new sources, all on one card (spec 6, «Páginas»): what is approved (a
 * connector's tool, a web origin, a program), once, with every source of the page that reads through
 * it in the recipe's words; the first one's call is its technical detail.
 */
export interface PageSourceGroup {
  kind: 'connector' | 'http' | 'script';
  /** A connector's id, a web origin, or a program's file. */
  id: string;
  /** A connector's tool; `GET` (any path of the origin) or `POST /path`; a program's command up to its file (`sh scripts/x.sh`), or exact. */
  tool: string;
  /** A program of the project approved with any argument after it; absent, its command exact. */
  anyArgs?: boolean;
  sources: { label: string; says: string; system?: string }[];
  detail: Record<string, unknown>;
  /** The keys it names, and whether the person keeps each one (for its origin, or for programs): the card asks for the others. */
  secrets?: { name: string; kept: boolean }[];
}

export interface AskInput { type: 'ask'; id: string; ask: AskKind; toolName: string; input: Record<string, unknown>; toolCall?: ToolCallView; rule: string | null; acceptEdits: boolean; outside?: string[]; source?: PageSourceCard; sources?: PageSourceGroup[] }
export interface AskDoneInput { type: 'ask-done'; id: string; outcome: AskOutcome; note?: string }

const replaceAt = (items: ChatItem[], i: number, next: ChatItem[]) => [...items.slice(0, i), ...next, ...items.slice(i + 1)];

/**
 * A start-up notice for this failure: added, or, when one already says it in this turn, kept with
 * what the new event adds to its detail (the result can come before the error that carries the
 * stderr, and an API error before the process's exit).
 */
function addStartup(items: ChatItem[], e: { code?: import('./api.ts').StartupCode; vars?: Record<string, string>; detail?: string }): ChatItem[] {
  const code = e.code!;
  if (!recentStartup(items, code)) return [...items, { kind: 'notice', id: `notice-${count(items, 'notice') + 1}`, notice: 'startup', code, ...(e.vars ? { vars: e.vars } : {}), ...(e.detail ? { detail: e.detail } : {}) } as ChatItem];
  if (!e.detail) return items;
  for (let i = items.length - 1; i >= 0; i--) {
    const x = items[i]!;
    if (x.kind === 'user') break;
    if (x.kind === 'notice' && x.notice === 'startup' && x.code === code) {
      const detail = composeDetail(x.detail, e.detail);
      return detail === x.detail ? items : replaceAt(items, i, [{ ...x, detail }]);
    }
  }
  return items;
}

/** A start-up notice already says this in the current turn: the result after its error does not repeat it. */
function recentStartup(items: readonly ChatItem[], code: import('./api.ts').StartupCode): boolean {
  for (let i = items.length - 1; i >= 0; i--) {
    const x = items[i]!;
    if (x.kind === 'user') return false;
    if (x.kind === 'notice') {
      if (x.notice === 'startup' && x.code === code) return true;
      // A warning is not the limit: the rejected event after it still has something new to say.
      if (code === 'limit' && x.notice === 'limit') return true;
    }
  }
  return false;
}
const count = (items: ChatItem[], kind: ChatItem['kind']) => items.filter((i) => i.kind === kind).length;

export function addLocalUser(items: ChatItem[], id: string, text: string, from?: string, battuta?: boolean, at?: number, joined?: boolean, delivered?: boolean): ChatItem[] {
  const when = at === undefined ? {} : { at };
  // An answer from a session that answers to another (spec 6) shows as a message from that session,
  // not as the user's; one of Battuta's own (a prepared restart's, spec 5), as Battuta's.
  if (battuta) return [...items, { kind: 'user', id, text, origin: 'system', battuta: true, pending: !delivered, ...when }];
  return [...items, from ? { kind: 'user', id, text, origin: 'peer', fromName: from, pending: !delivered, ...when, ...(joined ? { joined: true as const } : {}) } : { kind: 'user', id, text, origin: 'human', pending: !delivered, ...when }];
}

/**
 * A block of a message already in the chat: the same tool call, or the same text of the same message.
 * The live stream and a transcript read may bring the same message, in either order.
 */
export function hasBlock(items: readonly ChatItem[], messageId: string, b: Block): boolean {
  if (b.kind === 'tool_use') return items.some((x) => x.kind === 'tool' && x.id === b.id);
  const prefix = `${messageId}#`;
  return items.some((x) => x.kind === (b.kind === 'text' ? 'assistant' : 'thinking') && x.id.startsWith(prefix) && !x.id.endsWith('#live') && (x as { text: string }).text === b.text);
}

type UserItem = Extract<ChatItem, { kind: 'user' }>;
const onItsWay = (x: ChatItem): x is UserItem => x.kind === 'user' && x.pending;

/**
 * The echo of a message the engine took: which messages on their way it delivers, or null
 * when it delivers none of them. Claude Code joins the messages waiting in its queue into one turn
 * and echoes them once, with the texts joined by a line break and the uuid of the last; before
 * that it may echo the first alone. So: the message with that uuid (Battuta's `local-<uuid>`),
 * and those before it whose texts end the joined text in order (others' messages in between are
 * skipped); without a uuid that matches, the same from the last message on its way, or the one
 * with the same text. Each delivered one keeps its own text; the rest on their way went with the
 * queue: taken.
 */
function deliver(items: ChatItem[], messageId: string | null, text: string): ChatItem[] | null {
  const done = new Set<number>();
  let rest = text;
  const fits = (x: UserItem) => {
    if (rest === x.text) { rest = ''; return true; }
    if (!rest.endsWith(`\n${x.text}`)) return false;
    rest = rest.slice(0, rest.length - x.text.length - 1);
    return true;
  };
  const back = (from: number) => {
    for (let i = from; i >= 0 && rest; i--) {
      const x = items[i]!;
      if (!onItsWay(x)) continue;
      // Another session's message in between that is not in the text: skipped, not the end.
      if (fits(x)) done.add(i);
      else if (x.origin === 'human') break;
    }
  };
  const byId = messageId ? items.findIndex((x) => onItsWay(x) && x.id === `local-${messageId}`) : -1;
  if (byId >= 0) {
    done.add(byId);
    const own = items[byId] as UserItem;
    rest = rest.endsWith(own.text) ? rest.slice(0, rest.length - own.text.length).replace(/\n$/, '') : '';
    back(byId - 1);
  } else {
    const last = items.findLastIndex(onItsWay);
    if (last >= 0) back(last);
    if (!done.size) {
      const same = items.findIndex((x) => onItsWay(x) && x.text === text);
      if (same >= 0) done.add(same);
    }
  }
  if (!done.size) return null;
  // The one with the uuid takes the engine's id, so the same message read again is not added twice.
  const delivered = (x: UserItem, i: number): UserItem => {
    const { taken: _, ...rest } = x;
    return { ...rest, pending: false, ...(i === byId && messageId ? { id: messageId } : {}) };
  };
  return items.map((x, i) => done.has(i)
    ? delivered(x as UserItem, i)
    : onItsWay(x) && !x.taken ? { ...x, taken: true as const } : x);
}

export function reduceChat(items: ChatItem[], e: EngineEvent): ChatItem[] {
  switch (e.type) {
    case 'text-delta': {
      const id = `${e.messageId}#live`;
      const i = items.findIndex((x) => x.id === id);
      if (i < 0) return [...items, { kind: 'assistant', id, text: e.text, streaming: true }];
      const cur = items[i] as Extract<ChatItem, { kind: 'assistant' }>;
      return replaceAt(items, i, [{ ...cur, text: cur.text + e.text }]);
    }
    case 'assistant': {
      // A subagent's own messages stay out of the main conversation (their tool calls are kept, hidden).
      if (e.parentToolUseId) {
        const tools = e.blocks.flatMap((b): ChatItem[] => (b.kind === 'tool_use' && !hasBlock(items, e.messageId, b) ? [{ kind: 'tool', id: b.id, name: b.name, input: b.input, ...(b.toolCall ? { toolCall: b.toolCall } : {}), running: true, parentToolUseId: e.parentToolUseId! }] : []));
        return tools.length ? [...items, ...tools] : items;
      }
      const finals: ChatItem[] = [];
      // Claude Code's own lines (an API error, an interruption) say «<synthetic>»: no model wrote them.
      const model = e.model && e.model !== '<synthetic>' ? e.model : null;
      let n = items.filter((x) => x.id.startsWith(`${e.messageId}#`) && !x.id.endsWith('#live')).length;
      for (const b of e.blocks) {
        if (hasBlock(items, e.messageId, b)) continue;
        if (b.kind === 'text' && b.text.trim()) finals.push({ kind: 'assistant', id: `${e.messageId}#${n++}`, text: b.text, streaming: false, ...(model ? { model } : {}) });
        else if (b.kind === 'thinking' && b.text.trim()) finals.push({ kind: 'thinking', id: `${e.messageId}#${n++}`, text: b.text });
        else if (b.kind === 'tool_use') {
          const tool: ChatItem = { kind: 'tool', id: b.id, name: b.name, input: b.input, ...(b.toolCall ? { toolCall: b.toolCall } : {}), running: true };
          if (e.parentToolUseId) tool.parentToolUseId = e.parentToolUseId;
          finals.push(tool);
        }
      }
      const live = items.findIndex((x) => x.id === `${e.messageId}#live`);
      return live >= 0 ? replaceAt(items, live, finals) : [...items, ...finals];
    }
    case 'user': {
      if (e.parentToolUseId) return items;
      // The same line twice (the live stream and a transcript read): once, and it delivers nothing new.
      if (e.messageId && items.some((x) => x.id === e.messageId)) return items;
      if (e.origin === 'human') {
        const delivered = deliver(items, e.messageId, e.text);
        if (delivered) return delivered;
      }
      const item: ChatItem = { kind: 'user', id: e.messageId ?? `user-${count(items, 'user') + 1}`, text: e.text, origin: e.origin, pending: false };
      if (e.fromName) item.fromName = e.fromName;
      if (e.localCommand) item.localCommand = e.localCommand;
      if (e.at !== undefined) item.at = e.at;
      return [...items, item];
    }
    case 'tool-update': {
      const i = items.findIndex((x) => x.kind === 'tool' && x.id === e.toolUseId);
      if (i < 0) return items;
      const cur = items[i] as Extract<ChatItem, { kind: 'tool' }>;
      return replaceAt(items, i, [{ ...cur, ...(e.name ? { name: e.name } : {}), ...(e.input !== undefined ? { input: e.input } : {}), ...(e.toolCall ? { toolCall: e.toolCall } : {}) }]);
    }
    case 'message-usage': {
      // Under the message's last text; a message with only tool calls shows them nowhere.
      const prefix = `${e.messageId}#`;
      let i = -1;
      for (let j = items.length - 1; j >= 0; j--) { const x = items[j]!; if (x.kind === 'assistant' && x.id.startsWith(prefix) && !x.id.endsWith('#live')) { i = j; break; } }
      if (i < 0) return items;
      const usage = e.costUsd === undefined ? { tokens: e.tokens } : { tokens: e.tokens, costUsd: e.costUsd };
      return replaceAt(items, i, [{ ...(items[i] as Extract<ChatItem, { kind: 'assistant' }>), usage }]);
    }
    case 'tool-result': {
      const i = items.findIndex((x) => x.kind === 'tool' && x.id === e.toolUseId);
      if (i < 0) return items;
      return replaceAt(items, i, [{ ...(items[i] as Extract<ChatItem, { kind: 'tool' }>), running: false, result: { text: e.text, isError: e.isError, ...(e.cut ? { cut: true as const } : {}) } }]);
    }
    case 'result': {
      const closed = items.map((x) => (x.kind === 'tool' && x.running ? { ...x, running: false } : x.kind === 'assistant' && x.streaming ? { ...x, streaming: false } : x));
      const u = e.usage;
      const next = [...closed, { kind: 'turn', id: `turn-${count(items, 'turn') + 1}`, ok: e.ok, subtype: e.subtype, costUsd: e.turnCostUsd, durationMs: e.durationMs, ...(e.end ? { end: e.end } : {}), ...(e.costSource ? { costSource: e.costSource } : {}), ...(u ? { tokens: u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheCreationTokens } : {}) } as ChatItem];
      // A failed turn that the classifier understood says why, under the failed turn, in the same
      // localized words as Estado and the session chip.
      // One localized line per failure: a rate-limit notice that came first already says it.
      return e.code ? addStartup(next, e) : next;
    }
    case 'task': {
      const i = items.findIndex((x) => x.kind === 'task' && x.id === e.taskId);
      const call = e.toolUseId ? { toolUseId: e.toolUseId } : {};
      if (i < 0) return [...items, { kind: 'task', id: e.taskId, ...call, description: e.description, status: e.status ?? 'running' }];
      const cur = items[i] as Extract<ChatItem, { kind: 'task' }>;
      const description = e.description || cur.description;
      const startedAs = cur.startedAs ?? (description !== cur.description ? cur.description : undefined);
      return replaceAt(items, i, [{ ...cur, ...call, description, ...(startedAs ? { startedAs } : {}), status: e.phase === 'done' ? e.status ?? 'completed' : cur.status }]);
    }
    case 'compact':
      return [...items, { kind: 'notice', id: `notice-${count(items, 'notice') + 1}`, notice: 'compact', text: e.preTokens === undefined ? undefined : String(e.preTokens), ...(e.by ? { by: e.by } : {}), ...(e.auto ? { auto: true as const } : {}) } as ChatItem];
    case 'rate-limit':
      if (e.status === 'allowed' || recentStartup(items, 'limit')) return items;
      return [...items, { kind: 'notice', id: `notice-${count(items, 'notice') + 1}`, notice: e.status === 'rejected' ? 'limit' : 'limit-warning', ...(e.resetsAt !== undefined ? { at: e.resetsAt } : {}) } as ChatItem];
    case 'error':
      return e.code
        ? addStartup(items, e)
        : [...items, { kind: 'notice', id: `notice-${count(items, 'notice') + 1}`, notice: 'error', text: e.message }];
    case 'closed':
      // The process ended: nothing is running or streaming any more, and what was not delivered failed.
      return items.map((x) =>
        x.kind === 'tool' && x.running ? { ...x, running: false } :
        // A task with no word of its end died with the process: never «En marcha» for good.
        x.kind === 'task' && x.status === 'running' ? { ...x, status: 'stopped' } :
        x.kind === 'assistant' && x.streaming ? { ...x, streaming: false } :
        x.kind === 'user' && x.pending ? { ...x, pending: false, failed: true } : x);
    default:
      return items;
  }
}

/** What goes over the wire to the page: an engine event, or a message the user just sent. */
export type ChatInput = EngineEvent | { type: 'local-user'; id: string; text: string; delivered?: boolean; from?: string; battuta?: boolean; joined?: boolean; at?: number } | AskInput | AskDoneInput
  | { type: 'proposal'; id: string; routine: RoutineDraft } | { type: 'proposal-done'; id: string; outcome: 'created' | 'discarded' }
  | { type: 'skill-proposal'; id: string; skill: SkillDraft } | { type: 'skill-proposal-done'; id: string; outcome: 'saved' | 'discarded' }
  | { type: 'session-proposal'; id: string; draft: SessionDraft } | { type: 'session-proposal-done'; id: string; outcome: 'launched' | 'discarded'; sessionId?: string }
  /** A line from Battuta itself in the chat (not from the engine). */
  | { type: 'notice'; text: string }
  /** A message on its way withdrawn before the engine took it: it leaves the chat. */
  | { type: 'local-user-cancelled'; id: string }
  /** A message on its way that could not be withdrawn: the engine already took it. */
  | { type: 'local-user-taken'; id: string };

export function applyChat(items: ChatItem[], e: ChatInput): ChatItem[] {
  switch (e.type) {
    case 'local-user': {
      const next = addLocalUser(items, e.id, e.text, e.from, e.battuta, e.at, e.joined, e.delivered);
      if (!e.delivered) return next;
      const last = next[next.length - 1] as Extract<ChatItem, { kind: 'user' }>;
      return [...next.slice(0, -1), { ...last, pending: false }];
    }
    case 'notice':
      return [...items, { kind: 'notice', id: `notice-${count(items, 'notice') + 1}`, notice: 'info', text: e.text }];
    case 'folder-trust':
      return [...items, { kind: 'notice', id: `notice-${count(items, 'notice') + 1}`, notice: 'folder-trust', vars: { fingerprint: e.fingerprint, reason: e.reason } }];
    case 'local-user-cancelled':
      return items.filter((x) => !(x.kind === 'user' && x.id === e.id));
    case 'local-user-taken': {
      const i = items.findIndex((x) => x.kind === 'user' && x.id === e.id);
      return i < 0 ? items : replaceAt(items, i, [{ ...(items[i] as UserItem), taken: true }]);
    }
    case 'proposal':
      return [...items, { kind: 'proposal', id: e.id, routine: e.routine, status: 'waiting' }];
    case 'proposal-done': {
      const i = items.findIndex((x) => x.kind === 'proposal' && x.id === e.id);
      return i < 0 ? items : replaceAt(items, i, [{ ...(items[i] as Extract<ChatItem, { kind: 'proposal' }>), status: e.outcome }]);
    }
    case 'skill-proposal':
      return [...items, { kind: 'skill-proposal', id: e.id, skill: e.skill, status: 'waiting' }];
    case 'skill-proposal-done': {
      const i = items.findIndex((x) => x.kind === 'skill-proposal' && x.id === e.id);
      return i < 0 ? items : replaceAt(items, i, [{ ...(items[i] as Extract<ChatItem, { kind: 'skill-proposal' }>), status: e.outcome }]);
    }
    case 'session-proposal':
      return [...items, { kind: 'session-proposal', id: e.id, draft: e.draft, status: 'waiting' }];
    case 'session-proposal-done': {
      const i = items.findIndex((x) => x.kind === 'session-proposal' && x.id === e.id);
      return i < 0 ? items : replaceAt(items, i, [{ ...(items[i] as Extract<ChatItem, { kind: 'session-proposal' }>), status: e.outcome, ...(e.sessionId ? { sessionId: e.sessionId } : {}) }]);
    }
    case 'ask':
      return [...items, { kind: 'ask', id: e.id, ask: e.ask, toolName: e.toolName, input: e.input, ...(e.toolCall ? { toolCall: e.toolCall } : {}), rule: e.rule, acceptEdits: e.acceptEdits, ...(e.outside?.length ? { outside: e.outside } : {}), ...(e.source ? { source: e.source } : {}), ...(e.sources ? { sources: e.sources } : {}), status: 'waiting' }];
    case 'ask-done': {
      const i = items.findIndex((x) => x.kind === 'ask' && x.id === e.id);
      if (i < 0) return items;
      const cur = items[i] as Extract<ChatItem, { kind: 'ask' }>;
      const done: ChatItem = { ...cur, status: e.outcome };
      if (e.note !== undefined) done.note = e.note;
      return replaceAt(items, i, [done]);
    }
    default:
      return reduceChat(items, e);
  }
}
