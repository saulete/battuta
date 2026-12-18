import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChangeSet, EditorState } from '@codemirror/state';
import { getChunks, getOriginalDoc, originalDocChangeEffect, unifiedMergeView } from '@codemirror/merge';
import { clashLines, clashMarks, mergeNow } from '../web/src/lib/editor.ts';

/** The clashes read back, as lines only (their side in their version left out). */
const lines = (s: EditorState, field: ReturnType<typeof clashMarks>) => clashLines(s, field).map(({ from, to }) => ({ from, to }));
const yellow = (s: EditorState, field: ReturnType<typeof clashMarks>) => {
  const lines: number[] = [];
  s.field(field).deco.between(0, s.doc.length, (from) => { lines.push(s.doc.lineAt(from).number); });
  return lines;
};

test('a clash stops being yellow once it is decided, and only that one', () => {
  // Merged text: line 2 and line 4 are clashes (yours kept); theirs has «b» and «d» there.
  const field = clashMarks([{ from: 1, to: 2 }, { from: 3, to: 4 }]);
  let s = EditorState.create({ doc: 'a\nMINE1\nc\nMINE2\ne\n', extensions: [unifiedMergeView({ original: 'a\nb\nc\nd\ne\n' }), field] });
  assert.deepEqual(yellow(s, field), [2, 4]);
  // «Lo suyo» on the first: their line goes in, the difference is gone, and its yellow with it.
  const l2 = s.doc.line(2);
  s = s.update({ changes: { from: l2.from, to: l2.to, insert: 'b' } }).state;
  assert.deepEqual(yellow(s, field), [4]);
  // Typing inside the other one keeps it yellow: it is still to decide.
  const l4 = s.doc.line(4);
  s = s.update({ changes: { from: l4.to, insert: '!' } }).state;
  assert.deepEqual(yellow(s, field), [4]);
});

test('a clash edited to match theirs stays yellow while its own «DEL» is pending, and goes once that is decided', () => {
  // merge3('a\nDEL\nB\nd\n', 'a\nMINE\nd\n', 'a\nDEL\nT\nd\n'): you deleted «DEL» and changed «B»,
  // they changed «B»: one clash, your «MINE» kept on line 2.
  const field = clashMarks([{ from: 1, to: 2 }]);
  const start = () => EditorState.create({ doc: 'a\nMINE\nd\n', extensions: [unifiedMergeView({ original: 'a\nDEL\nT\nd\n' }), field] });
  const edited = () => { const s = start(); const l = s.doc.line(2); return s.update({ changes: { from: l.from, to: l.to, insert: 'T' } }).state; };
  assert.deepEqual(yellow(start(), field), [2]);
  // Edited until the line is theirs: their «DEL» is still to decide, and it is part of this clash
  // (both changed those lines), so the place is not resolved yet: still yellow.
  let s = edited();
  assert.deepEqual(getChunks(s)?.chunks.map((c) => [c.fromB, c.toB]), [[2, 2]]);
  assert.deepEqual(yellow(s, field), [2]);
  // «Lo suyo» on that block: their «DEL» goes in, and the yellow goes.
  s = s.update({ changes: { from: 2, insert: 'DEL\n' } }).state;
  assert.equal(getChunks(s)?.chunks.length, 0);
  assert.deepEqual(yellow(s, field), []);
  // «Lo mío» on it instead: their version takes your deletion, and the yellow goes too.
  s = edited();
  s = s.update({ effects: originalDocChangeEffect(s, ChangeSet.of({ from: 2, to: 6 }, 10)) }).state;
  assert.equal(getChunks(s)?.chunks.length, 0);
  assert.deepEqual(yellow(s, field), []);
});

test('a decided clash does not stay yellow because a block of another difference starts right at it', () => {
  const field = clashMarks([{ from: 2, to: 3 }]);
  let s = EditorState.create({ doc: 'a\nb\nMINE\nd\n', extensions: [unifiedMergeView({ original: 'a\nb\nT\nd\n' }), field] });
  // A difference of your own glued to it: «b» deleted by hand, right above the clash.
  s = s.update({ changes: { from: 2, to: 4 } }).state;
  assert.deepEqual(yellow(s, field), [2]);
  // The clash edited to their «T»: only their «b» is left, an empty block on the clash's edge that
  // is not part of it (their «b» was never in the clash). Decided: no yellow.
  const l = s.doc.line(2);
  s = s.update({ changes: { from: l.from, to: l.to, insert: 'T' } }).state;
  assert.deepEqual(getChunks(s)?.chunks.map((c) => [c.fromB, c.toB]), [[2, 2]]);
  assert.deepEqual(yellow(s, field), []);
});

test('deleting the line above a clash by hand keeps it yellow while it is still to decide', () => {
  const field = clashMarks([{ from: 2, to: 3 }]);
  let s = EditorState.create({ doc: 'a\nb\nMINE\nd\n', extensions: [unifiedMergeView({ original: 'a\nb\nT\nd\n' }), field] });
  const l2 = s.doc.line(2);
  s = s.update({ changes: { from: l2.from, to: l2.to + 1 } }).state;
  assert.deepEqual(yellow(s, field), [2]);
  // And deleting the clash line itself leaves its place yellow: their «T» is still not in.
  s = s.update({ changes: { from: s.doc.line(2).from, to: s.doc.line(3).from } }).state;
  assert.equal(s.doc.toString(), 'a\nd\n');
  assert.deepEqual(yellow(s, field), [2]);
});

test('a clash where you deleted what they changed stays yellow until decided, then goes', () => {
  // merge3('a\nB\nc\n', 'a\nc\n', 'a\nT\nc\n'): you deleted «B», they changed it; the place is
  // before «c», so «c» carries the yellow while their «T» is still a difference.
  const field = clashMarks([{ from: 1, to: 1 }]);
  const base = () => EditorState.create({ doc: 'a\nc\n', extensions: [unifiedMergeView({ original: 'a\nT\nc\n' }), field] });
  let s = base();
  assert.deepEqual(yellow(s, field), [2]);
  // Typing elsewhere, or on «c» itself, does not decide it.
  s = s.update({ changes: { from: 0, to: 1, insert: 'A' } }).state;
  assert.deepEqual(yellow(s, field), [2]);
  s = s.update({ changes: { from: s.doc.line(2).to, insert: '!' } }).state;
  assert.deepEqual(yellow(s, field), [2]);
  // «Lo suyo»: their «T» goes back in, and the yellow goes.
  s = base();
  s = s.update({ changes: { from: s.doc.line(2).from, insert: 'T\n' } }).state;
  assert.deepEqual(yellow(s, field), []);
  // «Lo mío»: their version takes your deletion, and the yellow goes too.
  s = base();
  s = s.update({ effects: originalDocChangeEffect(s, ChangeSet.of({ from: 2, to: 4 }, 6)) }).state;
  assert.equal(getChunks(s)?.chunks.length, 0);
  assert.deepEqual(yellow(s, field), []);
});

test('the clashes still yellow can be read back as lines, to bring the merge view back as it was', () => {
  const field = clashMarks([{ from: 1, to: 2 }, { from: 3, to: 5 }, { from: 6, to: 6 }]);
  let s = EditorState.create({ doc: 'a\nM1\nc\nM2\nM3\nf\nh\n', extensions: [unifiedMergeView({ original: 'a\nb\nc\nd\ne\nf\ng\nh\n' }), field] });
  assert.deepEqual(lines(s, field), [{ from: 1, to: 2 }, { from: 3, to: 5 }, { from: 6, to: 6 }]);
  // The first one decided and a line added on top: the rest move down with the text.
  s = s.update({ changes: { from: s.doc.line(2).from, to: s.doc.line(2).to, insert: 'b' } }).state;
  s = s.update({ changes: { from: 0, insert: 'new\n' } }).state;
  assert.deepEqual(lines(s, field), [{ from: 4, to: 6 }, { from: 7, to: 7 }]);
});

test('joining a yellow line to the one above and splitting it again keeps it yellow', () => {
  const field = clashMarks([{ from: 1, to: 2 }]);
  let s = EditorState.create({ doc: 'a\nMINE\nc\n', extensions: [unifiedMergeView({ original: 'a\nT\nc\n' }), field] });
  // Backspace at the start of «MINE», then Enter (or ⌘Z) at the same spot: the text is back as it was.
  s = s.update({ changes: { from: 1, to: 2 } }).state;
  assert.equal(s.doc.toString(), 'aMINE\nc\n');
  s = s.update({ changes: { from: 1, insert: '\n' } }).state;
  assert.equal(s.doc.toString(), 'a\nMINE\nc\n');
  assert.deepEqual(yellow(s, field), [2]);
});

test('pasting over everything leaves no yellow on a line that is not a difference', () => {
  const field = clashMarks([{ from: 1, to: 2 }, { from: 3, to: 4 }]);
  let s = EditorState.create({ doc: 'a\nMINE1\nc\nMINE2\ne\n', extensions: [unifiedMergeView({ original: 'a\nb\nc\nd\ne\n' }), field] });
  s = s.update({ changes: { from: 0, to: s.doc.length, insert: 'q\nr\n' } }).state;
  // The last line is empty in both: never yellow. What you wrote instead starts on line 1.
  assert.deepEqual(yellow(s, field), [1]);
  for (const n of yellow(s, field)) {
    const at = s.doc.line(n).from;
    assert.ok(getChunks(s)?.chunks.some((c) => at >= c.fromB && at < c.toB), `line ${n} is a difference`);
  }
});

test('a yellow line deleted whole keeps its place yellow next to another yellow line, until decided', () => {
  // One clash of two lines: yours «M1», «M2», theirs «b», «c».
  const field = clashMarks([{ from: 1, to: 3 }]);
  let s = EditorState.create({ doc: 'a\nM1\nM2\nd\n', extensions: [unifiedMergeView({ original: 'a\nb\nc\nd\n' }), field] });
  assert.deepEqual(yellow(s, field), [2, 3]);
  // «M1» deleted whole: its place is now the line of «M2», which is yellow too.
  s = s.update({ changes: { from: s.doc.line(2).from, to: s.doc.line(3).from } }).state;
  assert.deepEqual(yellow(s, field), [2]);
  // «M2» edited until it is their «c»: their «b» is still to decide, so the place stays yellow.
  s = s.update({ changes: { from: s.doc.line(2).from, to: s.doc.line(2).to, insert: 'c' } }).state;
  assert.deepEqual(getChunks(s)?.chunks.map((c) => [c.fromB, c.toB]), [[2, 2]]);
  assert.deepEqual(yellow(s, field), [2]);
  // Painted once per line, and read back as both: the line and the place.
  assert.equal(s.field(field).deco.size, 1);
});

test('pasting over everything with a place leaves no yellow on the empty last line', () => {
  const field = clashMarks([{ from: 1, to: 1 }]);
  let s = EditorState.create({ doc: 'a\nc\n', extensions: [unifiedMergeView({ original: 'a\nT\nc\n' }), field] });
  assert.deepEqual(yellow(s, field), [2]);
  s = s.update({ changes: { from: 0, to: s.doc.length, insert: 'q\nr\n' } }).state;
  // What you wrote over the place is the place now: its lines, and not the empty last one.
  assert.deepEqual(yellow(s, field), [1, 2]);
  for (const n of yellow(s, field)) {
    const at = s.doc.line(n).from;
    assert.ok(getChunks(s)?.chunks.some((c) => at >= c.fromB && at < c.toB), `line ${n} is a difference`);
  }
});

// A clash is a stretch of the text, not a line. File «a, MINE, d»,
// theirs «a, T, d», the clash on «MINE».
const mineClash = () => {
  const field = clashMarks([{ from: 1, to: 2 }]);
  return { field, s: EditorState.create({ doc: 'a\nMINE\nd\n', extensions: [unifiedMergeView({ original: 'a\nT\nd\n' }), field] }) };
};
/** Each change in turn, and back with ⌘Z as the history does: the inverse, last first. */
const steps = (s0: EditorState, changes: { from: number; to?: number; insert?: string }[]) => {
  let s = s0;
  const undo: ChangeSet[] = [];
  for (const c of changes) { const tr = s.update({ changes: c }); undo.push(tr.changes.invert(s.doc)); s = tr.state; }
  const back = () => { let b = s; for (const u of [...undo].reverse()) b = b.update({ changes: u }).state; return b; };
  return { s, back };
};

for (const [name, changes] of [
  ['Backspace letter by letter until «MINE» is empty, and once more to join it to «a»', [{ from: 5, to: 6 }, { from: 4, to: 5 }, { from: 3, to: 4 }, { from: 2, to: 3 }, { from: 1, to: 2 }]],
  ['its text selected and deleted, then Backspace on the empty line', [{ from: 2, to: 6 }, { from: 1, to: 2 }]],
  ['from the end of «a» to the end of «MINE» selected and deleted', [{ from: 1, to: 6 }]],
] as const) {
  test(`H1: the yellow line deleted from the front keeps the clash yellow, and ⌘Z brings it back: ${name}`, () => {
    const { field, s: s0 } = mineClash();
    const { s, back } = steps(s0, [...changes]);
    assert.equal(s.doc.toString(), 'a\nd\n');
    // Their «T» is still to decide: the line after the place, yellow.
    assert.deepEqual(yellow(s, field), [2]);
    const b = back();
    assert.equal(b.doc.toString(), 'a\nMINE\nd\n');
    assert.deepEqual(yellow(b, field), [2]);
    assert.deepEqual(lines(b, field), [{ from: 1, to: 2 }]);
  });
}

test('H2: «MINE» deleted whole and put back with ⌘Z is yellow again, not the line after it', () => {
  const { field, s: s0 } = mineClash();
  const { s, back } = steps(s0, [{ from: 2, to: 7 }]);
  assert.equal(s.doc.toString(), 'a\nd\n');
  assert.deepEqual(yellow(s, field), [2]);
  assert.deepEqual(lines(s, field), [{ from: 1, to: 1 }]);
  const b = back();
  assert.deepEqual(yellow(b, field), [2]);
  assert.deepEqual(lines(b, field), [{ from: 1, to: 2 }]);
});

test('a line written just below a yellow one, inside the clash, is yellow too; one typed above is not', () => {
  const { field, s: s0 } = mineClash();
  // Enter at the end of «MINE» and a new line: part of the clash.
  let s = s0.update({ changes: { from: 6, insert: '\nMORE' } }).state;
  assert.deepEqual(yellow(s, field), [2, 3]);
  assert.deepEqual(lines(s, field), [{ from: 1, to: 3 }]);
  // A line typed above it, at its start: not part of it.
  s = s.update({ changes: { from: 2, insert: 'top\n' } }).state;
  assert.deepEqual(yellow(s, field), [3, 4]);
});

/** «Lo mío» on a block, as CodeMirror's own button does it (`acceptChunk`), last line included. */
const keepMine = (s: EditorState, k: { fromA: number; toA: number; fromB: number; toB: number }) => {
  const orig = getOriginalDoc(s);
  let insert = s.sliceDoc(k.fromB, Math.max(k.fromB, k.toB - 1));
  if (k.fromB !== k.toB && k.toA <= orig.length) insert += '\n';
  return s.update({ effects: originalDocChangeEffect(s, ChangeSet.of({ from: k.fromA, to: Math.min(orig.length, k.toA), insert }, orig.length)) }).state;
};

test('«Lo mío» works when their version has no line break at the end and the last line is a clash', () => {
  // merge3('a\nb', 'a\nM', 'a\nT'): a clash on the last line, no line break after it.
  const field = clashMarks([{ from: 1, to: 2 }]);
  let s = EditorState.create({ doc: 'a\nM', extensions: [unifiedMergeView({ original: 'a\nT' }), field] });
  assert.deepEqual(yellow(s, field), [2]);
  s = keepMine(s, getChunks(s)!.chunks[0]!);
  assert.equal(getChunks(s)?.chunks.length, 0);
  assert.deepEqual(yellow(s, field), []);
});

test('«Lo mío» on another block works with a last-line clash without line break', () => {
  const field = clashMarks([{ from: 3, to: 4 }]);
  let s = EditorState.create({ doc: 'X\nb\nc\nM', extensions: [unifiedMergeView({ original: 'a\nb\nc\nT' }), field] });
  assert.equal(getChunks(s)?.chunks.length, 2);
  s = keepMine(s, getChunks(s)!.chunks[0]!);
  assert.equal(getChunks(s)?.chunks.length, 1);
  assert.deepEqual(yellow(s, field), [4]);
});

test('«Lo mío» on a place at the very end works', () => {
  // You deleted their last line, which they changed: «a\n» against «a\nT».
  const field = clashMarks([{ from: 1, to: 1 }]);
  let s = EditorState.create({ doc: 'a\n', extensions: [unifiedMergeView({ original: 'a\nT' }), field] });
  assert.deepEqual(yellow(s, field), [2]);
  s = keepMine(s, getChunks(s)!.chunks[0]!);
  assert.equal(getChunks(s)?.chunks.length, 0);
  assert.deepEqual(yellow(s, field), []);
});

test('a deletion from the end of the line above to the line after keeps the clash yellow, and ⌘Z too', () => {
  const field = clashMarks([{ from: 1, to: 2 }]);
  const s0 = EditorState.create({ doc: 'a\nMINE\nc\nd\n', extensions: [unifiedMergeView({ original: 'a\nT\nc\nd\n' }), field] });
  const { s, back } = steps(s0, [{ from: 1, to: 8 }]);
  assert.equal(s.doc.toString(), 'a\nd\n');
  assert.deepEqual(yellow(s, field), [2]);
  assert.deepEqual(clashLines(s, field), [{ from: 1, to: 1, theirs: { from: 2, to: 4 } }]);
  const b = back();
  assert.deepEqual(yellow(b, field), [2]);
});

test('the yellow goes with the red: ⌘Z after deciding brings both back, redoing takes both away', () => {
  const { field, s: s0 } = mineClash();
  // «Lo suyo»: their «T» in place of «MINE».
  const take = steps(s0, [{ from: 2, to: 6, insert: 'T' }]);
  assert.deepEqual(yellow(take.s, field), []);
  const undone = take.back();
  assert.equal(getChunks(undone)?.chunks.length, 1);
  assert.deepEqual(yellow(undone, field), [2]);
  const redone = undone.update({ changes: { from: 2, to: 6, insert: 'T' } }).state;
  assert.deepEqual(yellow(redone, field), []);
  // Edited letter by letter until it matches: the same.
  const typed = steps(s0, [{ from: 2, to: 6 }, { from: 2, insert: 'T' }]);
  assert.deepEqual(yellow(typed.s, field), []);
  assert.deepEqual(yellow(typed.back(), field), [2]);
  // A decided clash is not read back, so Deshacer does not bring it back yellow.
  assert.deepEqual(lines(take.s, field), []);
  // And it does not grow: typing around it leaves it as it was.
  const around = take.s.update({ changes: [{ from: 0, insert: 'top\n' }, { from: take.s.doc.length, insert: 'end\n' }] }).state;
  assert.deepEqual(yellow(around, field), []);
});

test('a decided clash that is no longer yellow does not light up with a block of another difference on its edge', () => {
  const field = clashMarks([{ from: 2, to: 3 }]);
  let s = EditorState.create({ doc: 'a\nb\nMINE\nd\n', extensions: [unifiedMergeView({ original: 'a\nb\nT\nd\n' }), field] });
  // Decided first, then «b» deleted by hand right above it.
  s = s.update({ changes: { from: 4, to: 8, insert: 'T' } }).state;
  assert.deepEqual(yellow(s, field), []);
  s = s.update({ changes: { from: 2, to: 4 } }).state;
  assert.deepEqual(yellow(s, field), []);
});

test('clashLines gives what is painted: a stretch that begins on the line break above is read from its yellow line', () => {
  const field = clashMarks([{ from: 1, to: 2 }]);
  const s0 = EditorState.create({ doc: 'a\nMINE\nc\nd\n', extensions: [unifiedMergeView({ original: 'a\nT\nc\nd\n' }), field] });
  // From the end of «a» to the end of «c» deleted, and back with ⌘Z: the stretch now starts on the
  // line break of «a», and only «MINE» is painted.
  const s = steps(s0, [{ from: 1, to: 8 }]).back();
  assert.ok(s.field(field).ranges[0]!.from === 1, 'the stretch starts on the line break of «a»');
  assert.deepEqual(yellow(s, field), [2]);
  assert.deepEqual(lines(s, field).map(({ from, to }) => ({ from, to })), [{ from: 1, to: 2 }]);
});

test('Deshacer keeps each clash\'s side in their version, so a block of another difference on its edge does not light it up again', () => {
  const field = clashMarks([{ from: 2, to: 3 }]);
  let s = EditorState.create({ doc: 'a\nb\nMINE\nd\n', extensions: [unifiedMergeView({ original: 'a\nb\nT\nd\n' }), field] });
  // «b» deleted by hand right above the clash; then the view is left and brought back by Deshacer.
  s = s.update({ changes: { from: 2, to: 4 } }).state;
  const now = mergeNow(s, field);
  const again = clashMarks(now.clashes);
  let r = EditorState.create({ doc: now.text, extensions: [unifiedMergeView({ original: now.original }), again] });
  assert.deepEqual(yellow(r, again), [2]);
  // The clash edited to their «T»: their «b» left on its edge is not of this clash.
  const l = r.doc.line(2);
  r = r.update({ changes: { from: l.from, to: l.to, insert: 'T' } }).state;
  assert.deepEqual(yellow(r, again), []);
});
