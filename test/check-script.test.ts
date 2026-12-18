import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkEnv, passPath, processAlive, queueDir, readPass, repoDirs, turnPath, writePass } from '../scripts/check-lib.ts';
import { tempDir } from './helpers.ts';
import { concurrency, testArgs } from '../scripts/test.ts';
import { until } from './until.ts';

/**
 * `npm run check` end to end (scripts/check.ts) in a throwaway repository, with a stand-in npm
 * (test/fixtures/fake-npm.mjs, reached the way npm itself is: `npm_execpath`): which steps run, when
 * a green run is recorded, when the pre-push hook may leave a run out, the turn, a stop, and git's
 * variables from a hook.
 */
const CHECK = resolve(import.meta.dirname, '..', 'scripts', 'check.ts');
const FAKE_NPM = fileURLToPath(new URL('./fixtures/fake-npm.mjs', import.meta.url));
const base = checkEnv({ ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' });
delete base.BATTUTA_CHECK_FORCE;
delete base.BATTUTA_CHECK_WAIT_MIN;
delete base.BATTUTA_CHECK_TURN_MAX_MIN;
delete base.BATTUTA_CHECK_SILENT_MIN;
delete base.BATTUTA_CHECK_STOP_GRACE_MS;
delete base.BATTUTA_TEST_FILE_MAX_MS;
delete base.BATTUTA_CHECK_FULL;
// The turns of this file's runs: in a folder of its own, never with those of a real check going.
const turns = await tempDir();
after(() => turns.cleanup());
base.BATTUTA_CHECK_TURN_DIR = turns.dir;
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: base, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
/** The pre-push hook's whole check instead of its quick one. */
const FULL = { BATTUTA_CHECK_FULL: '1' };

type Call = { args: string[]; step: string; env: Record<string, string | null> };

async function setup() {
  const { dir, cleanup } = await tempDir();
  const root = join(dir, 'repo');
  await mkdir(root, { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  await writeFile(join(root, 'a.ts'), 'export const a = 1;\n');
  await writeFile(join(root, 'package-lock.json'), '{}\n');
  // A first commit of its own: the turn is per repository (its first commit), one per test.
  await writeFile(join(root, 'id.txt'), `${randomUUID()}\n`);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'one');
  const calls = join(dir, 'calls.jsonl');
  const run = (args: string[] = [], extra: NodeJS.ProcessEnv = {}) => {
    const r = spawnSync(process.execPath, [CHECK, ...args], { cwd: root, env: { ...base, npm_execpath: FAKE_NPM, CALLS: calls, ...extra }, encoding: 'utf8' });
    return { status: r.status, out: r.stdout, err: r.stderr };
  };
  const steps = async (): Promise<Call[]> => {
    const text = await readFile(calls, 'utf8').catch(() => '');
    await rm(calls, { force: true });
    return text.split('\n').filter(Boolean).map((l) => JSON.parse(l) as Call);
  };
  const dirs = repoDirs(root, base)!;
  return { dir, root, run, steps, dirs, record: () => readPass(passPath(dirs)), cleanup };
}

/**
 * Stops a run with everything it started, as a stop on this machine does: a signal elsewhere, and on
 * Windows, where there is none, taskkill over the tree (as the product itself stops a run).
 */
const stopTree = (c: ChildProcess): Promise<void> => new Promise((done) => {
  if (process.platform === 'win32' && c.pid) {
    execFile('taskkill', ['/PID', String(c.pid), '/T', '/F'], { windowsHide: true }, () => done());
    return;
  }
  c.once('close', () => done());
  c.kill('SIGTERM');
});

const ALL = ['build:web', 'typecheck', 'test', 'check:secrets', 'check:licenses'];
const QUICK = ['check:secrets', 'check:licenses', 'typecheck'];

test('a whole green run: the web build first, then the four checks; recorded with its totals', async () => {
  const s = await setup();
  try {
    const r = s.run();
    assert.equal(r.status, 0, r.err);
    assert.deepEqual((await s.steps()).map((c) => c.step), ALL);
    assert.match(r.out, /ℹ tests 3/, 'the test output is shown');
    const rec = s.record()!;
    assert.ok(rec, 'recorded');
    assert.deepEqual({ tests: rec.tests, pass: rec.pass, skipped: rec.skipped, todo: rec.todo, node: rec.node }, { tests: 3, pass: 2, skipped: 1, todo: 0, node: process.version });
    assert.match(r.err, /green \(2 of 3 tests passed, 1 skipped\); recorded/);
    assert.ok(Date.now() - rec.finishedAt < 60_000);
  } finally { await s.cleanup(); }
});

test('a merge, rebase or cherry-pick half done, or conflict markers left: refused in one line, before taking a place in the queue', async () => {
  const s = await setup();
  try {
    const queue = queueDir(turnPath(s.dirs));
    const refused = (what: RegExp) => {
      const r = s.run();
      assert.notEqual(r.status, 0, 'refused');
      assert.match(r.err, what);
      assert.match(r.err, /the checks did not run, and no place was taken in the queue/);
      return r;
    };
    const queued = async () => (await readdir(queue).catch(() => [] as string[])).filter((f) => f.endsWith('.json'));
    // A real merge with a conflict, left half done.
    git(s.root, 'checkout', '-q', '-b', 'other');
    await writeFile(join(s.root, 'a.ts'), 'export const a = 2;\n');
    git(s.root, 'commit', '-q', '-am', 'two');
    git(s.root, 'checkout', '-q', 'main');
    await writeFile(join(s.root, 'a.ts'), 'export const a = 3;\n');
    git(s.root, 'commit', '-q', '-am', 'three');
    try { git(s.root, 'merge', 'other'); } catch { /* the conflict */ }
    refused(/a merge is half done in this worktree \(MERGE_HEAD\): finish it \(git commit\) or stop it \(git merge --abort\)/);
    assert.deepEqual(await s.steps(), [], 'no step run');
    assert.deepEqual(await queued(), [], 'no ticket');
    git(s.root, 'merge', '--abort');
    // Rebase and cherry-pick, by what they leave in the worktree's git folder.
    for (const [mark, name, how] of [['rebase-merge', 'a rebase', 'git rebase --continue'], ['rebase-apply', 'a rebase', 'git rebase --continue'], ['CHERRY_PICK_HEAD', 'a cherry-pick', 'git cherry-pick --continue'], ['REVERT_HEAD', 'a revert', 'git revert --continue']] as const) {
      const at = join(s.dirs.gitDir, mark);
      if (mark.startsWith('rebase')) await mkdir(at); else await writeFile(at, 'deadbeef\n');
      refused(new RegExp(`${name} is half done in this worktree \\(${mark}\\): finish it \\(${how.replace(/[()]/g, '\\$&')}\\)`));
      await rm(at, { recursive: true, force: true });
    }
    // `git am` leaves rebase-apply too: said as such.
    await mkdir(join(s.dirs.gitDir, 'rebase-apply'));
    await writeFile(join(s.dirs.gitDir, 'rebase-apply', 'applying'), '');
    refused(/a git am is half done in this worktree \(rebase-apply\): finish it \(git am --continue\)/);
    await rm(join(s.dirs.gitDir, 'rebase-apply'), { recursive: true, force: true });
    // A Markdown title underlined with seven «=» is no conflict.
    await writeFile(join(s.root, 'README.md'), 'Battuta\n=======\n');
    git(s.root, 'add', 'README.md');
    assert.equal(s.run().status, 0, 'a title is not a conflict');
    await s.steps();
    // Conflict markers resolved by hand only in part, and added: still refused, naming the file.
    await writeFile(join(s.root, 'a.ts'), 'export const a = 1;\n<<<<<<< HEAD\nexport const b = 1;\n=======\nexport const b = 2;\n>>>>>>> other\n');
    git(s.root, 'add', 'a.ts');
    refused(/conflict markers left in a\.ts: resolve them first/);
    assert.deepEqual(await s.steps(), []);
    // Resolved: it runs.
    await writeFile(join(s.root, 'a.ts'), 'export const a = 1;\n');
    git(s.root, 'add', 'a.ts');
    assert.equal(s.run().status, 0);
  } finally { await s.cleanup(); }
});

test('the pre-push hook leaves out a run that passed on this very clean tree, and says what passed', async () => {
  const s = await setup();
  try {
    assert.equal(s.run().status, 0);
    await s.steps();
    const skip = s.run(['--pre-push']);
    assert.equal(skip.status, 0, skip.err);
    assert.deepEqual(await s.steps(), [], 'nothing runs');
    assert.match(skip.err, /already passed on this very tree at \d\d.\d\d.*, 0 min ago \(2 of 3 tests passed, 1 skipped, 0 todo; Node v\d+/);
    assert.match(skip.err, /To run it anyway: BATTUTA_CHECK_FORCE=1 git push/);

    // Committing what was tested changes nothing.
    await writeFile(join(s.root, 'b.ts'), 'x\n');
    assert.equal(s.run().status, 0);
    git(s.root, 'add', '-A');
    git(s.root, 'commit', '-q', '-m', 'two');
    await s.steps();
    assert.equal(s.run(['--pre-push']).status, 0);
    assert.deepEqual(await s.steps(), [], 'the same content, committed: still left out');

    const forced = s.run(['--pre-push'], { BATTUTA_CHECK_FORCE: '1', ...FULL });
    assert.equal(forced.status, 0);
    assert.match(forced.err, /running npm run check \(BATTUTA_CHECK_FORCE=1; BATTUTA_CHECK_FULL=1\)/);
    assert.deepEqual((await s.steps()).map((c) => c.step), ALL, 'forced: the whole run');
    const quick = s.run(['--pre-push'], { BATTUTA_CHECK_FORCE: '1' });
    assert.equal(quick.status, 0, quick.err);
    assert.deepEqual((await s.steps()).map((c) => c.step), [...QUICK, 'test'], 'forced without BATTUTA_CHECK_FULL: the quick check, with the tests that always run and no page build');
  } finally { await s.cleanup(); }
});

test('the pre-push hook with BATTUTA_CHECK_FULL=1 runs the whole check with uncommitted changes, on another tree, or past 24 h', async () => {
  const s = await setup();
  try {
    assert.equal(s.run().status, 0);
    await writeFile(join(s.root, 'a.ts'), 'export const a = 2;\n');
    await s.steps();
    const dirty = s.run(['--pre-push'], FULL);
    assert.match(dirty.err, /there are uncommitted changes/);
    assert.deepEqual((await s.steps()).map((c) => c.step), ALL);
    // That run was green on the dirty tree: still never left out while it is dirty.
    assert.ok(s.record());
    s.run(['--pre-push'], FULL);
    assert.deepEqual((await s.steps()).map((c) => c.step), ALL, 'dirty: never left out');

    git(s.root, 'commit', '-q', '-am', 'two');
    await writeFile(join(s.root, 'a.ts'), 'export const a = 3;\n');
    git(s.root, 'commit', '-q', '-am', 'three');
    const other = s.run(['--pre-push'], FULL);
    assert.match(other.err, /the last green run was on another tree/);
    await s.steps();

    const rec = s.record()!;
    writePass(passPath(s.dirs), { ...rec, finishedAt: Date.now() - 25 * 3_600_000 });
    const old = s.run(['--pre-push'], FULL);
    assert.match(old.err, /older than 24 h/);
    assert.deepEqual((await s.steps()).map((c) => c.step), ALL);
  } finally { await s.cleanup(); }
});

test('only a whole run is recorded: arguments, a red step, missing totals or an edit meanwhile leave nothing', async () => {
  const s = await setup();
  try {
    // With arguments the tests get them, and nothing is recorded, green or not.
    const filtered = s.run(['--test-name-pattern=one']);
    assert.equal(filtered.status, 0);
    assert.match(filtered.err, /arguments for the tests \(--test-name-pattern=one\): this run is not recorded/);
    const calls = await s.steps();
    assert.deepEqual(calls.find((c) => c.step === 'test')!.args.slice(-2), ['--', '--test-name-pattern=one']);
    assert.equal(s.record(), null);

    // A green filtered run leaves a whole run's record as it was.
    assert.equal(s.run().status, 0);
    const whole = s.record();
    assert.ok(whole);
    assert.equal(s.run(['--test-name-pattern=one']).status, 0);
    assert.deepEqual(s.record(), whole, 'kept');
    await s.steps();

    // A red step stops the run, and an earlier green record goes, with arguments or not.
    assert.equal(s.run(['--test-name-pattern=one'], { FAKE_FAIL: 'test' }).status, 1);
    assert.equal(s.record(), null, 'a red filtered run removes it');
    assert.equal(s.run().status, 0);
    assert.ok(s.record());
    await s.steps();
    const red = s.run([], { FAKE_FAIL: 'typecheck' });
    assert.notEqual(red.status, 0);
    assert.match(red.err, /typecheck failed/);
    assert.deepEqual((await s.steps()).map((c) => c.step), ['build:web', 'typecheck']);
    assert.equal(s.record(), null, 'a red run leaves no green record');

    // Exit 0 without the runner's totals, or with a failure in them: not green.
    for (const totals of ['nothing\n', 'ℹ tests 2\nℹ pass 1\nℹ fail 1\n', 'ℹ tests 2\nℹ pass 1\nℹ fail 0\nℹ cancelled 1\n', 'ℹ tests 0\nℹ pass 0\nℹ fail 0\n']) {
      const odd = s.run([], { FAKE_TOTALS: totals });
      assert.equal(odd.status, 1, totals);
      assert.match(odd.err, /test totals are missing or not all green/);
      assert.equal(s.record(), null);
    }
    await s.steps();

    // A file edited while the checks run: what passed is not what is there.
    const edited = s.run([], { FAKE_TOUCH: join(s.root, 'a.ts') });
    assert.equal(edited.status, 0);
    assert.match(edited.err, /the tree changed while the checks ran; this green run is not recorded/);
    assert.equal(s.record(), null);
  } finally { await s.cleanup(); }
});

test('a test step that writes the real repository fails the check, with what changed', async () => {
  const s = await setup();
  try {
    const r = s.run([], { FAKE_GIT_CONFIG: '1' });
    assert.equal(r.status, 1);
    assert.match(r.err, /the test suite changed the checkout it runs in: checkout config changed: filter\.guard\.clean/);
    assert.equal(s.record(), null, 'nothing green is recorded');
  } finally { await s.cleanup(); }
});

test('git variables from a hook and Node options do not reach the steps, and nothing goes into another repository', async () => {
  const s = await setup();
  try {
    const decoy = join(s.dir, 'decoy');
    await mkdir(decoy);
    git(decoy, 'init', '-q');
    const decoyGit = join(decoy, '.git');
    const before = (await readFile(join(decoyGit, 'config'), 'utf8')) + git(decoy, 'status', '--porcelain=v2', '--branch');
    const r = s.run([], {
      GIT_DIR: decoyGit, GIT_WORK_TREE: decoy, GIT_INDEX_FILE: join(decoyGit, 'index'), GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: 'x',
      NODE_OPTIONS: '--test-only', NODE_TEST_CONTEXT: 'child-v8',
    });
    assert.equal(r.status, 0, r.err);
    for (const c of await s.steps()) {
      assert.deepEqual(c.env, { GIT_DIR: null, GIT_WORK_TREE: null, GIT_INDEX_FILE: null, GIT_CONFIG_COUNT: null, NODE_OPTIONS: null, NODE_TEST_CONTEXT: null, BATTUTA_TEST_FILE_MAX_MS: '600000' }, c.step);
    }
    assert.ok(s.record(), 'recorded in this repository');
    await assert.rejects(stat(join(decoyGit, 'battuta')), 'nothing in the other one');
    assert.equal((await readFile(join(decoyGit, 'config'), 'utf8')) + git(decoy, 'status', '--porcelain=v2', '--branch'), before);
    // The package's test step (scripts/test.ts) still loads test/clean-git-env.ts before every
    // test file and runs the whole suite: a green run kept here is the whole suite's.
    const pkg = JSON.parse(await readFile(resolve(import.meta.dirname, '..', 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    assert.equal(pkg.scripts.test, 'node scripts/test.ts');
    const runner = testArgs([], concurrency(process.env));
    assert.match(runner.join(' '), /--import \.\/test\/clean-git-env\.ts .*--test-timeout=120000 .*test\/\*\*\/\*\.test\.ts$/);
    assert.equal(pkg.scripts.check, 'node scripts/check.ts');
  } finally { await s.cleanup(); }
});

test('outside a git checkout: the checks run, with no turn and no record, and the tests that always run', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const calls = join(dir, 'calls.jsonl');
    const r = spawnSync(process.execPath, [CHECK, '--pre-push'], { cwd: dir, env: { ...base, npm_execpath: FAKE_NPM, CALLS: calls }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /not a git checkout; running the quick checks/);
    assert.match(r.stderr, /the tests of what changed are left out \(there is no origin\/main/);
    assert.match(r.stderr, /the tests to run: test\/architecture\.test\.ts, test\/boundaries\.test\.ts, test\/check-design\.test\.ts, test\/doc-references\.test\.ts\./);
    assert.deepEqual((await readFile(calls, 'utf8')).trim().split('\n').map((l) => (JSON.parse(l) as Call).step), [...QUICK, 'test'], 'only those two: no page build');
  } finally { await cleanup(); }
});

test('the turn: a run waits for another one going, says where it is and who runs, and goes once it ends', async () => {
  const s = await setup();
  try {
    // Another run, in another worktree: a live process holds the turn until this one says it waits.
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    const lock = turnPath(s.dirs);
    await mkdir(join(lock, '..'), { recursive: true });
    await writeFile(lock, JSON.stringify({ token: 'other', pid: other.pid, host: hostname(), worktree: '/w/other', branch: 'feat/other', startedAt: Date.now() }));
    // Waited for without blocking this process: the other one, its child, must be reaped when it
    // ends, or it would stay a zombie that still answers as alive.
    const waiting = spawn(process.execPath, [CHECK], { cwd: s.root, env: { ...base, npm_execpath: FAKE_NPM, CALLS: join(s.dir, 'calls.jsonl') }, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    waiting.stderr.on('data', (b: Buffer) => { stderr += b.toString('utf8'); if (stderr.includes('waiting for the turn')) other.kill(); });
    const status = await new Promise<number | null>((done) => waiting.on('close', (code) => done(code)));
    const r = { status, stderr };
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, new RegExp(`waiting for the turn \\(next in the queue, less than a minute so far\\); running now: in /w/other \\(branch feat/other, pid ${other.pid}, started less than a minute ago\\)`));
    assert.match(r.stderr, new RegExp(`the turn of the run in /w/other .*pid ${other.pid}.* is freed: its process no longer runs`), 'freed once it ended, and said');
    assert.doesNotMatch(r.stderr, /running anyway/);
    assert.deepEqual((await s.steps()).map((c) => c.step), ALL, 'then the whole run');
    await assert.rejects(stat(lock), 'and the turn is given back');
    assert.deepEqual(await readdir(queueDir(lock)).catch(() => []), [], 'and its place in the queue');
  } finally { await s.cleanup(); }
});

test('a run stopped while it waits keeps its place: the next run from the same worktree takes it back and goes on', { skip: process.platform === 'win32' && 'POSIX signals' }, async () => {
  const s = await setup();
  try {
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    const lock = turnPath(s.dirs);
    await mkdir(join(lock, '..'), { recursive: true });
    await writeFile(lock, JSON.stringify({ token: 'other', pid: other.pid, host: hostname(), worktree: '/w/other', branch: 'feat/other', startedAt: Date.now() }));
    const run = () => {
      const c = spawn(process.execPath, [CHECK], { cwd: s.root, env: { ...base, npm_execpath: FAKE_NPM, CALLS: join(s.dir, 'calls.jsonl') }, stdio: ['ignore', 'ignore', 'pipe'] });
      const said = { text: '' };
      c.stderr.on('data', (b: Buffer) => { said.text += b.toString('utf8'); });
      return { c, said, closed: new Promise<number | null>((done) => c.on('close', (code) => done(code))) };
    };
    // Cut while it waits (a time limit stops it): its ticket stays.
    const first = run();
    await until(() => first.said.text.includes('waiting for the turn'), 'the first one waiting');
    first.c.kill('SIGTERM');
    await first.closed;
    const left = (await readdir(queueDir(lock))).filter((f) => f.endsWith('.json'));
    assert.equal(left.length, 1, 'its place kept');
    // Run again from the same worktree: the same place, and it goes on once the other run ends.
    const second = run();
    await until(() => second.said.text.includes('waiting for the turn'), 'the second one waiting');
    assert.match(second.said.text, /takes back the place in the queue that a run from this worktree left/);
    assert.deepEqual((await readdir(queueDir(lock))).filter((f) => f.endsWith('.json')), left, 'the same ticket');
    other.kill();
    assert.equal(await second.closed, 0, second.said.text);
    assert.deepEqual((await readdir(queueDir(lock))).filter((f) => f.endsWith('.json')), [], 'nothing left in the queue');
  } finally { await s.cleanup(); }
});

test('a run that holds the turn too long stops its own step, fails and gives the turn back', { skip: process.platform === 'win32' && 'POSIX signals' }, async () => {
  const s = await setup();
  try {
    const pids = join(s.dir, 'pids.json');
    // The first step hangs: the limit always finds a step going, however slow the computer is.
    const r = s.run([], { FAKE_HANG: '1', FAKE_HANG_STEP: 'build:web', FAKE_PIDS: pids, BATTUTA_CHECK_TURN_MAX_MIN: '0.02', BATTUTA_CHECK_SILENT_MIN: '30' });
    assert.notEqual(r.status, 0, 'red');
    assert.match(r.err, /this run has held the turn for 0\.02 min \(BATTUTA_CHECK_TURN_MAX_MIN\); stopping it so the queue goes on/);
    // On a slow computer the limit may stop the step before it noted its pids: then nothing of it is left to stop.
    const noted = await readFile(pids, 'utf8').catch(() => null);
    if (noted) {
      const [step, grandchild] = JSON.parse(noted) as [number, number];
      await until(() => !processAlive(step) && !processAlive(grandchild), 'the step and its child to stop');
    }
    assert.deepEqual((await s.steps()).map((c) => c.step).filter((x) => x !== 'build:web'), [], 'no step after the one stopped');
    await assert.rejects(stat(turnPath(s.dirs)), 'the turn is free');
    assert.equal(s.record(), null, 'nothing recorded');
  } finally { await s.cleanup(); }
});

test('`npm run check:queue` shows who runs and who waits, and takes nothing', async () => {
  const s = await setup();
  try {
    const empty = spawnSync(process.execPath, [CHECK, '--queue'], { cwd: s.root, env: { ...base, npm_execpath: FAKE_NPM, CALLS: join(s.dir, 'calls.jsonl') }, encoding: 'utf8' });
    assert.equal(empty.status, 0, empty.stderr);
    assert.equal(empty.stdout, 'Running: none\nWaiting: none\n');
    const lock = turnPath(s.dirs);
    await mkdir(queueDir(lock), { recursive: true });
    await writeFile(lock, JSON.stringify({ token: 'a', pid: process.pid, host: hostname(), worktree: '/w/a', branch: 'feat/a', startedAt: Date.now() }));
    await writeFile(join(queueDir(lock), '0000000001.json'), JSON.stringify({ token: 'b', pid: process.pid, host: hostname(), worktree: '/w/b', branch: 'feat/b', startedAt: Date.now() }));
    const r = spawnSync(process.execPath, [CHECK, '--queue'], { cwd: s.root, env: { ...base, npm_execpath: FAKE_NPM, CALLS: join(s.dir, 'calls.jsonl') }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^Running: in \/w\/a \(branch feat\/a/);
    assert.match(r.stdout, /Waiting, in order:\n {2}1\. in \/w\/b \(branch feat\/b/);
    assert.deepEqual(await s.steps(), [], 'no step run');
    assert.equal(JSON.parse(await readFile(lock, 'utf8')).token, 'a', 'nothing taken');
  } finally { await s.cleanup(); }
});

test('stopped (SIGTERM): the step and what it started stop too, and the turn is given back', { skip: process.platform === 'win32' && 'POSIX signals' }, async () => {
  const s = await setup();
  try {
    const pids = join(s.dir, 'pids.json');
    const c = spawn(process.execPath, [CHECK], { cwd: s.root, env: { ...base, npm_execpath: FAKE_NPM, CALLS: join(s.dir, 'calls.jsonl'), FAKE_HANG: '1', FAKE_PIDS: pids }, stdio: 'ignore' });
    const exited = new Promise<number | null>((r) => c.on('exit', (code) => r(code)));
    await until(async () => !!(await readFile(pids, 'utf8').catch(() => '')), 'the test step to start');
    const [step, grandchild] = JSON.parse(await readFile(pids, 'utf8')) as [number, number];
    assert.ok((await stat(turnPath(s.dirs))).isFile(), 'the turn is held');
    c.kill('SIGTERM');
    assert.equal(await exited, 143);
    await until(() => !processAlive(step) && !processAlive(grandchild), 'the step and its child to stop');
    await assert.rejects(stat(turnPath(s.dirs)), 'the turn is free');
    assert.equal(s.record(), null);
  } finally { await s.cleanup(); }
});

test('nothing about the turn or the record can fail the checks: without them, the run is the same', async () => {
  const s = await setup();
  try {
    // Where the turn and the record go is a file, not a folder.
    await writeFile(join(s.dirs.commonDir, 'battuta'), 'not a folder');
    const notFolder = join(s.dir, 'turns-file');
    await writeFile(notFolder, 'not a folder');
    const r = s.run([], { BATTUTA_CHECK_TURN_DIR: notFolder });
    assert.equal(r.status, 0, r.err);
    assert.match(r.err, /cannot take the turn \(E[A-Z]+\); running without it/);
    assert.match(r.err, /green, but not recorded .*: the pre-push hook will run it again/);
    assert.deepEqual((await s.steps()).map((c) => c.step), ALL);
    // A run that cannot start a step says so and fails.
    const missing = spawnSync(process.execPath, [CHECK], { cwd: s.root, env: { ...base, npm_execpath: join(s.dir, 'missing.js'), CALLS: join(s.dir, 'calls.jsonl') }, encoding: 'utf8' });
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /build:web failed/);
  } finally { await s.cleanup(); }
});

test('a step that will not stop is killed a few seconds after the stop, with what it started', { skip: process.platform === 'win32' && 'POSIX signals' }, async () => {
  const s = await setup();
  try {
    const pids = join(s.dir, 'pids.json');
    const c = spawn(process.execPath, [CHECK], { cwd: s.root, env: { ...base, npm_execpath: FAKE_NPM, CALLS: join(s.dir, 'calls.jsonl'), FAKE_HANG: '1', FAKE_STUBBORN: '1', FAKE_PIDS: pids, BATTUTA_CHECK_STOP_GRACE_MS: '500' }, stdio: 'ignore' });
    const exited = new Promise<number | null>((r) => c.on('exit', (code) => r(code)));
    await until(async () => !!(await readFile(pids, 'utf8').catch(() => '')), 'the test step to start');
    const [step, grandchild] = JSON.parse(await readFile(pids, 'utf8')) as [number, number];
    c.kill('SIGINT');
    assert.equal(await exited, 130);
    await until(() => !processAlive(step) && !processAlive(grandchild), 'the step and its child to be killed');
    await assert.rejects(stat(turnPath(s.dirs)), 'the turn is free');
  } finally { await s.cleanup(); }
});

test('a test step that writes nothing past BATTUTA_CHECK_SILENT_MIN is stopped: the run fails, nothing is recorded, the push stops, the turn is free', { skip: process.platform === 'win32' && 'POSIX signals' }, async () => {
  const s = await setup();
  try {
    const pids = join(s.dir, 'pids.json');
    const silent = { FAKE_HANG: '1', FAKE_PIDS: pids, BATTUTA_CHECK_SILENT_MIN: '0.02', BATTUTA_TEST_FILE_MAX_MS: '500' };
    for (const args of [[], ['--pre-push']]) {
      // A green run first, so «nothing recorded» means the stop took it away.
      assert.equal(s.run().status, 0);
      assert.ok(s.record());
      const r = s.run(args, { ...silent, ...FULL, BATTUTA_CHECK_FORCE: '1' });
      assert.equal(r.status, 124, r.err);
      assert.match(r.err, /check: the tests wrote nothing for 0\.02 min \(BATTUTA_CHECK_SILENT_MIN\); stopping them\./);
      assert.match(r.err, /check: test failed\./);
      assert.equal(s.record(), null, 'no green kept');
      await assert.rejects(stat(turnPath(s.dirs)), 'the turn is free');
      const [step, grandchild] = JSON.parse(await readFile(pids, 'utf8')) as [number, number];
      await until(() => !processAlive(step) && !processAlive(grandchild), 'the step and its child to be stopped');
      assert.deepEqual((await s.steps()).map((c) => c.step), [...ALL, 'build:web', 'typecheck', 'test'], 'nothing after the tests');
    }
  } finally { await s.cleanup(); }
});

test('a silent test step whose pipe is still held after the stop: the run ends red anyway, without waiting for it', { skip: process.platform === 'win32' && 'POSIX signals' }, async () => {
  const s = await setup();
  const pids = join(s.dir, 'pids.json');
  try {
    const started = Date.now();
    const r = s.run([], { FAKE_HANG: '1', FAKE_ESCAPE: '1', FAKE_PIDS: pids, BATTUTA_CHECK_SILENT_MIN: '0.02', BATTUTA_TEST_FILE_MAX_MS: '500' });
    assert.equal(r.status, 124, r.err);
    assert.ok(Date.now() - started < 30_000, 'it did not wait for the pipe');
    assert.equal(s.record(), null);
    await assert.rejects(stat(turnPath(s.dirs)), 'the turn is free');
  } finally {
    // The grandchild left the step's group on purpose: it is this test's to end.
    const [, grandchild] = JSON.parse(await readFile(pids, 'utf8').catch(() => '[0,0]')) as [number, number];
    if (grandchild && processAlive(grandchild)) process.kill(grandchild, 'SIGKILL');
    await s.cleanup();
  }
});

test('a file limit set at or past the silence one is refused with a warning: both defaults are used', async () => {
  const s = await setup();
  try {
    const r = s.run([], { BATTUTA_TEST_FILE_MAX_MS: String(20 * 60_000) });
    assert.equal(r.status, 0, r.err);
    assert.match(r.err, /check: BATTUTA_TEST_FILE_MAX_MS \(1200000 ms\) must stay under BATTUTA_CHECK_SILENT_MIN \(15 min\); using 600000 ms and 15 min\./);
    assert.equal((await s.steps()).find((c) => c.step === 'test')!.env.BATTUTA_TEST_FILE_MAX_MS, '600000');
  } finally { await s.cleanup(); }
});

test('the pre-push hook\'s quick check: secrets, licenses and types, then the tests that always run and those of what changed since origin/main; no turn, no record', async () => {
  const s = await setup();
  try {
    // Without origin/main what changed cannot be told: the tests that always run go anyway.
    const none = s.run(['--pre-push']);
    assert.equal(none.status, 0, none.err);
    assert.match(none.err, /the quick check before a push .*the whole one runs daily on main, and in the CI when it runs\. Here: BATTUTA_CHECK_FULL=1 git push/);
    assert.match(none.err, /the tests of what changed are left out \(there is no origin\/main/);
    assert.match(none.err, /the tests to run: test\/architecture\.test\.ts, test\/boundaries\.test\.ts, test\/check-design\.test\.ts, test\/doc-references\.test\.ts\./);
    const firstSteps = await s.steps();
    assert.deepEqual(firstSteps.map((c) => c.step), [...QUICK, 'test'], 'the tests that always run need no page build');
    assert.deepEqual(firstSteps.at(-1)!.args.slice(-5), ['--only', 'test/architecture.test.ts', 'test/boundaries.test.ts', 'test/check-design.test.ts', 'test/doc-references.test.ts']);
    assert.equal(s.record(), null, 'a quick check is not recorded');
    // A branch that changed a.ts, which one test imports, and added a file no test imports.
    git(s.root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    await mkdir(join(s.root, 'test'));
    await writeFile(join(s.root, 'test', 'a.test.ts'), "import { a } from '../a.ts';\n");
    await writeFile(join(s.root, 'test', 'other.test.ts'), "import { test } from 'node:test';\n");
    git(s.root, 'add', '-A');
    git(s.root, 'commit', '-q', '-m', 'tests');
    git(s.root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    git(s.root, 'checkout', '-q', '-b', 'feature');
    await writeFile(join(s.root, 'a.ts'), 'export const a = 2;\n');
    git(s.root, 'commit', '-q', '-am', 'a changes');
    await mkdir(join(s.root, 'src'));
    await writeFile(join(s.root, 'src', 'lonely.ts'), 'export const l = 1;\n');
    const r = s.run(['--pre-push']);
    assert.equal(r.status, 0, r.err);
    const steps = await s.steps();
    assert.deepEqual(steps.map((c) => c.step), [...QUICK, 'build:web', 'test']);
    assert.deepEqual(steps.at(-1)!.args.slice(-6), ['--only', 'test/a.test.ts', 'test/architecture.test.ts', 'test/boundaries.test.ts', 'test/check-design.test.ts', 'test/doc-references.test.ts'], 'the test that imports what changed, and the ones that always run');
    assert.match(r.err, /the tests to run: test\/a\.test\.ts, test\/architecture\.test\.ts, test\/boundaries\.test\.ts, test\/check-design\.test\.ts, test\/doc-references\.test\.ts\./);
    assert.match(r.err, /no test imports src\/lonely\.ts itself; the whole check covers it/);
    assert.match(r.err, /quick check green/);
    await assert.rejects(stat(turnPath(s.dirs)), 'no turn taken');
    // A red step stops the push.
    const red = s.run(['--pre-push'], { FAKE_FAIL: 'typecheck' });
    assert.notEqual(red.status, 0);
    assert.match(red.err, /check: typecheck failed\./);
    assert.deepEqual((await s.steps()).map((c) => c.step), ['check:secrets', 'check:licenses', 'typecheck']);
  } finally { await s.cleanup(); }
});

test('the quick check refuses a commit message that breaks the public-writing rules, before any step', async () => {
  const s = await setup();
  try {
    git(s.root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    await writeFile(join(s.root, 'a.ts'), 'export const a = 2;\n');
    git(s.root, 'commit', '-q', '-am', 'Fix the path in /Users/someone/project');
    const r = s.run(['--pre-push']);
    assert.notEqual(r.status, 0);
    assert.match(r.err, /a commit message breaks the public-writing rules .*path of a person.s machine: «\/Users\/someone»/);
    assert.deepEqual(await s.steps(), [], 'no step run');
  } finally { await s.cleanup(); }
});

test('two runs from two clones of one repository wait for each other: the turn is not the clone\'s', async () => {
  const s = await setup();
  // Every process the test starts is gone before its folder is removed: on Windows one still running
  // holds its folder (EBUSY), and that error would hide the test's own.
  const started: number[] = [];
  try {
    const clone = join(s.dir, 'clone');
    git(s.dir, 'clone', '-q', s.root, clone);
    const pids = join(s.dir, 'pids.json');
    // The first one holds the turn: its test step hangs until it is stopped.
    const first = spawn(process.execPath, [CHECK], { cwd: s.root, env: { ...base, npm_execpath: FAKE_NPM, CALLS: join(s.dir, 'calls.jsonl'), FAKE_HANG: '1', FAKE_PIDS: pids }, stdio: 'ignore' });
    started.push(first.pid!);
    const firstDone = new Promise<number | null>((r) => first.on('close', (code) => r(code)));
    await until(async () => !!(await readFile(pids, 'utf8').catch(() => '')), 'the first run to reach its tests');
    const [step, grandchild] = JSON.parse(await readFile(pids, 'utf8')) as [number, number];
    started.push(step, grandchild);
    const second = spawn(process.execPath, [CHECK], { cwd: clone, env: { ...base, npm_execpath: FAKE_NPM, CALLS: join(s.dir, 'calls2.jsonl') }, stdio: ['ignore', 'ignore', 'pipe'] });
    started.push(second.pid!);
    let said = '';
    second.stderr.on('data', (b: Buffer) => { said += b.toString('utf8'); });
    const secondDone = new Promise<number | null>((r) => second.on('close', (code) => r(code)));
    await until(() => said.includes('waiting for the turn'), 'the second run to wait');
    // The folder as the system spells it: `\` on Windows.
    assert.match(said, /running now: in \S*[\\/]repo \(branch main/, 'it names the other clone, not this one');
    assert.equal(await readFile(join(s.dir, 'calls2.jsonl'), 'utf8').catch(() => ''), '', 'nothing of it ran yet');
    await stopTree(first);
    await firstDone;
    await until(() => !processAlive(step) && !processAlive(grandchild), 'the first run\'s step and its child to stop');
    assert.equal(await secondDone, 0, said);
  } finally {
    for (const pid of started) if (processAlive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
    await until(() => started.every((pid) => !processAlive(pid)), 'the processes the test started to be gone');
    await s.cleanup();
  }
});
