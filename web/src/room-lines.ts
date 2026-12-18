import type { ChatItem } from '../../src/shared/chat.ts';
import { shownUserText } from '../../src/shared/builder-text.ts';
import { fileOf, isSubagent, isWebSearch, shortTitle, viewOf } from '../../src/shared/tool-view.ts';
import { relativeTo } from './format.ts';
import { t } from './store.ts';
import { toolTag } from './tool-tag.ts';

/**
 * A tile's lines in Sesiones' control room (issue 189): the last things its session did, one per
 * line, the newest last — a call with what it works on, its words, a message from or to another
 * session, the end of a turn. They come from Battuta's own chat items, so they read the same for
 * every assistant: a call is named by the neutral view the chat draws by, never by one tool's name.
 */
export interface RoomLine {
  key: string;
  /** What kind of thing it was: «Leyendo», «Bash», «Dice», «← Coordinadora». */
  tag: string;
  text: string;
  tone: 'ink' | 'error' | 'peer';
}

/** How many lines a tile shows (the phone, its last three). */
export const LINES_SHOWN = 6;

const firstLine = (s: string): string => (s.split('\n').find((x) => x.trim()) ?? '').trim();

/** What a call works on, short: a file, a command, a search, an address, a subagent's task. */
function toolDetail(item: Extract<ChatItem, { kind: 'tool' }>, cwd: string): string {
  const v = viewOf(item);
  const d = v.detail ?? {};
  const file = fileOf(v);
  if (file) return relativeTo(cwd, file);
  switch (v.kind) {
    case 'execute': return shortTitle(d.command, d.description);
    case 'search': return d.pattern ?? '';
    case 'fetch': return (isWebSearch(v) ? d.query : d.url) ?? '';
    case 'think': return isSubagent(v) ? d.description ?? '' : '';
  }
  return '';
}

/** What a permission asks to work on, short: the file, the command (a tile's compact question). */
export const askDetail = (ask: { toolName: string; input: Record<string, unknown>; toolCall?: Extract<ChatItem, { kind: 'tool' }>['toolCall'] }, cwd: string): string =>
  toolDetail({ kind: 'tool', id: '', name: ask.toolName, input: ask.input, ...(ask.toolCall ? { toolCall: ask.toolCall } : {}), running: false }, cwd);

function lineOf(x: ChatItem, cwd: string): RoomLine | null {
  const tr = t.value;
  switch (x.kind) {
    case 'tool':
      return { key: x.id, tag: toolTag(x), text: x.result?.isError ? firstLine(x.result.text) || toolDetail(x, cwd) : toolDetail(x, cwd), tone: x.result?.isError ? 'error' : 'ink' };
    case 'assistant':
      return x.text.trim() ? { key: x.id, tag: tr('sessions.room.line.says'), text: firstLine(x.text), tone: 'ink' } : null;
    case 'thinking':
      return x.text.trim() ? { key: x.id, tag: tr('sessions.room.line.thinks'), text: firstLine(x.text), tone: 'ink' } : null;
    case 'user':
      if (x.origin === 'peer') return { key: x.id, tag: `← ${x.fromName ?? tr('sessions.room.line.session')}`, text: firstLine(x.text), tone: 'peer' };
      // Only the person's own words: Battuta's context of a first message is not theirs.
      if (x.origin === 'human') return { key: x.id, tag: tr('sessions.room.line.you'), text: firstLine(shownUserText(x.text)), tone: 'ink' };
      return null;
    case 'turn':
      return { key: x.id, tag: tr(x.ok ? 'sessions.room.line.done' : 'sessions.room.line.failed'), text: '', tone: x.ok ? 'ink' : 'error' };
    case 'ask':
      return { key: x.id, tag: tr(`ask.kind.${x.ask}`), text: x.status === 'waiting' ? tr('sessions.room.line.waiting') : '', tone: 'ink' };
    default:
      return null;
  }
}

/** The last `n` lines of a session's tail, the newest last. */
export function linesOf(items: readonly ChatItem[], cwd: string, n = LINES_SHOWN): RoomLine[] {
  const out: RoomLine[] = [];
  // Keys stay unique: a cut tail can hold two items with one id (a turn is named by counting turns).
  const seen = new Map<string, number>();
  for (const x of items) {
    if (x.kind === 'tool' && x.parentToolUseId) continue;
    const line = lineOf(x, cwd);
    if (!line) continue;
    const times = seen.get(line.key) ?? 0;
    seen.set(line.key, times + 1);
    out.push(times ? { ...line, key: `${line.key}#${times}` } : line);
  }
  return out.slice(-n);
}
