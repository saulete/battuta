import type { ChatItem } from '../../../../src/shared/chat.ts';
import { shownUserText, withoutBlocks } from '../../../../src/shared/builder-text.ts';
import { shownFileOf } from '../../../../src/shared/show-file.ts';
import { commandTitle, fileOf, isSubagent, showsEdit, viewOf } from '../../../../src/shared/tool-view.ts';
import { toolLine } from '../../format.ts';
import { norm } from '../../text-match.ts';
import type { Tool } from './chat-types.ts';
import type { Row } from './rows.ts';
import { TOOL_OUT_SHOWN } from './chat-shared.ts';

/** What has to unfold for a piece of a row to be seen: its reasoning, or its call's detail. */
export type Fold = 'thinking' | 'tool' | null;

/** A piece of a row as the chat draws it: its own id (a call's, a reasoning's, else the row's) and its text. */
export interface Segment { id: string; text: string; fold: Fold }

/** One occurrence: the row it is in, the piece, and which one it is inside that piece. */
export interface Match { row: number; seg: string; fold: Fold; nth: number }

/**
 * Past this many, the count stops: a one-letter search in a chat of thousands of turns would
 * otherwise build a list nobody walks through.
 */
export const MATCH_CAP = 5000;

/** How a session's chat is read: its folder (paths are drawn relative to it), and whether data blocks hide. */
export interface ReadAs { cwd: string; hides: boolean }

/**
 * A call's text as its row draws it: the line, and, when the row unfolds, the command and its result
 * (or its input while it has none). Cards of their own (an edit, a subagent, a file shown) are found by
 * their line only.
 */
function toolText(item: Tool, cwd: string): Segment {
  const v = viewOf(item);
  const line = toolLine(item, cwd).replace(` · ${cwd}`, '');
  if (shownFileOf(item) || isSubagent(v) || showsEdit(v)) return { id: item.id, text: line, fold: null };
  const runs = v.kind === 'execute';
  const opens = !!fileOf(v) && v.kind !== 'search';
  if (opens && !runs) return { id: item.id, text: line, fold: null };
  // The whole command is drawn apart only when its title left some of it out.
  const command = runs && commandTitle(v) !== (v.detail?.command ?? '').trim() ? v.detail?.command ?? '' : '';
  const out = item.result ? item.result.text.slice(0, TOOL_OUT_SHOWN) : JSON.stringify(item.input, null, 2);
  return { id: item.id, text: [line, command, out].filter(Boolean).join('\n'), fold: 'tool' };
}

/** A message's own words: a builder's data blocks and Battuta's context stay out, as in the chat. */
function itemText(item: ChatItem, how: ReadAs): string {
  switch (item.kind) {
    case 'user': return how.hides && (item.origin === 'human' || item.battuta) ? shownUserText(item.text) : item.text;
    case 'assistant': case 'thinking': return how.hides ? withoutBlocks(item.text) : item.text;
    case 'task': return item.description;
    case 'notice': return item.notice === 'error' || item.notice === 'info' ? item.text ?? '' : '';
    case 'proposal': return item.routine.name;
    case 'skill-proposal': return (item.skill as { name?: string }).name ?? '';
    case 'session-proposal': return item.draft.name ?? item.draft.prompt;
    default: return '';
  }
}

/** The pieces of one row of the chat, in the order they are drawn. */
export function segmentsOf(row: Row, how: ReadAs): Segment[] {
  if (row.kind === 'group') {
    return row.members.map((m) => (m.kind === 'thinking' ? { id: m.id, text: itemText(m, how), fold: 'thinking' as const } : toolText(m, how.cwd)));
  }
  const it = row.item;
  if (it.kind === 'tool') return [toolText(it, how.cwd)];
  return [{ id: it.id, text: itemText(it, how), fold: it.kind === 'thinking' ? 'thinking' : null }];
}

/**
 * Each piece's text without accents or capitals, kept while its item is the same object: a chat
 * replaces an item when it changes, so a long conversation is folded once and each keystroke only
 * searches.
 */
const folded = new WeakMap<object, Map<string, { text: string; n: string }>>();
function normed(owner: object, seg: Segment): string {
  let byId = folded.get(owner);
  if (!byId) { byId = new Map(); folded.set(owner, byId); }
  const hit = byId.get(seg.id);
  if (hit && hit.text === seg.text) return hit.n;
  const n = norm(seg.text);
  byId.set(seg.id, { text: seg.text, n });
  return n;
}

/** Every occurrence of `query` in the rows, in order, up to MATCH_CAP. Case and accents do not count. */
export function findIn(rows: readonly Row[], query: string, how: ReadAs): { matches: Match[]; capped: boolean } {
  const q = norm(query.trim());
  const matches: Match[] = [];
  if (!q) return { matches, capped: false };
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]!;
    for (const seg of segmentsOf(row, how)) {
      if (!seg.text) continue;
      const owner = row.kind === 'group' ? row.members.find((m) => m.id === seg.id) ?? row : row.item;
      const n = normed(owner, seg);
      let nth = 0;
      for (let at = n.indexOf(q); at >= 0; at = n.indexOf(q, at + q.length)) {
        if (matches.length >= MATCH_CAP) return { matches, capped: true };
        matches.push({ row: r, seg: seg.id, fold: seg.fold, nth: nth++ });
      }
    }
  }
  return { matches, capped: false };
}

/** Where a new search starts: the first occurrence from the row on screen, else the last one. */
export function startAt(matches: readonly Match[], fromRow: number): number {
  const i = matches.findIndex((m) => m.row >= fromRow);
  return i >= 0 ? i : matches.length - 1;
}
