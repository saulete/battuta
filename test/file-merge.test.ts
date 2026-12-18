import { test } from 'node:test';
import assert from 'node:assert/strict';
import { merge3, splitLines, diffLines } from '../web/src/file-merge.ts';

const L = (...lines: string[]) => lines.map((l) => `${l}\n`).join('');

test('splitLines keeps each line ending, CRLF and a last line without one', () => {
  assert.deepEqual(splitLines('a\r\nb\nc'), ['a\r\n', 'b\n', 'c']);
  assert.deepEqual(splitLines(''), []);
  assert.deepEqual(splitLines('a\n'), ['a\n']);
});

test('diffLines finds the changed stretches of two line lists', () => {
  assert.deepEqual(diffLines(['a', 'b', 'c'], ['a', 'b', 'c']), []);
  assert.deepEqual(diffLines(['a', 'b', 'c'], ['a', 'x', 'c']), [{ aFrom: 1, aTo: 2, bFrom: 1, bTo: 2 }]);
  assert.deepEqual(diffLines(['a', 'c'], ['a', 'b', 'c']), [{ aFrom: 1, aTo: 1, bFrom: 1, bTo: 2 }]);
  assert.deepEqual(diffLines(['a', 'b', 'c'], ['a', 'c']), [{ aFrom: 1, aTo: 2, bFrom: 1, bTo: 1 }]);
  assert.deepEqual(diffLines([], ['a']), [{ aFrom: 0, aTo: 0, bFrom: 0, bTo: 1 }]);
});

test('merge3: changes in different places both go in, with no clash', () => {
  const base = L('uno', 'dos', 'tres', 'cuatro', 'cinco');
  const mine = L('UNO', 'dos', 'tres', 'cuatro', 'cinco');
  const theirs = L('uno', 'dos', 'tres', 'cuatro', 'CINCO');
  const r = merge3(base, mine, theirs);
  assert.equal(r.text, L('UNO', 'dos', 'tres', 'cuatro', 'CINCO'));
  assert.deepEqual(r.clashes, []);
  assert.equal(r.theirsIn, 1);
});

test('merge3: the same change on both sides is no clash', () => {
  const base = L('a', 'b', 'c');
  const same = L('a', 'B', 'c');
  const r = merge3(base, same, same);
  assert.equal(r.text, same);
  assert.deepEqual(r.clashes, []);
});

test('merge3: both changed the same lines — yours stays and the place is marked', () => {
  const base = L('a', 'b', 'c', 'd');
  const mine = L('a', 'mío', 'c', 'd');
  const theirs = L('a', 'suyo', 'suyo 2', 'c', 'D');
  const r = merge3(base, mine, theirs);
  // The clash keeps your line; their change elsewhere (d → D) still goes in.
  assert.equal(r.text, L('a', 'mío', 'c', 'D'));
  assert.deepEqual(r.clashes, [{ from: 1, to: 2 }]);
  assert.equal(r.theirsIn, 1);
});

test('merge3: two insertions at the same place clash', () => {
  const base = L('a', 'b');
  const r = merge3(base, L('a', 'x', 'b'), L('a', 'y', 'b'));
  assert.equal(r.text, L('a', 'x', 'b'));
  assert.deepEqual(r.clashes, [{ from: 1, to: 2 }]);
});

test('merge3: your deletion against their change of those lines clashes, and the clash is an empty place', () => {
  const base = L('a', 'b', 'c');
  const r = merge3(base, L('a', 'c'), L('a', 'B', 'c'));
  assert.equal(r.text, L('a', 'c'));
  assert.deepEqual(r.clashes, [{ from: 1, to: 1 }]);
});

test('merge3: only they changed it — the result is theirs', () => {
  const base = L('a', 'b');
  const theirs = L('a', 'b', 'c');
  const r = merge3(base, base, theirs);
  assert.equal(r.text, theirs);
  assert.equal(r.theirsIn, 1);
});

test('merge3: only you changed it — the result is yours', () => {
  const base = L('a', 'b');
  const mine = L('z', 'a', 'b');
  const r = merge3(base, mine, base);
  assert.equal(r.text, mine);
  assert.equal(r.theirsIn, 0);
});

test('merge3: line endings and a last line without one are kept', () => {
  const base = 'a\r\nb\r\nc';
  const mine = 'A\r\nb\r\nc';
  const theirs = 'a\r\nb\r\nC';
  assert.equal(merge3(base, mine, theirs).text, 'A\r\nb\r\nC');
});

test('merge3: an empty file you started and theirs is new too', () => {
  const r = merge3('', L('mío'), L('suyo'));
  assert.equal(r.text, L('mío'));
  assert.deepEqual(r.clashes, [{ from: 0, to: 1 }]);
});

test('merge3: a big file with changes far apart merges quickly', () => {
  const lines = Array.from({ length: 20_000 }, (_, i) => `line ${i}`);
  const base = L(...lines);
  const mineLines = [...lines]; mineLines[10] = 'mine';
  const theirsLines = [...lines]; theirsLines[19_990] = 'theirs';
  const started = Date.now();
  const r = merge3(base, L(...mineLines), L(...theirsLines));
  assert.ok(Date.now() - started < 2000, 'under two seconds');
  assert.deepEqual(r.clashes, []);
  assert.ok(r.text.includes('mine\n') && r.text.includes('theirs\n'));
});

test('merge3: files too different to compare line by line clash as one block, yours kept', () => {
  const base = L(...Array.from({ length: 6000 }, (_, i) => `b${i}`));
  const mine = L(...Array.from({ length: 6000 }, (_, i) => `m${i}`));
  const theirs = L(...Array.from({ length: 6000 }, (_, i) => `t${i}`));
  const r = merge3(base, mine, theirs);
  assert.equal(r.text, mine);
  assert.equal(r.clashes.length, 1);
});

test('diffLines and merge3 on random texts: the changes rebuild the other side, one-sided merges give that side', () => {
  let seed = 42;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed % n; };
  const text = () => Array.from({ length: rnd(30) }, () => ['a', 'b', 'c', 'd', 'e'][rnd(5)]!);
  for (let round = 0; round < 400; round++) {
    const a = text();
    const b = text();
    // Applying the changes to a gives b.
    const rebuilt: string[] = [];
    let at = 0;
    for (const h of diffLines(a, b)) { rebuilt.push(...a.slice(at, h.aFrom), ...b.slice(h.bFrom, h.bTo)); at = h.aTo; }
    rebuilt.push(...a.slice(at));
    assert.deepEqual(rebuilt, b);
    const A = L(...a);
    const B = L(...b);
    assert.equal(merge3(A, B, A).text, B);
    assert.equal(merge3(A, A, B).text, B);
    assert.equal(merge3(A, B, B).text, B);
  }
});

test('merge3: changes that touch are a clash, as git does: shown, never merged by guess', () => {
  const base = L('a', 'b', 'c', 'd');
  // Next lines changed by each side.
  const r = merge3(base, L('a', 'B', 'c', 'd'), L('a', 'b', 'C', 'd'));
  assert.equal(r.text, L('a', 'B', 'c', 'd'));
  assert.deepEqual(r.clashes, [{ from: 1, to: 3 }]);
  // A change next to a deletion.
  const d = merge3(base, L('a', 'B', 'c', 'd'), L('a', 'b', 'd'));
  assert.equal(d.clashes.length, 1);
  assert.equal(d.text, L('a', 'B', 'c', 'd'));
  // One untouched line between them is enough to merge both.
  const ok = merge3(L('a', 'b', 'c', 'd', 'e'), L('a', 'B', 'c', 'd', 'e'), L('a', 'b', 'c', 'D', 'e'));
  assert.equal(ok.text, L('a', 'B', 'c', 'D', 'e'));
  assert.deepEqual(ok.clashes, []);
});

test('merge3 on random edits by both sides: as git merge-file when it merges cleanly; else yours survives and theirs lands where you did not touch', async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  let git = true;
  try { execFileSync('git', ['--version'], { stdio: 'ignore' }); } catch { git = false; }
  const dir = await mkdtemp(join(tmpdir(), 'merge3-'));
  let seed = 7;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed % n; };
  const edit = (lines: string[], tag: string) => {
    const out = [...lines];
    for (let k = rnd(3) + 1; k > 0; k--) {
      const at = rnd(out.length + 1);
      const what = rnd(3);
      if (what === 0) out.splice(at, 0, `${tag}${rnd(100)}`);
      else if (what === 1 && at < out.length) out.splice(at, 1);
      else if (at < out.length) out[at] = `${tag}${rnd(100)}`;
    }
    return out;
  };
  let clean = 0;
  try {
    for (let round = 0; round < 300; round++) {
      const base = Array.from({ length: 4 + rnd(16) }, (_, i) => `l${i}`);
      const mine = edit(base, 'm');
      const theirs = edit(base, 't');
      const r = merge3(L(...base), L(...mine), L(...theirs));
      if (git) {
        const files = ['mine', 'base', 'theirs'].map((n) => join(dir, n));
        await Promise.all([writeFile(files[0]!, L(...mine)), writeFile(files[1]!, L(...base)), writeFile(files[2]!, L(...theirs))]);
        let out: string | null;
        try { out = execFileSync('git', ['merge-file', '-p', ...files], { encoding: 'utf8' }); } catch { out = null; }
        if (out !== null) { clean++; assert.deepEqual([r.text, r.clashes], [out, []], `round ${round}: ${JSON.stringify({ base, mine, theirs })}`); }
      }
      // Every line you wrote is in the result.
      for (const h of diffLines(base, mine)) assert.ok(L(...r.text.split('\n').slice(0, -1)).includes(L(...mine.slice(h.bFrom, h.bTo))), `round ${round}: yours survives`);
      // Their change lands wherever you did not touch near it.
      const mineH = diffLines(base, mine);
      for (const h of diffLines(base, theirs)) {
        if (mineH.some((m) => m.aFrom <= h.aTo && h.aFrom <= m.aTo)) continue;
        assert.ok(r.text.includes(L(...theirs.slice(h.bFrom, h.bTo))), `round ${round}: theirs lands`);
      }
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
  if (git) assert.ok(clean > 50, `enough clean merges to compare (${clean})`);
});
