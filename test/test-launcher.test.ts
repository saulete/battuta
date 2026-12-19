import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { checkEnv } from '../scripts/check-lib.ts';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CONCURRENCY_CEILING, concurrency, exitCode, isMain, launch, onlyFromEnv, recordArgs, shard, splitOnly, testArgs } from '../scripts/test.ts';
import { tempDir } from './helpers.ts';

/** `npm test` (scripts/test.ts): the whole suite, its guards, how many files at once, and its exit. */

test('npm test is the launcher, and every run keeps the guards and the whole suite, with or without arguments', async () => {
  const pkg = JSON.parse(await readFile(resolve(import.meta.dirname, '..', 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  assert.equal(pkg.scripts.test, 'node scripts/test.ts');
  for (const files of [null, 1, 16, CONCURRENCY_CEILING]) {
    for (const extra of [[], ['--test-name-pattern=x']]) {
      const a = testArgs(extra, files);
      assert.equal(a[0], '--test');
      const imports = a.flatMap((x, i) => (x === '--import' ? [a[i + 1]] : []));
      assert.deepEqual(imports, ['./test/clean-git-env.ts', './test/watchdog.ts'], 'git variables cleared and each file watched');
      assert.ok(a.includes('--test-timeout=120000'), 'the limit per test');
      assert.ok(a.includes('test/**/*.test.ts'), 'the whole suite: arguments never replace it');
      assert.deepEqual(a.slice(a.length - extra.length), extra);
      assert.equal(a.filter((x) => x.startsWith('--test-concurrency')).length, files === null ? 0 : 1);
    }
  }
});

test('--only runs those files instead of the whole suite, with the same guards', () => {
  assert.deepEqual(splitOnly(['--test-name-pattern=x']), { only: null, rest: ['--test-name-pattern=x'] });
  assert.deepEqual(splitOnly(['--only', 'test/a.test.ts', 'test/b.test.ts']), { only: ['test/a.test.ts', 'test/b.test.ts'], rest: [] });
  assert.deepEqual(splitOnly(['--x', '--only', 'test/a.test.ts', '--y']), { only: ['test/a.test.ts'], rest: ['--x', '--y'] });
  assert.deepEqual(splitOnly(['--only']), { only: [], rest: [] });
  assert.equal(onlyFromEnv({}), null);
  assert.equal(onlyFromEnv({ BATTUTA_TEST_ONLY: '  ' }), null);
  assert.deepEqual(onlyFromEnv({ BATTUTA_TEST_ONLY: ' test/a.test.ts  test/b.test.ts\n' }), ['test/a.test.ts', 'test/b.test.ts']);
  const a = testArgs(['--y'], 2, ['test/a.test.ts']);
  assert.deepEqual(a.flatMap((x, i) => (x === '--import' ? [a[i + 1]] : [])), ['./test/clean-git-env.ts', './test/watchdog.ts']);
  assert.ok(a.includes('--test-timeout=120000'));
  assert.ok(!a.includes('test/**/*.test.ts'), 'not the whole suite');
  assert.deepEqual(a.slice(-2), ['test/a.test.ts', '--y']);
});

test('BATTUTA_TEST_SHARD «i/n» runs one part of the suite, with the same guards; anything else is the whole suite', () => {
  assert.equal(shard({}), null);
  assert.equal(shard({ BATTUTA_TEST_SHARD: '2/4' }), '2/4');
  assert.equal(shard({ BATTUTA_TEST_SHARD: ' 1/1 ' }), '1/1');
  for (const bad of ['0/4', '5/4', '1/0', 'a/b', '1', '1/2/3']) assert.equal(shard({ BATTUTA_TEST_SHARD: bad }), null, bad);
  const a = testArgs([], null, null, '3/4');
  assert.ok(a.includes('--test-shard=3/4'));
  assert.ok(a.includes('test/**/*.test.ts'), 'still the whole suite, split');
  assert.deepEqual(a.flatMap((x, i) => (x === '--import' ? [a[i + 1]] : [])), ['./test/clean-git-env.ts', './test/watchdog.ts']);
  // A whole check, and every test that starts a suite of its own, runs all of it.
  assert.equal(checkEnv({ BATTUTA_TEST_SHARD: '3/4' }).BATTUTA_TEST_SHARD, undefined);
});

test('files at once: Node decides unless BATTUTA_TEST_CONCURRENCY says 1 to the ceiling; a bad value is Node\'s choice', () => {
  assert.equal(concurrency({}), null);
  assert.equal(concurrency({ BATTUTA_TEST_CONCURRENCY: '3' }), 3);
  assert.equal(concurrency({ BATTUTA_TEST_CONCURRENCY: ' 16 ' }), 16);
  assert.equal(concurrency({ BATTUTA_TEST_CONCURRENCY: String(CONCURRENCY_CEILING) }), CONCURRENCY_CEILING);
  for (const bad of ['0', '-1', '2.5', 'Infinity', 'abc', '', ' ', String(CONCURRENCY_CEILING + 1), '1e3']) assert.equal(concurrency({ BATTUTA_TEST_CONCURRENCY: bad }), null, bad);
});

test('the launcher runs when reached through a link, and only as the program', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const real = fileURLToPath(new URL('../scripts/test.ts', import.meta.url));
    const link = join(dir, 'linked');
    await symlink(resolve(import.meta.dirname, '..'), link, 'junction');
    assert.equal(isMain(join(link, 'scripts', 'test.ts'), pathToFileURL(real).href), true, 'through a linked folder');
    assert.equal(isMain(real, pathToFileURL(real).href), true);
    assert.equal(isMain(fileURLToPath(import.meta.url), pathToFileURL(real).href), false, 'imported by another file');
    assert.equal(isMain(undefined, pathToFileURL(real).href), false);
    assert.equal(isMain(join(dir, 'missing.ts'), pathToFileURL(real).href), false);
  } finally { await cleanup(); }
});

test('the run exits with the runner\'s code; a runner killed or ended without one is never a success', async () => {
  assert.equal(exitCode(0, null), 0);
  assert.equal(exitCode(1, null), 1);
  assert.equal(exitCode(null, 'SIGKILL'), 137);
  assert.equal(exitCode(null, 'SIGTERM'), 143);
  assert.equal(exitCode(null, null), 1);
  assert.equal(await launch(['-e', '0']), 0);
  assert.equal(await launch(['-e', 'process.exit(3)']), 3);
  const killed = await launch(['-e', "process.kill(process.pid, 'SIGKILL')"]);
  assert.notEqual(killed, 0);
  if (process.platform !== 'win32') assert.equal(killed, 137);
});

test('npm test end to end, started through a link: runs the suite of the folder it is in, and its exit follows the tests', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    // A tiny project: the two imports the launcher always loads, and a suite of one test.
    await mkdir(join(dir, 'test'), { recursive: true });
    await writeFile(join(dir, 'test', 'clean-git-env.ts'), '');
    await writeFile(join(dir, 'test', 'watchdog.ts'), '');
    const link = join(dir, 'battuta');
    await symlink(resolve(import.meta.dirname, '..'), link, 'junction');
    const run = () => spawnSync(process.execPath, [join(link, 'scripts', 'test.ts'), '--test-reporter=spec'], { cwd: dir, env: checkEnv(process.env), encoding: 'utf8' });
    await writeFile(join(dir, 'test', 'a.test.ts'), "import { test } from 'node:test';\ntest('one', () => {});\n");
    const green = run();
    assert.equal(green.status, 0, green.stdout + green.stderr);
    assert.match(green.stdout, /ℹ tests 1\n/);
    await writeFile(join(dir, 'test', 'a.test.ts'), "import { test } from 'node:test';\ntest('one', () => { throw new Error('red'); });\n");
    const red = run();
    assert.equal(red.status, 1, red.stdout + red.stderr);
    assert.match(red.stdout, /ℹ fail 1\n/);
  } finally { await cleanup(); }
});

/** A tiny project next to a link to this one: the two imports the launcher always loads, and its tests. */
async function tinyProject(dir: string, tests: Record<string, string>) {
  await mkdir(join(dir, 'test'), { recursive: true });
  await mkdir(join(dir, '.ci'), { recursive: true });
  await writeFile(join(dir, 'test', 'clean-git-env.ts'), '');
  await writeFile(join(dir, 'test', 'watchdog.ts'), '');
  for (const [name, body] of Object.entries(tests)) await writeFile(join(dir, 'test', name), body);
  const link = join(dir, 'battuta');
  await symlink(resolve(import.meta.dirname, '..'), link, 'junction');
  return (env: NodeJS.ProcessEnv) => spawnSync(process.execPath, [join(link, 'scripts', 'test.ts'), '--test-reporter=spec'], { cwd: dir, env: { ...checkEnv(process.env), ...env }, encoding: 'utf8' });
}
const one = (name: string) => `import { test } from 'node:test';\ntest('${name}', () => {});\n`;

test('BATTUTA_TEST_ONLY runs only those files, as --only does', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const run = await tinyProject(dir, { 'a.test.ts': one('ran a'), 'b.test.ts': one('ran b'), 'c.test.ts': one('ran c') });
    const res = run({ BATTUTA_TEST_ONLY: 'test/a.test.ts test/c.test.ts' });
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.deepEqual([...res.stdout.matchAll(/✔ (ran \w)/g)].map((m) => m[1]).sort(), ['ran a', 'ran c']);
  } finally { await cleanup(); }
});

test('BATTUTA_TEST_SHARD with times kept: each part runs the files the times give it, every file once; with none, Node\'s parts', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const run = await tinyProject(dir, { 'a.test.ts': one('ran a'), 'b.test.ts': one('ran b'), 'c.test.ts': one('ran c') });
    const ran = (out: string) => [...out.matchAll(/✔ (ran \w)/g)].map((m) => m[1]).sort();
    // No times: Node's own parts, and it says so.
    const plain = run({ BATTUTA_TEST_SHARD: '1/2' });
    assert.equal(plain.status, 0, plain.stdout + plain.stderr);
    assert.match(plain.stderr, /Node's count of files/);
    // a takes as long as b and c together: a alone in one part, b and c in the other.
    await writeFile(join(dir, '.ci', 'test-durations.json'), JSON.stringify({ 'test/a.test.ts': 200, 'test/b.test.ts': 100, 'test/c.test.ts': 100 }));
    const [p1, p2] = [run({ BATTUTA_TEST_SHARD: '1/2' }), run({ BATTUTA_TEST_SHARD: '2/2' })];
    assert.equal(p1.status, 0, p1.stdout + p1.stderr);
    assert.equal(p2.status, 0, p2.stdout + p2.stderr);
    assert.deepEqual(ran(p1.stdout), ['ran a']);
    assert.deepEqual(ran(p2.stdout), ['ran b', 'ran c']);
    assert.match(p1.stderr, /part 1\/2 by the times kept: 1 files/);
    // More parts than files: a part with nothing to run passes, and never runs Node's default pattern.
    const empty = run({ BATTUTA_TEST_SHARD: '4/4' });
    assert.equal(empty.status, 0, empty.stdout + empty.stderr);
    assert.deepEqual(ran(empty.stdout), []);
  } finally { await cleanup(); }
});

test('BATTUTA_TEST_RECORD: the usual output and the record in that file; a suite a test starts does not write over it', async () => {
  assert.deepEqual(recordArgs({}), []);
  assert.deepEqual(recordArgs({ BATTUTA_TEST_RECORD: '  ' }), []);
  const r = recordArgs({ BATTUTA_TEST_RECORD: 'rec.jsonl' });
  assert.deepEqual(r.slice(0, 2), ['--test-reporter=spec', '--test-reporter-destination=stdout'], 'the usual output stays');
  assert.match(r[2]!, /^--test-reporter=.*test-record\.ts$/);
  assert.equal(r[3], '--test-reporter-destination=rec.jsonl');
  const { dir, cleanup } = await tempDir();
  try {
    const run = await tinyProject(dir, {
      'a.test.ts': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('no record for the tests', () => { assert.equal(process.env.BATTUTA_TEST_RECORD, undefined); });\ntest('later', { skip: true }, () => {});\n",
    });
    const res = run({ BATTUTA_TEST_RECORD: join(dir, 'rec.jsonl') });
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /✔ no record for the tests/, 'the usual output');
    const rows = (await readFile(join(dir, 'rec.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
    assert.deepEqual(rows.filter((x) => 'test' in x), [
      { file: 'test/a.test.ts', test: 'no record for the tests', state: 'run' },
      { file: 'test/a.test.ts', test: 'later', state: 'skip' },
    ]);
    assert.ok(rows.some((x) => x.file === 'test/a.test.ts' && typeof x.ms === 'number'), 'the file\'s time');
  } finally { await cleanup(); }
});
