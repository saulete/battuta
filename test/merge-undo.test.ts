import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChangeSet, EditorState } from '@codemirror/state';
import { getChunks, originalDocChangeEffect, unifiedMergeView } from '@codemirror/merge';
import { clashMarks, mergeNow } from '../web/src/lib/editor.ts';
import { keepForUndo, originalOf, openedAfterRejoin, type MergeKept } from '../web/src/lib/merge-undo.ts';

const theirs = 'a\nb\nc\nd\ne\n';
const merging: MergeKept & { how: 'merge'; theirsIn: number } = { how: 'merge', theirs: { text: theirs }, start: 'a\nX\nc\nMINE\ne\n', clashes: [{ from: 3, to: 4 }], theirsIn: 0 };
const open = (m: { start: string; clashes: { from: number; to: number }[]; theirs: { text: string | null }; original?: string }) => {
  const field = clashMarks(m.clashes);
  const s = EditorState.create({ doc: m.start, extensions: [unifiedMergeView({ original: originalOf(m) }), field] });
  return { s, field };
};
const yellow = (s: EditorState, field: ReturnType<typeof clashMarks>) => {
  const lines: number[] = [];
  s.field(field).deco.between(0, s.doc.length, (from) => { lines.push(s.doc.lineAt(from).number); });
  return lines;
};

test('Deshacer after «Quedarme con la suya» brings back the «Lo mío» decisions, the text and the yellow', () => {
  let { s, field } = open(merging);
  assert.equal(getChunks(s)?.chunks.length, 2);
  // «Lo mío» on «X»: the text does not change, their version inside the view does.
  s = s.update({ effects: originalDocChangeEffect(s, ChangeSet.of({ from: 2, to: 3, insert: 'X' }, theirs.length)) }).state;
  assert.equal(getChunks(s)?.chunks.length, 1);
  // And a line typed on top.
  s = s.update({ changes: { from: 0, insert: 'top\n' } }).state;
  const kept = keepForUndo(merging, mergeNow(s, field));
  assert.equal(kept.start, 'top\na\nX\nc\nMINE\ne\n');
  // Reopened as Deshacer does: the same differences left, and the clash still yellow.
  const back = open(kept);
  assert.equal(getChunks(back.s)?.chunks.length, getChunks(s)?.chunks.length);
  assert.deepEqual(yellow(back.s, back.field), [5]);
  // Against their version on disk instead, «X» would be a difference again (the bug).
  assert.equal(getChunks(open({ ...kept, original: undefined }).s)?.chunks.length, 2);
  // Leaving it still measures against what the view first opened with, and its header keeps its count.
  assert.equal(kept.opened, merging.start);
  assert.equal(kept.count, 1);
  // Their version on disk is still the base of a later «se junta otra vez».
  assert.equal(kept.theirs.text, theirs);
});

test('without the editor, Deshacer keeps what the view opened with; their version is the original then', () => {
  const kept = keepForUndo(merging, null);
  assert.equal(kept.start, merging.start);
  assert.equal(originalOf(kept), theirs);
});

test('after «se junta otra vez», leaving asks only if the view had been changed', () => {
  // Untouched: the new merge is the new measure.
  assert.equal(openedAfterRejoin(merging, merging.start, 'new merge'), 'new merge');
  // Changed: the first one stays, so leaving asks.
  assert.equal(openedAfterRejoin(merging, 'edited', 'new merge'), merging.start);
  assert.equal(openedAfterRejoin({ ...merging, opened: 'first' }, 'first', 'new merge'), 'new merge');
});
