import type { Key } from '../../../../src/shared/i18n/t.ts';
import { shownFileOf } from '../../../../src/shared/show-file.ts';
import { segmentsOf, type ReadAs } from './find-text.ts';
import type { Row } from './rows.ts';

/** The four kinds of turn the conversation's map marks: the person, the assistant, a card, an error. */
export type MarkKind = 'person' | 'assistant' | 'card' | 'error';

/** One mark: its row in the chat, its kind, and the words for who speaks in it or what happened. */
export interface Mark { row: number; kind: MarkKind; say: Key; vars?: Record<string, string> }

/** How much of a message its preview says: about five lines of it. */
const PREVIEW = 420;
/** What is read of a message to say its start: past it only the time goes. */
const READ = 4 * PREVIEW;

/** The start of a text on one line, cut with «…» at the end of a word. */
export function cutWords(text: string, max: number, more = false): string {
  const one = text.replace(/\s+/g, ' ').trim();
  if (one.length <= max) return more ? `${one}…` : one;
  const at = one.lastIndexOf(' ', max - 1);
  return `${one.slice(0, at > max * 0.7 ? at : max - 1).trimEnd()}…`;
}

/** An answer's Markdown as words: what the chat draws, without the marks that draw it. Code is left as it is. */
export function inWords(md: string): string {
  return md.split('```').map((part, i) => (i % 2 ? part.replace(/^[^\n]*\n/, '') : part
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/^\s*\|?[\s:|-]*-{3,}[\s:|-]*$/gm, '')
    .replace(/^\s*\|(.*)\|\s*$/gm, (_, cells: string) => cells.split('|').map((c) => c.trim()).filter(Boolean).join(' · '))
    .replace(/^\s*(?:#{1,6}|>)\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '• ')
    .replace(/\*\*(?=\S)([^\n]+?)\*\*/g, '$1')
    .replace(/(^|[\s(])[*_](?=\S)([^*_\n]*[^\s*_])[*_](?=$|[\s).,;:!?])/gm, '$1$2')
    .replace(/`([^`\n]+)`/g, '$1'))).join(' ');
}

/** The start of what a row says, in words. Read when it is shown, never for every mark of a long chat. */
export function sayingOf(row: Row, how: ReadAs, max = PREVIEW): string {
  const text = segmentsOf(row, how)[0]?.text ?? '';
  const start = text.slice(0, READ);
  return cutWords(row.kind === 'item' && row.item.kind === 'assistant' ? inWords(start) : start, max, text.length > READ);
}

/** A turn that ended badly, in the words of its row; one that ended well or was taken over is not an error. */
function failedTurn(row: Row): Key | null {
  if (row.kind !== 'item' || row.item.kind !== 'turn' || row.item.ok) return null;
  const it = row.item;
  if (it.subtype === 'denied' || it.end === 'superseded') return null;
  if (it.end === 'refused') return 'session.refused';
  return it.end === 'stopped' || it.subtype === 'error_during_execution' ? 'session.interrupted' : 'session.turnFailed';
}

/**
 * The marks of a conversation, one per turn worth finding again: what the person wrote, each answer,
 * the cards (proposals, questions, files shown, messages from other sessions) and what failed. Calls,
 * reasoning and the notes between are left out: they are found with the search.
 */
export function marksOf(rows: readonly Row[]): Mark[] {
  const out: Mark[] = [];
  rows.forEach((row, i) => {
    const bad = failedTurn(row);
    if (bad) { out.push({ row: i, kind: 'error', say: bad }); return; }
    if (row.kind !== 'item') return;
    const it = row.item;
    switch (it.kind) {
      case 'user':
        if (it.origin === 'peer') out.push({ row: i, kind: 'card', say: 'session.find.markFrom', vars: { name: it.fromName ?? '' } });
        else out.push({ row: i, kind: 'person', say: 'session.find.markPerson' });
        return;
      case 'assistant': out.push({ row: i, kind: 'assistant', say: 'session.find.markAssistant' }); return;
      case 'proposal': case 'skill-proposal': case 'session-proposal': out.push({ row: i, kind: 'card', say: 'session.find.markProposal' }); return;
      case 'ask': out.push({ row: i, kind: 'card', say: `ask.kind.${it.ask}` }); return;
      case 'tool': if (shownFileOf(it)) out.push({ row: i, kind: 'card', say: 'session.find.markFile' }); return;
      case 'notice':
        if (it.notice === 'error') out.push({ row: i, kind: 'error', say: 'session.find.markError' });
        else if (it.notice === 'limit') out.push({ row: i, kind: 'error', say: 'session.limit' });
        return;
      default: return;
    }
  });
  return out;
}

/** Whether two lists mark the same: an answer being written changes its text, not its mark. */
export function sameMarks(a: readonly Mark[], b: readonly Mark[]): boolean {
  return a.length === b.length && a.every((m, i) => { const o = b[i]!; return m.row === o.row && m.kind === o.kind && m.say === o.say && m.vars?.name === o.vars?.name; });
}

/** The mark nearest to a row: marks are in the chat's order. */
export function nearest(marks: readonly Mark[], row: number): number {
  let lo = 0;
  let hi = marks.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (marks[mid]!.row < row) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 && Math.abs(marks[lo - 1]!.row - row) <= Math.abs(marks[lo]!.row - row) ? lo - 1 : lo;
}

/** How near the pointer has to be to one of the person's messages to mean it. */
const PULL_PX = 3;

/**
 * The mark the pointer means at `frac` of a map `height` tall over `n` rows: the nearest one, but
 * where marks are packed closer than a hand can aim, the person's own message among those under it
 * (it is what one looks for in a long chat).
 */
export function pointedMark(marks: readonly Mark[], n: number, frac: number, height: number): number {
  const row = Math.floor(frac * n);
  const at = nearest(marks, row);
  const pull = height ? Math.floor((PULL_PX * n) / height) : 0;
  let best = at;
  let gap = Infinity;
  for (const step of [-1, 1]) {
    for (let i = at; i >= 0 && i < marks.length && Math.abs(marks[i]!.row - row) <= pull; i += step) {
      if (marks[i]!.kind !== 'person') continue;
      if (Math.abs(marks[i]!.row - row) < gap) { best = i; gap = Math.abs(marks[i]!.row - row); }
      break;
    }
  }
  return best;
}
