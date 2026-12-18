import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DURATIONS_FILE, durationsOf, partFiles, planParts, readDurations, suiteFiles } from '../scripts/test-shards.ts';
import { tempDir } from './helpers.ts';

/** The CI's parts of the suite by the times kept (scripts/test-shards.ts): balanced, complete, the same everywhere. */

const files = (n: number) => Array.from({ length: n }, (_, i) => `test/f${String(i).padStart(2, '0')}.test.ts`);
const every = (parts: { files: string[] }[]) => parts.flatMap((p) => p.files).sort();

test('every file in exactly one part, whatever the times and the number of parts', () => {
  const all = files(23);
  const durations = Object.fromEntries(all.slice(0, 15).map((f, i) => [f, (i * 7919) % 500]));
  for (const n of [1, 2, 3, 4, 7, 23, 30]) {
    const parts = planParts(all, durations, n);
    assert.equal(parts.length, n);
    assert.deepEqual(every(parts), [...all].sort(), `n=${n}`);
  }
});

test('the longest first, each to the part with the least time: a few long files no longer make one part twice another', () => {
  // The shape the CI had: four long files that fall together by count, and many short ones.
  const all = files(40);
  const durations: Record<string, number> = Object.fromEntries(all.map((f) => [f, 10]));
  for (const f of ['test/f00.test.ts', 'test/f04.test.ts', 'test/f08.test.ts', 'test/f12.test.ts']) durations[f] = 300;
  const byCount = [0, 1, 2, 3].map((i) => all.filter((_, k) => k % 4 === i).reduce((s, f) => s + durations[f]!, 0));
  assert.ok(Math.max(...byCount) / Math.min(...byCount) > 5, 'by count, the long ones share a part');
  const parts = planParts(all, durations, 4);
  assert.deepEqual(parts.map((p) => p.ms), [390, 390, 390, 390]);
  assert.deepEqual(parts.map((p) => p.files[0]), ['test/f00.test.ts', 'test/f04.test.ts', 'test/f08.test.ts', 'test/f12.test.ts'], 'each part starts with its longest');
});

test('files with no time are placed first, as the median of the others, spread over the parts', () => {
  const durations = { 'test/a.test.ts': 100, 'test/b.test.ts': 40, 'test/c.test.ts': 30, 'test/d.test.ts': 10 };
  const parts = planParts(['test/new2.test.ts', 'test/a.test.ts', 'test/b.test.ts', 'test/c.test.ts', 'test/d.test.ts', 'test/new1.test.ts'], durations, 2);
  assert.deepEqual(parts.map((p) => p.files[0]), ['test/new1.test.ts', 'test/new2.test.ts'], 'one new file at the head of each part');
  assert.deepEqual(parts.map((p) => p.unmeasured), [1, 1]);
  // The median of 100, 40, 30 and 10 is 35: each new file counts 35.
  assert.equal(parts[0]!.ms + parts[1]!.ms, 100 + 40 + 30 + 10 + 2 * 35);
  // No times at all: every file counts the same, so the parts are as even as the count.
  assert.deepEqual(planParts(files(9), {}, 4).map((p) => p.files.length), [3, 2, 2, 2]);
});

test('the same files and times give the same parts on every machine, in whatever order they come', () => {
  const all = files(30);
  const durations = Object.fromEntries(all.map((f, i) => [f, i % 3 === 0 ? 50 : 50 - (i % 5)]));
  const a = planParts(all, durations, 4);
  const b = planParts([...all].reverse(), { ...durations }, 4);
  assert.deepEqual(a, b);
});

test('the times kept: missing, broken or empty is none (Node\'s own parts); a value that is not a time is left out', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const p = join(dir, 'd.json');
    assert.equal(readDurations(p), null, 'missing');
    await writeFile(p, '{ cut');
    assert.equal(readDurations(p), null, 'not JSON');
    await writeFile(p, '[1, 2]');
    assert.equal(readDurations(p), null, 'not a map');
    await writeFile(p, '{}');
    assert.equal(readDurations(p), null, 'empty');
    await writeFile(p, JSON.stringify({ 'test/a.test.ts': 12, 'test/b.test.ts': -1, 'test/c.test.ts': 'x', 'test/d.test.ts': null }));
    assert.deepEqual(readDurations(p), { 'test/a.test.ts': 12 });
  } finally { await cleanup(); }
});

test('the suite is test/**/*.test.ts from the top, with «/», sorted, without node_modules', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    await mkdir(join(dir, 'test', 'sub'), { recursive: true });
    await mkdir(join(dir, 'test', 'node_modules', 'x'), { recursive: true });
    for (const f of ['test/b.test.ts', 'test/a.test.ts', 'test/sub/c.test.ts', 'test/helper.ts', 'test/node_modules/x/d.test.ts', 'e.test.ts']) await writeFile(join(dir, f), '');
    assert.deepEqual(suiteFiles(dir), ['test/a.test.ts', 'test/b.test.ts', 'test/sub/c.test.ts']);
  } finally { await cleanup(); }
});

test('a part of the whole suite: by the times kept when there are some, Node\'s count of files when not', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    await mkdir(join(dir, 'test'), { recursive: true });
    await mkdir(join(dir, '.ci'), { recursive: true });
    const all = ['test/a.test.ts', 'test/b.test.ts', 'test/c.test.ts', 'test/d.test.ts', 'test/e.test.ts'];
    for (const f of all) await writeFile(join(dir, f), '');
    const none = partFiles('1/2', dir);
    assert.ok('fallback' in none && /Node's count of files/.test(none.fallback));
    await writeFile(join(dir, DURATIONS_FILE), JSON.stringify({ 'test/a.test.ts': 900, 'test/b.test.ts': 100, 'test/c.test.ts': 100, 'test/gone.test.ts': 5000 }));
    const [one, two] = [partFiles('1/2', dir), partFiles('2/2', dir)];
    assert.ok('files' in one && 'files' in two);
    assert.deepEqual([...one.files, ...two.files].sort(), all, 'every file once; a time for a file that is gone counts for nothing');
    assert.match(one.note, /part 1\/2 by the times kept: \d+ files, [\d.]+ min measured/);
    assert.match(one.note + two.note, /with no time yet/, 'the new files are said');
  } finally { await cleanup(); }
});

test('the times of the records: each file\'s median, rounded, sorted by file', () => {
  assert.deepEqual(durationsOf([
    { file: 'test/b.test.ts', ms: 10.4 }, { file: 'test/a.test.ts', ms: 3 }, { file: 'test/a.test.ts', ms: 9 }, { file: 'test/a.test.ts', ms: 5 },
    { file: 'test/c.test.ts' },
  ]), { 'test/a.test.ts': 5, 'test/b.test.ts': 10 });
});

test('the times kept cover today\'s suite well enough, and the real parts take every file once', () => {
  const all = suiteFiles();
  const durations = readDurations(DURATIONS_FILE);
  assert.ok(durations, `${DURATIONS_FILE} is there and readable`);
  const parts = planParts(all, durations, 4);
  assert.deepEqual(every(parts), all);
  const unmeasured = parts.reduce((s, p) => s + p.unmeasured, 0);
  assert.ok(unmeasured <= all.length / 10, `${unmeasured} of ${all.length} test files have no time: bring the times from the CI (scripts/test-baselines.ts)`);
});
