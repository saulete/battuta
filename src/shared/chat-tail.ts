import type { ChatItem } from './chat.ts';

/**
 * The tail of a chat that Sesiones' control room draws as a tile's lines (issue 189). Only the items
 * that say what a session does, the newest last, every text cut short: a tile costs under a kilobyte,
 * whatever the session wrote. It reads Battuta's own chat items, so it is the same for every assistant.
 */

/** How many items a tail keeps: enough for the six lines a tile shows. */
export const TAIL_ITEMS = 12;
const MAX_TEXT = 200;
const MAX_LIST = 6;
const MAX_DEPTH = 4;

const KEPT = new Set<ChatItem['kind']>(['user', 'assistant', 'thinking', 'tool', 'turn', 'ask']);

const cut = (s: string): string => (s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}…` : s);

/** A value with its strings cut, its lists short and no deeper than a few levels. */
function trim(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') return cut(v);
  if (Array.isArray(v)) return depth >= MAX_DEPTH ? [] : v.slice(0, MAX_LIST).map((x) => trim(x, depth + 1));
  if (v && typeof v === 'object') {
    if (depth >= MAX_DEPTH) return {};
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, trim(x, depth + 1)]));
  }
  return v;
}

function trimItem(x: ChatItem): ChatItem {
  switch (x.kind) {
    case 'user':
    case 'assistant':
    case 'thinking':
      return { ...x, text: cut(x.text) };
    case 'tool':
      return {
        ...x,
        input: trim(x.input),
        ...(x.toolCall ? { toolCall: trim(x.toolCall) as typeof x.toolCall } : {}),
        // A result's first line: whether it failed is what a tile says.
        ...(x.result ? { result: { text: cut(x.result.text.split('\n')[0] ?? ''), isError: x.result.isError } } : {}),
      };
    case 'ask':
      return { ...x, input: trim(x.input) as Record<string, unknown>, ...(x.toolCall ? { toolCall: trim(x.toolCall) as typeof x.toolCall } : {}) };
    default:
      return x;
  }
}

/**
 * The session ids of a tails request (`?ids=a,b`): well formed, no repeats, at most `max`. Anything
 * else is dropped, so a request never makes the server read more than that.
 */
export function tailIds(raw: string | null, max: number): string[] {
  const ids = (raw ?? '').split(',').filter((x) => /^[A-Za-z0-9-]{1,80}$/.test(x));
  return [...new Set(ids)].slice(0, max);
}

/** The last items of a chat that say what the session does; a subagent's own calls stay out. */
export function chatTail(items: readonly ChatItem[], n = TAIL_ITEMS): ChatItem[] {
  return items
    .filter((x) => KEPT.has(x.kind) && !(x.kind === 'tool' && x.parentToolUseId))
    .slice(-n)
    .map(trimItem);
}
