import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { FILE_MAX_DEFAULT_MS, SILENT_MAX_DEFAULT_MIN, positive, testLimits } from '../scripts/test-limits.ts';
import { tempDir } from './helpers.ts';

/**
 * The watchdog of each test file (test/watchdog.ts): a file that stays alive past its limit,
 * whether a timer keeps it open or its thread is stuck in synchronous code, is stopped with a
 * message that names it, and fails the run even if its tests passed.
 */
const ROOT = resolve(import.meta.dirname, '..');
const FIXTURES = join('test', 'fixtures', 'watchdog');
/**
 * The fixtures' limit: long enough for a file to start and pass its test on a busy machine before it
 * is stopped (1.5 s was not, and a fixture stopped before its test passed said less).
 */
const LIMIT_MS = 8000;

function runner(files: string[], env: NodeJS.ProcessEnv): Promise<{ code: number | null; out: string; ms: number }> {
  const clean = { ...process.env, ...env };
  for (const k of Object.keys(clean)) if (k.startsWith('NODE_TEST_')) delete clean[k];
  const started = Date.now();
  const c = spawn(process.execPath, ['--test', '--import', './test/watchdog.ts', '--test-reporter=spec', ...files.map((f) => join(FIXTURES, f))], { cwd: ROOT, env: clean, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  c.stdout.on('data', (d: Buffer) => { out += d.toString('utf8'); });
  c.stderr.on('data', (d: Buffer) => { out += d.toString('utf8'); });
  return new Promise((r) => c.on('close', (code) => r({ code, out, ms: Date.now() - started })));
}

test('a file kept alive by a timer, or stuck in synchronous code after its tests passed, is stopped, named and fails the run', async () => {
  const r = await runner(['open-timer.test.mts', 'stuck-after.test.mts'], { BATTUTA_TEST_FILE_MAX_MS: String(LIMIT_MS) });
  assert.notEqual(r.code, 0, r.out);
  assert.ok(r.ms < 60_000, `ended in ${r.ms} ms`);
  assert.match(r.out, new RegExp(`watchdog: test.fixtures.watchdog.open-timer\\.test\\.mts still running after ${LIMIT_MS} ms \\(BATTUTA_TEST_FILE_MAX_MS\\); stopping it\\. kept alive by: .*Timeout`));
  assert.match(r.out, new RegExp(`watchdog: test.fixtures.watchdog.stuck-after\\.test\\.mts still running after ${LIMIT_MS} ms .*its main thread does not answer \\(stuck in synchronous code\\)`));
  assert.match(r.out, /ℹ fail 2/, 'both files fail');
  assert.match(r.out, /✔ passes, and leaves a timer open/, 'though its test had passed');
});

test('what the stopped file left running goes with it: a child holding the runner\'s pipe does not keep the run waiting', async () => {
  const { dir, cleanup } = await tempDir();
  const pidFile = join(dir, 'child.pid');
  try {
    const r = await runner(['leaves-child.test.mts'], { BATTUTA_TEST_FILE_MAX_MS: String(LIMIT_MS), CHILD_PID_FILE: pidFile });
    assert.notEqual(r.code, 0, r.out);
    assert.ok(r.ms < 30_000, `ended in ${r.ms} ms`);
    assert.match(r.out, new RegExp(`watchdog: test.fixtures.watchdog.leaves-child\\.test\\.mts still running after ${LIMIT_MS} ms .*ProcessWrap`));
    const child = Number(await readFile(pidFile, 'utf8'));
    assert.throws(() => process.kill(child, 0), 'the child is gone');
  } finally {
    const child = Number(await readFile(pidFile, 'utf8').catch(() => '0'));
    if (child) { try { process.kill(child, 'SIGKILL'); } catch { /* gone */ } }
    await cleanup();
  }
});

test('armed once per test file, in its main thread only: not in a worker or a forked child a test starts, nor in its own thread', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const trace = join(dir, 'trace.txt');
    const r = await runner(['workers.test.mts'], { BATTUTA_TEST_WATCHDOG_TRACE: trace });
    assert.equal(r.code, 0, r.out);
    const lines = (await readFile(trace, 'utf8')).trim().split('\n').map((l) => l.split(' '));
    // Three loads: the file's main thread (armed), the test's worker and the forked child (both
    // idle). The watchdog's own thread would be a fourth.
    assert.equal(lines.length, 3, JSON.stringify(lines));
    const armed = lines.filter((l) => l[2] === 'armed');
    assert.equal(armed.length, 1, JSON.stringify(lines));
    assert.equal(armed[0]![1], '0', 'the main thread');
    assert.ok(lines.some((l) => l[2] === 'idle' && l[0] === armed[0]![0] && l[1] !== '0'), 'the test\'s worker loads it and stays idle');
    assert.ok(lines.some((l) => l[2] === 'idle' && l[0] !== armed[0]![0]), 'the forked child loads it and stays idle');
  } finally { await cleanup(); }
});

test('the limits: never zero, «none» or a word; the file\'s limit always comes before the silence one', () => {
  for (const bad of [undefined, '', ' ', '0', '-5', 'Infinity', 'abc', '1e99']) assert.equal(positive(bad, 7, 100), 7, String(bad));
  assert.equal(positive('2.5', 7, 100), 2.5);
  assert.deepEqual(testLimits({}), { fileMaxMs: FILE_MAX_DEFAULT_MS, silentMaxMs: SILENT_MAX_DEFAULT_MIN * 60_000, warning: null });
  assert.deepEqual(testLimits({ BATTUTA_TEST_FILE_MAX_MS: '1500', BATTUTA_CHECK_SILENT_MIN: '0.1' }), { fileMaxMs: 1500, silentMaxMs: 6000, warning: null });
  const inverted = testLimits({ BATTUTA_TEST_FILE_MAX_MS: String(20 * 60_000) });
  assert.equal(inverted.fileMaxMs, FILE_MAX_DEFAULT_MS);
  assert.equal(inverted.silentMaxMs, SILENT_MAX_DEFAULT_MIN * 60_000);
  assert.match(inverted.warning!, /must stay under BATTUTA_CHECK_SILENT_MIN/);
});
