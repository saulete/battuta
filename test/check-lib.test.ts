import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, cp, mkdir, readFile, readdir, rm, stat, symlink, unlink, utimes, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  PASS_MAX_AGE_MS, POLL_MS, STALE_ALIVE_MS, STALE_MS, abandonWait, checkEnv, cleanTree, clearPass, decideSkip, fingerprint,
  PARK_MS, estimateWaitMs, freeIfSame, parkWait, passPath, processStart, queueDir, readDurations, recordDuration, typicalMs, queueText, queueView, readPass, repoDirs, takeTurn, testCounts, turnPath, writePass, ownTurnBase, turnBase, type Holder, type PassRecord, type TurnDeps,
} from '../scripts/check-lib.ts';
import { tempDir } from './helpers.ts';

/**
 * The decisions of `npm run check` (scripts/check.ts): one full run at a time per repository, and
 * the pre-push hook leaving out only a run that already passed on exactly this tree. Real git
 * repositories in a temporary folder; the turn on a clock the test moves.
 */
const env = checkEnv({ ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' });
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

async function repo(dir: string): Promise<string> {
  const root = join(dir, 'repo');
  await mkdir(join(root, 'src'), { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  await writeFile(join(root, '.gitignore'), 'ignored/\nnode_modules/\n');
  await writeFile(join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  await writeFile(join(root, 'package-lock.json'), '{"lockfileVersion":3}\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'one');
  return root;
}

const RT = { node: 'v24.0.0', platform: process.platform, arch: process.arch };

test('the fingerprint: the working tree as it is, committed or not; never what git ignores', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const root = await repo(dir);
    const fp = () => fingerprint(root, env, RT);
    const first = fp();
    assert.ok(first && /^[0-9a-f]{64}$/.test(first));
    assert.equal(fp(), first, 'the same tree, the same fingerprint');

    await writeFile(join(root, 'src', 'a.ts'), 'export const a = 2;\n');
    const edited = fp();
    assert.notEqual(edited, first, 'a change not committed counts');
    git(root, 'commit', '-q', '-am', 'two');
    assert.equal(fp(), edited, 'committing it does not change what was tested');

    await writeFile(join(root, 'src', 'new.ts'), 'x\n');
    const added = fp();
    assert.notEqual(added, edited, 'a new file git does not ignore counts');
    await unlink(join(root, 'src', 'new.ts'));
    assert.equal(fp(), edited);

    await mkdir(join(root, 'ignored'));
    await writeFile(join(root, 'ignored', 'x.txt'), 'x\n');
    assert.equal(fp(), edited, 'an ignored file does not');

    await unlink(join(root, 'src', 'a.ts'));
    assert.notEqual(fp(), edited, 'a deleted file counts');
    git(root, 'checkout', '--', 'src/a.ts');
    assert.equal(fp(), edited);

    await writeFile(join(root, 'package-lock.json'), '{"lockfileVersion":3,"x":1}\n');
    assert.notEqual(fp(), edited, 'package-lock.json counts');
    git(root, 'checkout', '--', 'package-lock.json');

    assert.notEqual(fingerprint(root, env, { ...RT, node: 'v24.1.0' }), edited, 'another Node');
    assert.notEqual(fingerprint(root, env, { ...RT, arch: 'other' }), edited, 'another machine');

    await mkdir(join(root, 'node_modules'));
    await writeFile(join(root, 'node_modules', '.package-lock.json'), '{"a":1}\n');
    const withInstall = fp();
    assert.notEqual(withInstall, edited, 'what is installed counts');
    await writeFile(join(root, 'node_modules', '.package-lock.json'), '{"a":2}\n');
    assert.notEqual(fp(), withInstall, 'another install');
    await rm(join(root, 'node_modules'), { recursive: true });

    if (process.platform !== 'win32') {
      await chmod(join(root, 'src', 'a.ts'), 0o755);
      assert.notEqual(fp(), edited, 'the executable bit counts');
      await chmod(join(root, 'src', 'a.ts'), 0o644);
      await symlink('a.ts', join(root, 'src', 'link.ts'));
      const linked = fp();
      await unlink(join(root, 'src', 'link.ts'));
      await symlink('new.ts', join(root, 'src', 'link.ts'));
      assert.notEqual(fp(), linked, 'where a link points counts');
    }
  } finally { await cleanup(); }
});

test('the fingerprint does not trust what it cannot read, nor a folder that is not a checkout', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    assert.equal(fingerprint(dir, env, RT), null, 'not a checkout');
    assert.equal(repoDirs(dir, env), null);
    const root = await repo(dir);
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      await chmod(join(root, 'src', 'a.ts'), 0o000);
      assert.equal(fingerprint(root, env, RT), null, 'a file it cannot read');
      await chmod(join(root, 'src', 'a.ts'), 0o644);
    }
    assert.ok(fingerprint(root, env, RT));
  } finally { await cleanup(); }
});

test('git variables a hook hands down do not move the fingerprint, the record or the turn to another repository', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const root = await repo(dir);
    const decoy = join(dir, 'decoy');
    await mkdir(decoy);
    git(decoy, 'init', '-q');
    const decoyGit = join(decoy, '.git');
    const before = git(decoy, 'status', '--porcelain=v2', '--branch') + (await readFile(join(decoyGit, 'config'), 'utf8'));
    const leaked = checkEnv({ ...env, GIT_DIR: decoyGit, GIT_WORK_TREE: decoy, GIT_INDEX_FILE: join(decoyGit, 'index'), GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.bare', GIT_CONFIG_VALUE_0: 'true', NODE_OPTIONS: '--test-only', NODE_TEST_CONTEXT: 'child' });
    for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'NODE_OPTIONS', 'NODE_TEST_CONTEXT']) assert.equal(leaked[name], undefined, name);
    const dirs = repoDirs(root, leaked)!;
    // Git answers paths its own way (`C:/…` on Windows): compared as the system resolves both.
    assert.equal(resolve(dirs.gitDir), resolve(await realGit(root)));
    assert.equal(fingerprint(root, leaked, RT), fingerprint(root, env, RT));
    writePass(passPath(dirs), { version: 1, fingerprint: 'x', finishedAt: 1, node: 'v', tests: 1, pass: 1, skipped: 0, todo: 0 });
    assert.ok((await stat(join(dirs.gitDir, 'battuta', 'check-pass.json'))).isFile());
    await assert.rejects(stat(join(decoyGit, 'battuta')), 'nothing written into the other repository');
    assert.equal(git(decoy, 'status', '--porcelain=v2', '--branch') + (await readFile(join(decoyGit, 'config'), 'utf8')), before);
  } finally { await cleanup(); }
});

async function realGit(root: string): Promise<string> {
  return git(root, 'rev-parse', '--path-format=absolute', '--git-dir').trim();
}

test('a clean tree: nothing changed and nothing new; the check does not lock the index', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const root = await repo(dir);
    assert.equal(cleanTree(root, env), true);
    await writeFile(join(root, 'src', 'new.ts'), 'x\n');
    assert.equal(cleanTree(root, env), false, 'a new file');
    await unlink(join(root, 'src', 'new.ts'));
    await writeFile(join(root, 'src', 'a.ts'), 'changed\n');
    assert.equal(cleanTree(root, env), false, 'a change');
    git(root, 'checkout', '--', 'src/a.ts');
    await writeFile(join(root, '.git', 'index.lock'), '');
    assert.equal(cleanTree(root, env), true, 'reads even while another git holds the index');
    await unlink(join(root, '.git', 'index.lock'));
    assert.equal(cleanTree(dir, env), false, 'not a checkout: not clean');
  } finally { await cleanup(); }
});

test('every clone and copy of a repository shares one turn, outside the clones; another repository has its own', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const at = { ...env, BATTUTA_CHECK_TURN_DIR: join(dir, 'turns') };
    const root = await repo(dir);
    const clone = join(dir, 'clone');
    git(dir, 'clone', '-q', root, clone);
    const copy = join(dir, 'copy');
    await cp(root, copy, { recursive: true });
    const a = repoDirs(root, at)!;
    assert.equal(repoDirs(clone, at)!.turn, a.turn, 'a clone');
    assert.equal(repoDirs(copy, at)!.turn, a.turn, 'a copy of the folder');
    assert.ok(a.turn.startsWith(join(dir, 'turns')), 'in the folder of the turns, not in the clone');
    assert.equal(turnPath(a), a.turn);
    // A clone that went on with commits of its own is still the same repository.
    await writeFile(join(clone, 'src', 'b.ts'), 'export const b = 2;\n');
    git(clone, 'add', '-A');
    git(clone, 'commit', '-q', '-m', 'two');
    assert.equal(repoDirs(clone, at)!.turn, a.turn);
    // Another repository, and one with no commit yet: turns of their own.
    const other = join(dir, 'other');
    await mkdir(other);
    git(other, 'init', '-q', '-b', 'main');
    await writeFile(join(other, 'x.ts'), 'export const x = 1;\n');
    git(other, 'add', '-A');
    git(other, 'commit', '-q', '-m', 'another start');
    assert.notEqual(repoDirs(other, at)!.turn, a.turn);
    const empty = join(dir, 'empty');
    await mkdir(empty);
    git(empty, 'init', '-q', '-b', 'main');
    const e = repoDirs(empty, at)!.turn;
    assert.notEqual(e, a.turn);
    assert.equal(repoDirs(empty, at)!.turn, e, 'the same each time');
  } finally { await cleanup(); }
});

test('the folder of the turns: by default one per person, outside any TMPDIR; made private, refused when it is not', { skip: process.platform === 'win32' && 'POSIX owners and modes' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    assert.equal(turnBase({ BATTUTA_CHECK_TURN_DIR: '/x/y' }), '/x/y');
    assert.equal(turnBase({ TMPDIR: '/sandbox/tmp' }), `/tmp/battuta-check-${process.getuid!()}`);
    assert.match(turnBase({}, 'win32'), /battuta-check$/);
    const base = join(dir, 'turns');
    ownTurnBase(base);
    assert.equal((await stat(base)).mode & 0o777, 0o700, 'made for this person only');
    ownTurnBase(base);
    await chmod(base, 0o777);
    assert.throws(() => ownTurnBase(base), /can be written by others/);
    await chmod(base, 0o700);
    const link = join(dir, 'link');
    await symlink(base, link);
    assert.throws(() => ownTurnBase(link), /is not a folder/, 'a link is not trusted');
    const file = join(dir, 'file');
    await writeFile(file, '');
    assert.throws(() => ownTurnBase(file));
  } finally { await cleanup(); }
});

test('each worktree keeps its own result; the turn is the repository\'s', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const root = await repo(dir);
    const other = join(dir, 'other');
    git(root, 'worktree', 'add', '-q', other, '-b', 'other');
    const a = repoDirs(root, env)!;
    const b = repoDirs(other, env)!;
    assert.notEqual(passPath(a), passPath(b));
    assert.equal(turnPath(a), turnPath(b));
  } finally { await cleanup(); }
});

const rec = (over: Partial<PassRecord> = {}): PassRecord => ({ version: 1, fingerprint: 'f', finishedAt: 1_000, node: 'v24', tests: 10, pass: 9, skipped: 1, todo: 0, ...over });

test('the record: written whole, read back, refused when it is not one', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const path = join(dir, 'g', 'battuta', 'check-pass.json');
    assert.equal(readPass(path), null);
    writePass(path, rec());
    assert.deepEqual(readPass(path), rec());
    for (const bad of ['{', '{}', JSON.stringify({ ...rec(), version: 2 }), JSON.stringify({ ...rec(), tests: -1 }), JSON.stringify({ ...rec(), fingerprint: 3 })]) {
      await writeFile(path, bad);
      assert.equal(readPass(path), null, bad);
    }
    clearPass(path);
    clearPass(path);
    assert.equal(readPass(path), null);
  } finally { await cleanup(); }
});

test('the pre-push hook leaves the run out only with a green run of this very tree, clean and recent', () => {
  const now = 1_000 + 60_000;
  const base: { force: boolean; clean: boolean; fingerprint: string | null; record: PassRecord | null; now: number } = { force: false, clean: true, fingerprint: "f", record: rec(), now };
  assert.deepEqual(decideSkip(base), { skip: true, record: rec() });
  const runs = (over: Partial<typeof base>, why: RegExp) => {
    const d = decideSkip({ ...base, ...over });
    assert.equal(d.skip, false);
    assert.match((d as { why: string }).why, why);
  };
  runs({ force: true }, /BATTUTA_CHECK_FORCE/);
  runs({ clean: false }, /uncommitted/);
  runs({ fingerprint: null }, /could not be read/);
  runs({ record: null }, /no green run/);
  runs({ fingerprint: 'g' }, /another tree/);
  runs({ now: 1_000 + PASS_MAX_AGE_MS }, /older than 24 h/);
  runs({ now: 500 }, /older than 24 h/);
  runs({ record: rec({ tests: 0, pass: 0 }) }, /no tests/);
});

test('the test runner\'s totals are read from its output, colours or not, spec or TAP', () => {
  const spec = 'ok\nℹ tests 2503\nℹ suites 0\nℹ pass 2490\nℹ fail 0\nℹ cancelled 0\nℹ skipped 13\nℹ todo 0\nℹ duration_ms 1\n';
  assert.deepEqual(testCounts(spec), { tests: 2503, pass: 2490, fail: 0, cancelled: 0, skipped: 13, todo: 0 });
  assert.deepEqual(testCounts('\x1b[34mℹ tests 3\x1b[39m\n\x1b[34mℹ pass 3\x1b[39m\n\x1b[34mℹ fail 0\x1b[39m\n'), { tests: 3, pass: 3, fail: 0, cancelled: 0, skipped: 0, todo: 0 });
  assert.deepEqual(testCounts('# tests 2\n# pass 1\n# fail 1\n# skipped 0\n'), { tests: 2, pass: 1, fail: 1, cancelled: 0, skipped: 0, todo: 0 });
  assert.equal(testCounts('nothing here'), null);
  assert.equal(testCounts('ℹ tests 3\n'), null, 'without pass and fail it is not a total');
});

/** A turn on a clock the test moves; `alive` says which pids run. */
/** A run's view of the machine: one clock for the wall and the awake time unless told otherwise. */
function turnDeps(o: { host?: string; alive?: (pid: number) => boolean; clock?: { t: number }; startOf?: (pid: number) => string | null } = {}) {
  const c = o.clock ?? { t: Date.now() };
  const said: string[] = [];
  let tokens = 0;
  const deps: TurnDeps = {
    now: () => c.t,
    awake: () => c.t,
    sleep: async (ms) => { c.t += ms; },
    say: (line) => { said.push(line); },
    host: o.host ?? 'here',
    alive: o.alive ?? (() => true),
    ...(o.startOf ? { startOf: o.startOf } : {}),
    newToken: () => `tok${Math.random().toString(36).slice(2)}${++tokens}`,
  };
  return { deps, said, advance: (ms: number) => { c.t += ms; }, now: () => c.t };
}

const me = (pid: number, worktree = '/w/one', branch = 'feat/one') => ({ pid, host: 'here', worktree, branch });
const holderOf = async (path: string) => JSON.parse(await readFile(path, 'utf8')) as Holder;
const queued = async (path: string) => (await readdir(queueDir(path)).catch(() => [] as string[])).filter((n) => n.endsWith('.json'));

test('the turn: one at a time; the next waits, says where it is and who runs, and takes it when it is given back', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const path = join(dir, 'common', 'battuta', 'check.lock');
    const clock = { t: Date.now() };
    const first = await takeTurn(path, me(101), turnDeps({ clock }).deps);
    assert.ok(first);
    assert.equal((await holderOf(path)).pid, 101);
    assert.deepEqual(await queued(path), [], 'its place in the queue is given back once it holds the turn');

    // The second waits: it polls, says where it is at once and every 30 s, never in between.
    const two = turnDeps({ clock });
    let polls = 0;
    two.deps.sleep = async (ms) => {
      assert.equal(ms, POLL_MS);
      polls++;
      two.advance(ms);
      first.beat();
      if (polls === 65) first.release();
    };
    const second = await takeTurn(path, me(202, '/w/two', 'feat/two'), two.deps);
    assert.ok(second, 'taken once given back');
    assert.equal(polls, 65);
    assert.equal(two.said.length, 3, `said at 0, 30 and 60 s: ${two.said.join(' | ')}`);
    assert.match(two.said[0]!, /waiting for the turn \(next in the queue, less than a minute so far\); running now: in \/w\/one \(branch feat\/one, pid 101, started less than a minute ago\)/);
    assert.match(two.said[0]!, /npm run check:queue/);
    assert.equal((await holderOf(path)).pid, 202);
    // Giving back only gives back its own.
    first.release();
    assert.equal((await holderOf(path)).pid, 202, 'the first cannot free the second\'s turn');
    second.release();
    await assert.rejects(stat(path));
  } finally { await cleanup(); }
});

test('in order of arrival: the one that waits longest goes first, whoever looks first; one that comes with the turn free does not jump the queue', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const path = join(dir, 'battuta', 'check.lock');
    const clock = { t: Date.now() };
    const a = await takeTurn(path, me(1, '/w/a'), turnDeps({ clock }).deps);
    assert.ok(a);
    // B arrives, then C; both wait. When A gives the turn back, C happens to look first.
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const b = turnDeps({ clock });
    const c = turnDeps({ clock });
    let bReady = false;
    b.deps.sleep = async () => { bReady = true; await gate; await new Promise((r) => setTimeout(r, 30)); };
    c.deps.sleep = async () => { await new Promise((r) => setTimeout(r, 5)); };
    const bTurn = takeTurn(path, me(2, '/w/b'), b.deps).then((t) => { order.push('b'); return t; });
    while (!bReady) await new Promise((r) => setTimeout(r, 1));
    const cTurn = takeTurn(path, me(3, '/w/c'), c.deps).then((t) => { order.push('c'); return t; });
    await new Promise((r) => setTimeout(r, 20));
    a.release();
    // C looks many times while B sleeps: the turn is free, but B is ahead.
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(order, [], 'C does not take it while B is ahead');
    await assert.rejects(stat(path), 'the turn stays free for B');
    release();
    const bt = await bTurn;
    assert.deepEqual(order, ['b']);
    assert.equal((await holderOf(path)).pid, 2);
    bt!.release();
    const ct = await cTurn;
    assert.deepEqual(order, ['b', 'c']);
    ct!.release();
    assert.deepEqual(await queued(path), [], 'nothing left in the queue');
  } finally { await cleanup(); }
});

test('never two at once while the one that runs is alive and beating: no cap on the wait', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const path = join(dir, 'battuta', 'check.lock');
    const clock = { t: Date.now() };
    const holder = await takeTurn(path, me(1), turnDeps({ clock }).deps);
    assert.ok(holder);
    const w = turnDeps({ clock });
    let waited = 0;
    w.deps.sleep = async (ms) => {
      w.advance(ms);
      waited += ms;
      holder.beat();
      // Forty-five minutes on: the holder still runs, and the wait is stopped from outside.
      if (waited >= 45 * 60_000) throw new Error('still waiting');
    };
    await assert.rejects(takeTurn(path, me(2), w.deps), /still waiting/);
    assert.equal((await holderOf(path)).pid, 1, 'the holder keeps its turn');
    assert.doesNotMatch(w.said.join('\n'), /running anyway/);
    abandonWait();
    holder.release();
  } finally { await cleanup(); }
});

test('the turn of a process that died, or whose pid now belongs to another program, is freed, and it is said', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const path = join(dir, 'battuta', 'check.lock');
    const clock = { t: Date.now() };
    assert.ok(await takeTurn(path, me(111), turnDeps({ clock, startOf: () => 'start-a' }).deps));
    // Its pid no longer runs: taken at once, with the reason.
    const next = turnDeps({ clock, alive: (pid) => pid !== 111 });
    next.deps.sleep = async () => { throw new Error('should not wait'); };
    const t2 = await takeTurn(path, me(222), next.deps);
    assert.ok(t2);
    assert.match(next.said.join('\n'), /the turn of the run in \/w\/one \(branch feat\/one, pid 111.*\) is freed: its process no longer runs/);
    t2.release();

    // Its pid runs, but started at another time: another program got it.
    assert.ok(await takeTurn(path, me(333), turnDeps({ clock, startOf: () => 'start-b' }).deps));
    const reuse = turnDeps({ clock, startOf: (pid) => (pid === 333 ? 'start-c' : 'start-me') });
    reuse.deps.sleep = async () => { throw new Error('should not wait'); };
    const t3 = await takeTurn(path, me(444), reuse.deps);
    assert.ok(t3, 'freed');
    assert.match(reuse.said.join('\n'), /pid 333.*is freed: its process no longer runs/);
    t3.release();

    // A start time that cannot be read decides nothing: the holder alive keeps it.
    const kept = await takeTurn(path, me(555), turnDeps({ clock, startOf: () => 'start-d' }).deps);
    assert.ok(kept);
    const unknown = turnDeps({ clock, startOf: () => null });
    let polls = 0;
    unknown.deps.sleep = async (ms) => { unknown.advance(ms); kept.beat(); if (++polls === 20) throw new Error('kept'); };
    await assert.rejects(takeTurn(path, me(666), unknown.deps), /kept/);
    assert.equal((await holderOf(path)).pid, 555);
    abandonWait();
    kept.release();
  } finally { await cleanup(); }
});

test('silence counts in awake time: after the computer slept nobody is taken for dead; a run silent while awake is', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const path = join(dir, 'battuta', 'check.lock');
    const wall = { t: Date.now() };
    const holder = await takeTurn(path, me(1), turnDeps({ clock: wall }).deps);
    assert.ok(holder);
    // On another machine (a shared folder): only its beat counts. The computer slept an hour:
    // the wall clock jumped, the awake time did not.
    wall.t += 60 * 60_000;
    let awake = 0;
    const far = turnDeps({ clock: wall, host: 'elsewhere', alive: () => false });
    far.deps.awake = () => awake;
    let slept = 0;
    far.deps.sleep = async (ms) => { slept += ms; awake += ms; wall.t += ms; };
    const t = await takeTurn(path, me(2), far.deps);
    assert.ok(t, 'taken once silent while awake');
    assert.ok(slept > STALE_MS - 5_000 && slept <= STALE_MS + 3 * POLL_MS, `not at once after the sleep, but after ${STALE_MS} ms awake (waited ${slept})`);
    assert.match(far.said.join('\n'), /is freed: it gave no sign for 2 min/);
    t.release();

    // A holder alive on this machine that went quiet keeps its turn for longer.
    const quiet = await takeTurn(path, me(3), turnDeps({ clock: wall }).deps);
    assert.ok(quiet);
    const w = turnDeps({ clock: wall, alive: () => true });
    let waited = 0;
    w.deps.sleep = async (ms) => { waited += ms; w.advance(ms); };
    const got = await takeTurn(path, me(4), w.deps);
    assert.ok(got);
    assert.ok(waited > STALE_ALIVE_MS - 5_000 && waited <= STALE_ALIVE_MS + 3 * POLL_MS, `not before ${STALE_ALIVE_MS} ms of silence (waited ${waited})`);
    got.release();
  } finally { await cleanup(); }
});

test('the queue: a ticket whose process ended, or silent, is removed and passed; one removed by another is taken again at the end', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const path = join(dir, 'battuta', 'check.lock');
    const q = queueDir(path);
    await mkdir(q, { recursive: true });
    const now = Date.now();
    await writeFile(join(q, '0000000001.json'), JSON.stringify({ token: 'dead', pid: 901, host: 'here', worktree: '/w/dead', branch: 'b', startedAt: now }));
    await writeFile(join(q, '0000000002.json'), JSON.stringify({ token: 'far', pid: 902, host: 'elsewhere', worktree: '/w/far', branch: 'b', startedAt: now }));
    const w = turnDeps({ alive: (pid) => pid !== 901 });
    let slept = 0;
    w.deps.sleep = async (ms) => { slept += ms; w.advance(ms); };
    const t = await takeTurn(path, me(3), w.deps);
    assert.ok(t, 'taken once the silent one ahead was passed');
    assert.ok(slept > STALE_MS - 5_000, 'the silent one ahead was waited for first');
    // The one whose process just ended is kept for its worktree's next run (PARK_MS), passed over
    // meanwhile; the silent one went (a live run takes a new place).
    assert.deepEqual(await queued(path), ['0000000001.json']);
    t.release();

    // Its own ticket removed meanwhile (another took it for dead): a new place at the end, said.
    await rm(q, { recursive: true, force: true });
    const holder = await takeTurn(path, me(10), turnDeps().deps);
    assert.ok(holder);
    const v = turnDeps();
    let polls = 0;
    v.deps.sleep = async (ms) => {
      v.advance(ms);
      holder.beat();
      polls++;
      if (polls === 2) for (const n of await queued(path)) await unlink(join(q, n));
      if (polls === 5) holder.release();
    };
    const vt = await takeTurn(path, me(11), v.deps);
    assert.ok(vt);
    assert.match(v.said.join('\n'), /place in the queue was lost; it waits again at the end/);
    vt.release();
  } finally { await cleanup(); }
});

test('freeing a turn judged abandoned is atomic: freed once; one taken meanwhile is put back, never covered', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const path = join(dir, 'check.lock');
    const dead = JSON.stringify({ token: 'dead', pid: 999, host: 'here', worktree: '/w', branch: 'b', startedAt: 1 });
    await writeFile(path, dead);
    assert.equal(freeIfSame(path, dead, 'one'), 'freed');
    await assert.rejects(stat(path));
    // A second head judged the same dead turn: it finds it gone and frees nothing.
    assert.equal(freeIfSame(path, dead, 'two'), 'gone');
    // Meanwhile another run took the turn: a late free with the old judgement puts it back.
    const live = JSON.stringify({ token: 'live', pid: 1, host: 'here', worktree: '/w/live', branch: 'b', startedAt: 2 });
    await writeFile(path, live);
    assert.equal(freeIfSame(path, dead, 'three'), 'kept');
    assert.equal(await readFile(path, 'utf8'), live, 'the live turn is there, untouched');
    assert.deepEqual((await readdir(dir)).filter((n) => n.includes('.free-')), [], 'nothing left aside');
  } finally { await cleanup(); }
});

test('after the computer slept (an awake clock that counts sleep, as on macOS): the holder that beats again keeps its turn', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const path = join(dir, 'battuta', 'check.lock');
    const clock = { t: Date.now() };
    const holder = await takeTurn(path, me(1), turnDeps({ clock }).deps);
    assert.ok(holder);
    const w = turnDeps({ clock, alive: () => true });
    let polls = 0;
    w.deps.sleep = async (ms) => {
      polls++;
      // One poll comes an hour late: the computer slept, and the holder beats again only once awake.
      if (polls === 3) { w.advance(60 * 60_000); return; }
      w.advance(ms);
      if (polls > 3) holder.beat();
      if (polls === 40) throw new Error('still waiting');
    };
    await assert.rejects(takeTurn(path, me(2), w.deps), /still waiting/);
    assert.equal((await holderOf(path)).pid, 1, 'not freed for the sleep');
    assert.doesNotMatch(w.said.join('\n'), /is freed/);
    abandonWait();
    holder.release();
  } finally { await cleanup(); }
});

test('a turn that cannot be written: the run goes on without it at once, never spinning, and leaves no place in the queue', { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'POSIX permissions' }, async () => {
  const { dir, cleanup } = await tempDir();
  const locked = join(dir, 'battuta');
  try {
    await mkdir(locked);
    const path = join(locked, 'check.lock');
    await chmod(locked, 0o555);
    const t = turnDeps({ alive: () => false });
    let slept = 0;
    t.deps.sleep = async () => { slept++; };
    assert.equal(await takeTurn(path, me(1), t.deps), null);
    assert.equal(slept, 0, 'no wait for what will not change');
    assert.match(t.said.join('\n'), /cannot take the turn \(E(ACCES|PERM)\); running without it/);
    // A folder where the turn cannot even be created: the same.
    await chmod(locked, 0o755);
    await rm(locked, { recursive: true });
    await writeFile(locked, 'a file where the folder goes');
    const u = turnDeps();
    assert.equal(await takeTurn(path, me(1), u.deps), null);
    assert.match(u.said.join('\n'), /cannot take the turn/);
  } finally { await chmod(locked, 0o755).catch(() => {}); await cleanup(); }
});

test('`npm run check:queue`: who runs, since when, and who waits in order; a dead one is marked', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const path = join(dir, 'battuta', 'check.lock');
    const now = Date.now();
    assert.equal(queueText(queueView(path, { host: 'here', alive: () => true }), 'here', now), 'Running: none\nWaiting: none');
    const holder = await takeTurn(path, me(1, '/w/a', 'feat/a'), turnDeps().deps);
    assert.ok(holder);
    const q = queueDir(path);
    await writeFile(join(q, '0000000007.json'), JSON.stringify({ token: 'b', pid: 2, host: 'here', worktree: '/w/b', branch: 'feat/b', startedAt: now - 3 * 60_000 }));
    await writeFile(join(q, '0000000008.json'), JSON.stringify({ token: 'c', pid: 3, host: 'here', worktree: '/w/c', branch: 'feat/c', startedAt: now - 60_000 }));
    const text = queueText(queueView(path, { host: 'here', alive: (pid) => pid !== 3 }), 'here', now);
    const lines = text.split('\n');
    assert.match(lines[0]!, /^Running: in \/w\/a \(branch feat\/a, pid 1, started less than a minute ago\), last sign less than a minute ago$/);
    assert.equal(lines[1], 'Waiting, in order:');
    assert.match(lines[2]!, /^ {2}1\. in \/w\/b \(branch feat\/b, pid 2, started 3 min ago\)/);
    // Its process just ended: its place is kept for its worktree a while, and said.
    assert.match(lines[3]!, /^ {2}2\. in \/w\/c .*\(cut while it waited; its place is kept for its worktree until \d+ min from now\)$/);
    // Past that: its process no longer runs.
    const old = new Date(now - PARK_MS - 60_000);
    await utimes(join(q, '0000000008.json'), old, old);
    const later = queueText(queueView(path, { host: 'here', alive: (pid) => pid !== 3 }), 'here', now).split('\n');
    assert.match(later[3]!, /^ {2}2\. in \/w\/c .*\(its process no longer runs\)$/);
    holder.release();
  } finally { await cleanup(); }
});

test('the start time of a process is read the same way each time; unknown where it cannot be told', () => {
  const mine = processStart(process.pid);
  if (process.platform === 'linux' || process.platform === 'darwin') {
    assert.ok(mine, 'read');
    assert.equal(processStart(process.pid), mine, 'the same text every time');
  } else assert.equal(mine, null);
  assert.equal(processStart(2 ** 22 + 12_345), null, 'a pid that does not run');
  assert.equal(processStart(process.pid, 'win32'), null);
});

test('a copy of the project inside another repository is not a checkout of its own', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const root = await repo(dir);
    const inner = join(root, 'vendored');
    await mkdir(inner);
    assert.equal(repoDirs(inner, env), null, 'no turn or record in the outer repository');
    assert.ok(repoDirs(root, env));
  } finally { await cleanup(); }
});

test('a wait says about how long it may take, from the last green runs; past an hour it says to run it in the background with 2 hours', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const path = join(dir, 'battuta', 'check.lock');
    await mkdir(join(dir, 'battuta'), { recursive: true });
    for (const m of [38, 40, 45]) recordDuration(path, m * 60_000);
    assert.deepEqual(readDurations(path), [38, 40, 45].map((m) => m * 60_000));
    assert.equal(typicalMs(readDurations(path)), 40 * 60_000, 'the middle one');
    assert.equal(estimateWaitMs({ ahead: 2, holderStartedAt: 0, now: 10 * 60_000, typical: 40 * 60_000 }), 30 * 60_000 + 80 * 60_000);
    // Kept to the last ten.
    for (let i = 0; i < 12; i++) recordDuration(path, 60_000);
    assert.equal(readDurations(path).length, 10);
    for (let i = 0; i < 10; i++) recordDuration(path, 40 * 60_000);
    // A run holds the turn and one more waits ahead: about 40 + 40 min, past an hour.
    const clock = { t: Date.now() };
    const holder = await takeTurn(path, me(1, '/w/a'), turnDeps({ clock }).deps);
    assert.ok(holder);
    const q = queueDir(path);
    await writeFile(join(q, '0000000050.json'), JSON.stringify({ token: 'b', pid: 2, host: 'here', worktree: '/w/b', branch: 'b', startedAt: clock.t }));
    const w = turnDeps({ clock });
    let polls = 0;
    // Several waiting lines, 31 s apart: the warning comes with the first only.
    w.deps.sleep = async () => { w.advance(31_000); holder.beat(); await utimes(join(q, '0000000050.json'), new Date(clock.t), new Date(clock.t)); if (++polls === 3) throw new Error('enough'); };
    await assert.rejects(takeTurn(path, me(3, '/w/c'), w.deps), /enough/);
    assert.ok(w.said.filter((l) => /waiting for the turn/.test(l)).length >= 3, 'several waiting lines');
    assert.match(w.said[0]!, /1 ahead in the queue, less than a minute so far, about 80 min until this run's turn/);
    assert.equal(w.said.filter((l) => /may go past an hour: run this in the background with a time limit of 2 hours or more/.test(l)).length, 1, 'said once');
    abandonWait();
    holder.release();
  } finally { await cleanup(); }
});

test('with no green run recorded yet, nothing is guessed', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const path = join(dir, 'battuta', 'check.lock');
    const clock = { t: Date.now() };
    const holder = await takeTurn(path, me(1), turnDeps({ clock }).deps);
    assert.ok(holder);
    const w = turnDeps({ clock });
    w.deps.sleep = async () => { throw new Error('enough'); };
    await assert.rejects(takeTurn(path, me(2, '/w/two'), w.deps), /enough/);
    assert.doesNotMatch(w.said.join('\n'), /about .* until this run's turn|past an hour/);
    abandonWait();
    holder.release();
  } finally { await cleanup(); }
});

test('a run cut while it waits keeps its place for 5 min: passed over by the rest, taken back by its worktree\'s next run; after that, removed', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const path = join(dir, 'battuta', 'check.lock');
    const q = queueDir(path);
    const clock = { t: Date.now() };
    const holder = await takeTurn(path, me(1, '/w/a'), turnDeps({ clock }).deps);
    assert.ok(holder);
    // /w/one waited first (ticket 1) and was cut (its pid ended); /w/three waits after it (ticket 2).
    await writeFile(join(q, '0000000001.json'), JSON.stringify({ token: 'cut', pid: 901, host: 'here', worktree: '/w/one', branch: 'b', startedAt: clock.t }));
    await writeFile(join(q, '0000000002.json'), JSON.stringify({ token: 'three', pid: 3, host: 'here', worktree: '/w/three', branch: 'b', startedAt: clock.t }));
    const alive = (pid: number) => pid !== 901;
    // Its worktree runs again: it takes ticket 1 back, ahead of /w/three.
    const again = turnDeps({ clock, alive });
    let polls = 0;
    again.deps.sleep = async (ms) => { again.advance(ms); holder.beat(); if (++polls === 2) throw new Error('enough'); };
    await assert.rejects(takeTurn(path, me(4, '/w/one'), again.deps), /enough/);
    assert.match(again.said.join('\n'), /takes back the place in the queue that a run from this worktree left/);
    assert.match(again.said.join('\n'), /next in the queue/, 'ahead of /w/three');
    assert.equal(JSON.parse(await readFile(join(q, '0000000001.json'), 'utf8')).pid, 4, 'its old place, now its own');
    abandonWait();

    // Another worktree never takes it, and does not wait for it either.
    await writeFile(join(q, '0000000001.json'), JSON.stringify({ token: 'cut', pid: 901, host: 'here', worktree: '/w/one', branch: 'b', startedAt: clock.t }));
    await writeFile(join(q, '0000000002.json'), JSON.stringify({ token: 'three', pid: 3, host: 'here', worktree: '/w/three', branch: 'b', startedAt: clock.t }));
    const other = turnDeps({ clock, alive: (pid) => pid !== 901 && pid !== 3 });
    let n = 0;
    other.deps.sleep = async (ms) => { other.advance(ms); holder.beat(); if (++n === 2) throw new Error('enough'); };
    await assert.rejects(takeTurn(path, me(5, '/w/five'), other.deps), /enough/);
    assert.doesNotMatch(other.said.join('\n'), /takes back/);
    assert.match(other.said.join('\n'), /next in the queue/, 'the cut places are passed over');
    assert.ok((await readdir(q)).includes('0000000001.json'), 'and kept');
    abandonWait();
    holder.release();

    // Past 5 min, a cut place goes.
    const old = new Date(Date.now() - PARK_MS - 60_000);
    for (const f of ['0000000001.json', '0000000002.json']) await utimes(join(q, f), old, old);
    const late = await takeTurn(path, me(6, '/w/six'), turnDeps({ alive: (pid) => pid !== 901 && pid !== 3 }).deps);
    assert.ok(late);
    assert.deepEqual((await readdir(q)).filter((f) => f.endsWith('.json')), [], 'removed');
    late.release();
  } finally { await cleanup(); }
});

test('a stop while waiting parks the place; an error gives it back', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const path = join(dir, 'battuta', 'check.lock');
    const clock = { t: Date.now() };
    const holder = await takeTurn(path, me(1), turnDeps({ clock }).deps);
    assert.ok(holder);
    const w = turnDeps({ clock });
    w.deps.sleep = async () => { throw new Error('stopped'); };
    await assert.rejects(takeTurn(path, me(2, '/w/two'), w.deps));
    parkWait();
    assert.equal((await readdir(queueDir(path))).filter((f) => f.endsWith('.json')).length, 1, 'parked: the place stays');
    const v = turnDeps({ clock });
    v.deps.sleep = async () => { throw new Error('error'); };
    await assert.rejects(takeTurn(path, me(3, '/w/three'), v.deps));
    abandonWait();
    assert.equal((await readdir(queueDir(path))).filter((f) => f.endsWith('.json')).length, 1, 'given back: only the parked one is left');
    holder.release();
  } finally { await cleanup(); }
});

test('a live ticket of the same worktree is not taken; a holder whose process ended is never shown as a kept place', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const path = join(dir, 'battuta', 'check.lock');
    const q = queueDir(path);
    const clock = { t: Date.now() };
    const holder = await takeTurn(path, me(1, '/w/a'), turnDeps({ clock }).deps);
    assert.ok(holder);
    // Another run of /w/one is alive and waiting: a second one from /w/one takes a place of its own.
    await writeFile(join(q, '0000000001.json'), JSON.stringify({ token: 'alive', pid: 7, host: 'here', worktree: '/w/one', branch: 'b', startedAt: clock.t }));
    const w = turnDeps({ clock });
    w.deps.sleep = async () => { throw new Error('enough'); };
    await assert.rejects(takeTurn(path, me(8, '/w/one'), w.deps), /enough/);
    assert.doesNotMatch(w.said.join('\n'), /takes back/);
    assert.equal(JSON.parse(await readFile(join(q, '0000000001.json'), 'utf8')).pid, 7, 'left alone');
    abandonWait();
    // The holder's process ended a moment ago: «Running» says so, not that its place is kept.
    const view = queueText(queueView(path, { host: 'here', alive: (pid) => pid !== 1 }), 'here', Date.now());
    assert.match(view.split('\n')[0]!, /^Running: .*\(its process no longer runs\)$/);
    holder.release();
  } finally { await cleanup(); }
});
