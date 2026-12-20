import type { Key } from '../../../../src/shared/i18n/t.ts';
import { shownFileOf } from '../../../../src/shared/show-file.ts';
import { segmentsOf, type ReadAs } from './find-text.ts';
import type { Row } from './rows.ts';

/** The four kinds of turn the conversation's map marks: the person, the assistant, a card, an error. */
export type MarkKind = 'person' | 'assistant' | 'card' | 'error';

/** One mark: its row in the chat, its kind, and the start of what it says (or the words to say it with). */
export interface Mark { row: number; kind: MarkKind; text: string; say?: Key; vars?: Record<string, string> }

/** How much of a message the map's preview shows. */
const PREVIEW = 90;

/** The start of a text on one line, cut with «…». */
export function preview(text: string, max = PREVIEW): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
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
export function marksOf(rows: readonly Row[], how: ReadAs): Mark[] {
  const out: Mark[] = [];
  rows.forEach((row, i) => {
    const bad = failedTurn(row);
    if (bad) { out.push({ row: i, kind: 'error', text: '', say: bad }); return; }
    if (row.kind !== 'item') return;
    const it = row.item;
    const text = () => preview(segmentsOf(row, how)[0]?.text ?? '');
    switch (it.kind) {
      case 'user':
        if (it.origin === 'peer') out.push({ row: i, kind: 'card', text: text(), say: 'session.find.markFrom', vars: { name: it.fromName ?? '' } });
        else out.push({ row: i, kind: 'person', text: text() });
        return;
      case 'assistant': out.push({ row: i, kind: 'assistant', text: text() }); return;
      case 'proposal': case 'skill-proposal': case 'session-proposal': out.push({ row: i, kind: 'card', text: text() }); return;
      case 'ask': out.push({ row: i, kind: 'card', text: '', say: `ask.kind.${it.ask}` }); return;
      case 'tool': if (shownFileOf(it)) out.push({ row: i, kind: 'card', text: text() }); return;
      case 'notice':
        if (it.notice === 'error') out.push({ row: i, kind: 'error', text: text() });
        else if (it.notice === 'limit') out.push({ row: i, kind: 'error', text: '', say: 'session.limit' });
        return;
      default: return;
    }
  });
  return out;
}
