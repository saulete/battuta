import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { readRecords, recordLines, type RecordLine } from '../scripts/test-record.ts';
import { INVENTORY_FILE, compare, inventoryOf, report, type Inventory } from '../scripts/test-inventory.ts';
import { suiteFiles } from '../scripts/test-shards.ts';
import { checkEnv } from '../scripts/check-lib.ts';
import { tempDir } from './helpers.ts';

/**
 * The run's record (scripts/test-record.ts) and the suite's inventory (scripts/test-inventory.ts,
 * scripts/test-baselines.ts): a test of the photo that is gone, or a new skip or todo, is red.
 */

const ROOT = resolve(import.meta.dirname, '..');

async function* events(list: { type: string; data: Record<string, unknown> }[]) { for (const e of list) yield e; }
async function lines(list: { type: string; data: Record<string, unknown> }[], cwd = '/repo'): Promise<RecordLine[]> {
  const out: RecordLine[] = [];
  for await (const l of recordLines(events(list), cwd)) out.push(l);
  return out;
}

test('the record: each test by its whole name, subtests under their parent, skip and todo, each file\'s time; a file that fails outside its tests is no test', async () => {
  const file = '/repo/test/a.test.ts';
  const got = await lines([
    { type: 'test:start', data: { file, name: 'one', nesting: 0 } },
    { type: 'test:pass', data: { file, name: 'child a', nesting: 1 } },
    { type: 'test:pass', data: { file, name: 'grandchild', nesting: 2 } },
    { type: 'test:fail', data: { file, name: 'child b', nesting: 1 } },
    { type: 'test:pass', data: { file, name: 'one', nesting: 0 } },
    { type: 'test:pass', data: { file, name: 'later', nesting: 0, skip: 'not today' } },
    { type: 'test:pass', data: { file, name: 'some day', nesting: 0, todo: true } },
    { type: 'test:pass', data: { file, name: 'kept', nesting: 0, skip: false } },
    { type: 'test:pass', data: { name: 'no file', nesting: 0 } },
    { type: 'test:fail', data: { file, name: 'test/a.test.ts', nesting: 0 } },
    { type: 'test:fail', data: { file, name: file, nesting: 0 } },
    { type: 'test:summary', data: { file, duration_ms: 1234.6 } },
    { type: 'test:summary', data: { duration_ms: 99 } },
  ]);
  const at = 'test/a.test.ts';
  assert.deepEqual(got, [
    { file: at, test: 'one', state: 'run' },
    { file: at, test: 'one › child a', state: 'run' },
    { file: at, test: 'one › child b', state: 'run' },
    { file: at, test: 'one › child b › grandchild', state: 'run' },
    { file: at, test: 'later', state: 'skip' },
    { file: at, test: 'some day', state: 'todo' },
    { file: at, test: 'kept', state: 'run' },
    { file: at, ms: 1235 },
  ]);
});

test('two files at once: their tests do not mix', async () => {
  const [a, b] = ['/repo/test/a.test.ts', '/repo/test/b.test.ts'];
  const got = await lines([
    { type: 'test:pass', data: { file: a, name: 'a child', nesting: 1 } },
    { type: 'test:pass', data: { file: b, name: 'b child', nesting: 1 } },
    { type: 'test:pass', data: { file: b, name: 'b', nesting: 0 } },
    { type: 'test:pass', data: { file: a, name: 'a', nesting: 0 } },
  ]);
  assert.deepEqual(got.map((l) => 'test' in l && `${l.file}: ${l.test}`), [
    'test/b.test.ts: b', 'test/b.test.ts: b › b child', 'test/a.test.ts: a', 'test/a.test.ts: a › a child',
  ]);
});

test('reading records: several files, a cut line and a stranger left out', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    await writeFile(join(dir, '1.jsonl'), '{"file":"test/a.test.ts","test":"x","state":"run"}\n{"file":"test/a.test.ts","ms":5}\n{"other":1}\n');
    await writeFile(join(dir, '2.jsonl'), '{"file":"test/b.test.ts","test":"y","state":"skip"}\n{"file":"test/b.te');
    assert.deepEqual(readRecords([join(dir, '1.jsonl'), join(dir, '2.jsonl')]), [
      { file: 'test/a.test.ts', test: 'x', state: 'run' }, { file: 'test/a.test.ts', ms: 5 }, { file: 'test/b.test.ts', test: 'y', state: 'skip' },
    ]);
  } finally { await cleanup(); }
});

const t = (file: string, name: string, state: 'run' | 'skip' | 'todo' = 'run'): RecordLine => ({ file, test: name, state });

test('the inventory: per file, every test sorted, and its skips and todos apart; the times are not in it', () => {
  assert.deepEqual(inventoryOf([
    t('test/b.test.ts', 'z'), t('test/a.test.ts', 'y', 'skip'), t('test/a.test.ts', 'x'), t('test/a.test.ts', 'w', 'todo'), { file: 'test/a.test.ts', ms: 3 },
  ]), {
    'test/a.test.ts': { tests: ['w', 'x', 'y'], skip: ['y'], todo: ['w'] },
    'test/b.test.ts': { tests: ['z'] },
  });
});

test('the comparison: a test gone, renamed, newly skipped or todo fails; a new test, or a skip that runs again, does not', () => {
  const before = inventoryOf([t('test/a.test.ts', 'one'), t('test/a.test.ts', 'two'), t('test/a.test.ts', 'old', 'skip'), t('test/b.test.ts', 'same'), t('test/b.test.ts', 'same')]);
  const same = compare(before, before);
  assert.deepEqual(same, { gone: [], newSkips: [], newTodos: [], added: 0 });
  assert.equal(report(same, before, before).ok, true);

  const better = inventoryOf([t('test/a.test.ts', 'one'), t('test/a.test.ts', 'two'), t('test/a.test.ts', 'old'), t('test/a.test.ts', 'new'), t('test/b.test.ts', 'same'), t('test/b.test.ts', 'same')]);
  assert.deepEqual(compare(before, better), { gone: [], newSkips: [], newTodos: [], added: 1 });
  assert.match(report(compare(before, better), before, better).text, /1 tests are not in the photo yet/);

  const worse = inventoryOf([t('test/a.test.ts', 'one', 'skip'), t('test/a.test.ts', 'two renamed'), t('test/a.test.ts', 'old', 'skip'), t('test/a.test.ts', 'new', 'todo'), t('test/b.test.ts', 'same')]);
  const c = compare(before, worse);
  assert.deepEqual(c.gone, ['test/a.test.ts: two', 'test/b.test.ts: same'], 'renamed and one of two of the same name');
  assert.deepEqual(c.newSkips, ['test/a.test.ts: one']);
  assert.deepEqual(c.newTodos, ['test/a.test.ts: new'], 'a new test that is a todo');
  const r = report(c, before, worse);
  assert.equal(r.ok, false);
  assert.match(r.text, /Tests of the photo this run did not see \(2\):\n {2}test\/a\.test\.ts: two\n/);
  assert.match(r.text, new RegExp(`take them out of ${INVENTORY_FILE.replace(/\./g, '\\.')}`));

  // A file that no longer loads: every one of its tests is gone.
  const withoutB = Object.fromEntries(Object.entries(before).filter(([f]) => f !== 'test/b.test.ts'));
  assert.deepEqual(compare(before, withoutB).gone, ['test/b.test.ts: same', 'test/b.test.ts: same']);
});

test('test-baselines end to end: write the photo and the times of a run, check a run against it', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const cli = (...args: string[]) => spawnSync(process.execPath, [join(ROOT, 'scripts', 'test-baselines.ts'), ...args], { cwd: dir, env: checkEnv(process.env), encoding: 'utf8' });
    await mkdir(join(dir, '.ci'));
    const rec = (name: string, rows: RecordLine[]) => writeFile(join(dir, name), rows.map((r) => JSON.stringify(r)).join('\n'));
    await rec('1.jsonl', [t('test/a.test.ts', 'one'), { file: 'test/a.test.ts', ms: 40 }]);
    await rec('2.jsonl', [t('test/b.test.ts', 'two'), { file: 'test/b.test.ts', ms: 60 }]);
    const none = cli('check', '1.jsonl', '2.jsonl');
    assert.equal(none.status, 1, 'no photo to compare with is red');
    assert.match(none.stderr, /there is no inventory to compare with/);
    const w = cli('write', '.ci', '1.jsonl', '2.jsonl');
    assert.equal(w.status, 0, w.stderr);
    assert.deepEqual(JSON.parse(await readFile(join(dir, '.ci', 'test-durations.json'), 'utf8')), { 'test/a.test.ts': 40, 'test/b.test.ts': 60 });
    assert.deepEqual(Object.keys(JSON.parse(await readFile(join(dir, INVENTORY_FILE), 'utf8')) as Inventory), ['test/a.test.ts', 'test/b.test.ts']);
    const green = cli('check', '1.jsonl', '2.jsonl');
    assert.equal(green.status, 0, green.stderr);
    assert.match(green.stdout, /the photo has 2 files, 2 tests, 0 skipped, 0 todo/);
    const red = cli('check', '1.jsonl');
    assert.equal(red.status, 1, 'a part missing: its tests are gone');
    assert.match(red.stderr, /test\/b\.test\.ts: two/);
    assert.equal(cli('nonsense').status, 2);
  } finally { await cleanup(); }
});

test('every test file the kept inventory names is still in the suite (a file taken out leaves it in the same change)', () => {
  assert.ok(existsSync(INVENTORY_FILE), `${INVENTORY_FILE} is there`);
  const inventory = JSON.parse(readFileSync(INVENTORY_FILE, 'utf8')) as Inventory;
  const suite = new Set(suiteFiles());
  assert.deepEqual(Object.keys(inventory).filter((f) => !suite.has(f)), []);
});
