import { test } from 'node:test';
import { gitBinary } from '../src/system/git-bin.ts';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inspect, fastForward, runCommand, launchHelper, readResult, type HelperPlan } from '../src/system/self-update.ts';
import { readLock } from '../src/system/lock.ts';
import { makeFixture, type Fixture } from './self-update-fixture.ts';
import { until as waitUntil } from './until.ts';

/**
 * The real helper against the stand-in checkout: real processes, a real restart and a
 * real rollback, with no launchd and nothing of the user's. Short timeouts keep it quick.
 */
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** The file's own wait, as its local `until` had it: 30 s at most, a 200 ms poll. */
const until = <T>(ok: () => T | null | undefined | false | Promise<T | null | undefined | false>, what = 'the condition', ms = 30_000): Promise<T> => waitUntil(ok, what, ms, 200);

/** A supervisor (or any child) stopped, or gone: its restart is not waited on by a fixed time. */
async function stopSupervisor(sup: ChildProcess): Promise<void> {
  sup.kill('SIGTERM');
  await until(() => sup.exitCode !== null || sup.signalCode !== null, 'the supervisor to stop', 5_000).catch(() => {});
}

const version = async (f: Fixture) => {
  const lock = await readLock(f.home);
  return lock ? (await fetch(`http://127.0.0.1:${lock.port}/version`)).text() : null;
};

const GIT = await gitBinary();

function plan(f: Fixture, over: Partial<HelperPlan>): HelperPlan {
  return {
    checkout: f.checkout, git: GIT, home: f.home, from: '', to: '', oldPid: 0, supervised: false, local: false,
    start: [process.execPath, 'src/server.mjs'], install: null, build: [process.execPath, 'scripts/build.mjs'],
    log: join(f.home, 'update-start.log'), answerMs: 4000, stableMs: 500, supervisorMs: 3000, ...over,
  };
}

/** What Battuta does before handing over: forward to the new commit and build (and install). */
async function applyHere(f: Fixture, install: boolean): Promise<{ from: string; to: string }> {
  const facts = await inspect(f.checkout, true);
  const from = f.head();
  const to = facts.target!.sha;
  assert.equal((await fastForward(f.checkout, to)).ok, true);
  if (install) assert.equal((await runCommand(f.checkout, [process.execPath, 'scripts/install.mjs'])).ok, true);
  assert.equal((await runCommand(f.checkout, [process.execPath, 'scripts/build.mjs'])).ok, true);
  return { from, to };
}

function startOld(f: Fixture): ChildProcess {
  return spawn(process.execPath, ['src/server.mjs'], { cwd: f.checkout, env: { ...process.env, BATTUTA_HOME: f.home }, stdio: 'ignore' });
}

const cleanupPids = (pids: (number | undefined)[]) => { for (const p of pids) if (p && alive(p)) { try { process.kill(p, 'SIGKILL'); } catch { /* gone */ } } };

test('helper, not supervised: the old one stops, the new version starts and answers', async () => {
  const f = await makeFixture();
  process.env.BATTUTA_HOME = f.home;
  const old = startOld(f);
  let newPid: number | undefined;
  try {
    await until(() => version(f).catch(() => null));
    assert.equal(await version(f), 'v1');
    await f.push({ 'src/version.txt': 'v2\n', 'web/app.txt': 'page v2\n' }, 'v2');
    const { from, to } = await applyHere(f, false);
    const h = await launchHelper(plan(f, { from, to, oldPid: old.pid! }));
    assert.equal(h.ok, true);
    old.kill('SIGTERM');
    const r = await until(() => readResult(f.home));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual({ from: r.from, to: r.to, rolledBack: r.rolledBack, seen: r.seen }, { from, to, rolledBack: false, seen: false });
    newPid = (await readLock(f.home))?.pid;
    assert.notEqual(newPid, old.pid);
    assert.equal(await version(f), 'v2');
    assert.equal(await readFile(join(f.checkout, 'web', 'dist', 'app.txt'), 'utf8'), 'page v2\n');
    // The helper says what it did in update.log, in Battuta's folder.
    assert.match(await readFile(join(f.home, 'update.log'), 'utf8'), /new version answers/);
  } finally { cleanupPids([old.pid, newPid]); await f.cleanup(); }
});

test('helper, not supervised: a version that fails at start goes back to the previous one and says why', async () => {
  const f = await makeFixture();
  process.env.BATTUTA_HOME = f.home;
  const old = startOld(f);
  let newPid: number | undefined;
  try {
    await until(() => version(f).catch(() => null));
    await f.push({ 'src/mode.txt': 'crash\n', 'src/version.txt': 'v2\n', 'web/app.txt': 'page v2\n' }, 'broken');
    const { from, to } = await applyHere(f, false);
    assert.equal((await launchHelper(plan(f, { from, to, oldPid: old.pid! }))).ok, true);
    old.kill('SIGTERM');
    const r = await until(async () => { const x = await readResult(f.home); return x?.restarted !== null && x?.restarted !== undefined ? x : null; });
    assert.deepEqual({ ok: r.ok, reason: r.reason, rolledBack: r.rolledBack, restarted: r.restarted }, { ok: false, reason: 'no-answer', rolledBack: true, restarted: true });
    assert.match(r.detail, /broken on purpose/);
    assert.equal(f.head(), from);
    assert.equal(f.git('status', '--porcelain', '--untracked-files=no'), '');
    newPid = (await readLock(f.home))?.pid;
    assert.equal(await version(f), 'v1');
    // The page was rebuilt from the previous version too.
    assert.equal(await readFile(join(f.checkout, 'web', 'dist', 'app.txt'), 'utf8'), 'page v1\n');
  } finally { cleanupPids([old.pid, newPid]); await f.cleanup(); }
});

test('helper, supervised (like launchd): a version that hangs is stopped, dependencies and page go back, the supervisor starts the previous one', { skip: process.platform === 'win32' ? 'it tells the stand-in server to exit with SIGUSR2, which Windows has not' : false }, async () => {
  const f = await makeFixture();
  process.env.BATTUTA_HOME = f.home;
  const pidsFile = join(f.dir, 'pids.json');
  const sup = spawn(process.execPath, ['scripts/supervise.mjs', pidsFile], { cwd: f.checkout, env: { ...process.env, BATTUTA_HOME: f.home }, stdio: 'ignore' });
  try {
    await until(() => version(f).catch(() => null));
    const oldPid = (await readLock(f.home))!.pid;
    await f.push({ 'src/mode.txt': 'hang\n', 'package-lock.json': '{ "lockfileVersion": 3, "v": 2 }\n' }, 'hangs, new deps');
    const { from, to } = await applyHere(f, true);
    assert.match(await readFile(join(f.checkout, 'node_modules', 'installed.txt'), 'utf8'), /"v": 2/);
    assert.equal((await launchHelper(plan(f, { from, to, oldPid, supervised: true, install: [process.execPath, 'scripts/install.mjs'], log: null }))).ok, true);
    // Battuta's restart under a supervisor: a non-zero exit (75).
    process.kill(oldPid, 'SIGUSR2');
    const r = await until(async () => { const x = await readResult(f.home); return x?.restarted !== null && x?.restarted !== undefined ? x : null; }, 'the helper result', 40_000);
    assert.deepEqual({ ok: r.ok, reason: r.reason, rolledBack: r.rolledBack, restarted: r.restarted }, { ok: false, reason: 'no-answer', rolledBack: true, restarted: true });
    assert.equal(f.head(), from);
    assert.match(await readFile(join(f.checkout, 'node_modules', 'installed.txt'), 'utf8'), /"v": 1/);
    assert.equal(await version(f), 'v1');
    // The helper never started one itself: the supervisor did, every time.
    const pids = JSON.parse(await readFile(pidsFile, 'utf8')) as number[];
    assert.equal(pids.includes((await readLock(f.home))!.pid), true);
  } finally {
    await stopSupervisor(sup);
    cleanupPids([(await readLock(f.home))?.pid]);
    await f.cleanup();
  }
});

test('helper: a commit made on main after the update (HEAD moved) is parked on a ref, and the previous version comes back up', async () => {
  const f = await makeFixture();
  process.env.BATTUTA_HOME = f.home;
  const old = startOld(f);
  try {
    await until(() => version(f).catch(() => null));
    await f.push({ 'src/mode.txt': 'crash\n' }, 'broken');
    const { from, to } = await applyHere(f, false);
    // A session working on main commits while the update runs.
    await writeFile(join(f.checkout, 'docs', 'session.md'), 'work\n');
    f.git('add', 'docs/session.md');
    f.git('commit', '-q', '-m', 'A session commits on main');
    const mine = f.head();
    assert.equal((await launchHelper(plan(f, { from, to, oldPid: old.pid! }))).ok, true);
    old.kill('SIGTERM');
    const r = await until(async () => { const x = await readResult(f.home); return x?.restarted !== null && x?.restarted !== undefined ? x : null; });
    assert.deepEqual({ ok: r.ok, reason: r.reason, rolledBack: r.rolledBack, restarted: r.restarted }, { ok: false, reason: 'no-answer', rolledBack: true, restarted: true });
    assert.equal(r.saved?.length, 1);
    const ref = r.saved![0]!;
    assert.match(ref, new RegExp(`^refs/battuta/saved/\\d{8}T\\d{6}-${to.slice(0, 7)}$`));
    assert.match(r.detail, new RegExp(`git cherry-pick ${to.slice(0, 7)}\\.\\.${ref}`));
    assert.equal(f.git('rev-parse', ref), mine, 'the session’s commit is kept on the ref');
    assert.equal(f.head(), from);
    assert.equal(await version(f), 'v1', 'the previous version is up');
    // And it comes back with the recipe the page shows.
    assert.equal(f.git('cherry-pick', `${to.slice(0, 7)}..${ref}`) !== undefined, true);
    assert.equal(await readFile(join(f.checkout, 'docs', 'session.md'), 'utf8'), 'work\n');
  } finally { cleanupPids([old.pid, (await readLock(f.home))?.pid]); await f.cleanup(); }
});

test('helper: past its deadline (a computer that slept) it looks once more, and a healthy new version is kept', { skip: process.platform === 'win32' ? 'it tells the stand-in server to exit with SIGUSR2, which Windows has not' : false }, async () => {
  const f = await makeFixture();
  process.env.BATTUTA_HOME = f.home;
  const pidsFile = join(f.dir, 'pids.json');
  const sup = spawn(process.execPath, ['scripts/supervise.mjs', pidsFile], { cwd: f.checkout, env: { ...process.env, BATTUTA_HOME: f.home }, stdio: 'ignore' });
  try {
    await until(() => version(f).catch(() => null));
    const oldPid = (await readLock(f.home))!.pid;
    await f.push({ 'src/version.txt': 'v2\n' }, 'v2');
    const { from, to } = await applyHere(f, false);
    // answerMs 0: the deadline has already passed when it starts looking, as after a sleep.
    assert.equal((await launchHelper(plan(f, { from, to, oldPid, supervised: true, answerMs: 0, log: null }))).ok, true);
    process.kill(oldPid, 'SIGUSR2');
    const r = await until(() => readResult(f.home));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(f.head(), to, 'nothing rolled back under the running new version');
    assert.equal(await version(f), 'v2');
  } finally {
    await stopSupervisor(sup);
    cleanupPids([(await readLock(f.home))?.pid]);
    await f.cleanup();
  }
});

test('helper, «sin aplicar»: a local commit Battuta did not run yet fails to start; it is parked, and the version Battuta ran comes back', async () => {
  const f = await makeFixture('battuta-a140-');
  process.env.BATTUTA_HOME = f.home;
  const old = startOld(f);
  try {
    await until(() => version(f).catch(() => null));
    const from = f.head();
    // Committed on main in the checkout itself (not in the origin), and the page rebuilt by hand.
    const to = await f.commit({ 'src/mode.txt': 'crash\n', 'src/version.txt': 'v2\n' }, 'A local change that breaks the start');
    f.build();
    assert.equal((await launchHelper(plan(f, { from, to, oldPid: old.pid!, local: true }))).ok, true);
    old.kill('SIGTERM');
    const r = await until(async () => { const x = await readResult(f.home); return x?.restarted !== null && x?.restarted !== undefined ? x : null; });
    assert.deepEqual({ ok: r.ok, reason: r.reason, rolledBack: r.rolledBack, restarted: r.restarted }, { ok: false, reason: 'no-answer', rolledBack: true, restarted: true });
    assert.equal(r.saved?.length, 1);
    const ref = r.saved![0]!;
    assert.match(ref, new RegExp(`^refs/battuta/saved/\\d{8}T\\d{6}-${from.slice(0, 7)}$`));
    assert.match(r.detail, new RegExp(`not in the origin.*git cherry-pick ${from.slice(0, 7)}\\.\\.${ref}`, 's'));
    assert.equal(f.git('rev-parse', ref), to, 'the local commit is kept on the ref');
    assert.equal(f.head(), from);
    assert.equal(await version(f), 'v1', 'the version Battuta ran is up again');
    // The page went back to it too.
    assert.equal(JSON.parse(await readFile(join(f.checkout, 'web', 'dist', 'build.stamp'), 'utf8')).commit, from);
    // The recipe the page shows (from..ref) brings the local commit back.
    f.git('cherry-pick', `${from.slice(0, 7)}..${ref}`);
    assert.equal(await readFile(join(f.checkout, 'src', 'version.txt'), 'utf8'), 'v2\n');
  } finally { cleanupPids([old.pid, (await readLock(f.home))?.pid]); await f.cleanup(); }
});

test('helper, local commits and HEAD cannot be saved: nothing is reset (they are nowhere else), and it says so', async () => {
  const f = await makeFixture('battuta-a140-');
  process.env.BATTUTA_HOME = f.home;
  const old = startOld(f);
  try {
    await until(() => version(f).catch(() => null));
    const from = f.head();
    const to = await f.commit({ 'src/mode.txt': 'crash\n' }, 'A local change that breaks the start');
    // A file where the refs folder should be: update-ref cannot create refs/battuta/saved/….
    await mkdir(join(f.checkout, '.git', 'refs', 'battuta'), { recursive: true });
    await writeFile(join(f.checkout, '.git', 'refs', 'battuta', 'saved'), 'not a folder\n');
    assert.equal((await launchHelper(plan(f, { from, to, oldPid: old.pid!, local: true, answerMs: 2500 }))).ok, true);
    old.kill('SIGTERM');
    const r = await until(async () => { const x = await readResult(f.home); return x?.restarted !== null && x?.restarted !== undefined ? x : null; });
    assert.deepEqual({ ok: r.ok, reason: r.reason, rolledBack: r.rolledBack, saved: r.saved }, { ok: false, reason: 'rollback-failed', rolledBack: false, saved: [] });
    assert.match(r.detail, /could not be saved; nothing was reset/);
    assert.equal(f.head(), to, 'the local commit is still on main');
  } finally { cleanupPids([old.pid, (await readLock(f.home))?.pid]); await f.cleanup(); }
});

test('helper, a plain restart that does not come back: it says so for the next start, and undoes nothing', async () => {
  const f = await makeFixture('battuta-a140-');
  process.env.BATTUTA_HOME = f.home;
  const old = startOld(f);
  try {
    await until(() => version(f).catch(() => null));
    const head = f.head();
    // What is in the folder now does not start (an edit by hand).
    await writeFile(join(f.checkout, 'src', 'mode.txt'), 'crash\n');
    assert.equal((await launchHelper(plan(f, { from: head, to: head, oldPid: old.pid!, restartOnly: true, answerMs: 2500 }))).ok, true);
    old.kill('SIGTERM');
    const r = await until(() => readResult(f.home));
    assert.deepEqual({ ok: r.ok, reason: r.reason, rolledBack: r.rolledBack, restarted: r.restarted, relaunch: r.relaunch, seen: r.seen }, { ok: false, reason: 'no-answer', rolledBack: false, restarted: false, relaunch: true, seen: false });
    assert.match(r.detail, /broken on purpose/);
    assert.equal(f.head(), head);
    assert.equal(await readFile(join(f.checkout, 'src', 'mode.txt'), 'utf8'), 'crash\n', 'nothing undone');
  } finally { cleanupPids([old.pid, (await readLock(f.home))?.pid]); await f.cleanup(); }
});

test('helper, a plain restart («Reiniciar Battuta»): the old one stops, it starts again, and no update result is written', async () => {
  const f = await makeFixture('battuta-a140-');
  process.env.BATTUTA_HOME = f.home;
  const old = startOld(f);
  let newPid: number | undefined;
  try {
    await until(() => version(f).catch(() => null));
    const head = f.head();
    assert.equal((await launchHelper(plan(f, { from: head, to: head, oldPid: old.pid!, restartOnly: true }))).ok, true);
    old.kill('SIGTERM');
    newPid = await until(async () => { const l = await readLock(f.home); return l && l.pid !== old.pid ? l.pid : null; });
    await until(() => version(f).catch(() => null));
    await until(async () => /restarted, it answers/.test(await readFile(join(f.home, 'update.log'), 'utf8').catch(() => '')));
    assert.equal(await readResult(f.home), null);
    assert.equal(f.head(), head);
  } finally { cleanupPids([old.pid, newPid]); await f.cleanup(); }
});

/** A launchd job that exists nowhere: never the person's own (dev.battuta), even if a real launchctl were reached. */
const STANDIN_TARGET = 'gui/0/test.battuta.not-a-real-agent';
const noLaunchd = process.platform === 'win32' ? 'launchd is macOS\'s; the stand-in launchctl is a shell script' : false;

/**
 * A stand-in launchctl in Battuta's folder: it writes what it was asked and, when `starts`, starts
 * the stand-in server the way the job would (its checkout, its data folder), on its own.
 */
async function standInLaunchctl(f: Fixture, starts: boolean): Promise<{ file: string; calls: string }> {
  const file = join(f.home, 'launchctl');
  const calls = join(f.home, 'launchctl.calls');
  // All of it in the background with its output elsewhere: launchctl returns at once, as the real one does.
  const job = `(cd "${f.checkout}" && BATTUTA_HOME="${f.home}" exec "${process.execPath}" src/server.mjs) >/dev/null 2>&1 &\n`;
  await writeFile(file, `#!/bin/sh\necho "$@" >> "${calls}"\n${starts ? job : ''}`);
  await chmod(file, 0o755);
  return { file, calls };
}

test('helper, started by hand with the launchd job installed: the update goes back to the job (kickstart), never a process of its own', { skip: noLaunchd }, async () => {
  const f = await makeFixture();
  process.env.BATTUTA_HOME = f.home;
  const old = startOld(f);
  let newPid: number | undefined;
  try {
    await until(() => version(f).catch(() => null));
    const lc = await standInLaunchctl(f, true);
    await f.push({ 'src/version.txt': 'v2\n' }, 'v2');
    const { from, to } = await applyHere(f, false);
    assert.equal((await launchHelper(plan(f, { from, to, oldPid: old.pid!, launchctl: lc.file, launchdTarget: STANDIN_TARGET, supervisorMs: 15_000 }))).ok, true);
    old.kill('SIGTERM');
    const r = await until(() => readResult(f.home));
    assert.equal(r.ok, true, JSON.stringify(r));
    newPid = (await readLock(f.home))?.pid;
    assert.equal(await version(f), 'v2');
    assert.match(await readFile(lc.calls, 'utf8'), /^kickstart gui\/0\/test\.battuta\.not-a-real-agent$/m);
    assert.doesNotMatch(await readFile(join(f.home, 'update.log'), 'utf8'), / update started \d+/, 'the helper started nothing itself');
  } finally { cleanupPids([old.pid, newPid]); await f.cleanup(); }
});

test('helper, «Reiniciar Battuta» started by hand with the job installed: launchd starts it again; if it starts nothing, the helper does', { skip: noLaunchd }, async () => {
  const f = await makeFixture('battuta-a140-');
  process.env.BATTUTA_HOME = f.home;
  const old = startOld(f);
  let newPid: number | undefined;
  try {
    await until(() => version(f).catch(() => null));
    const head = f.head();
    // A job booted out (or in another domain): kickstart starts nothing, and Battuta is never left stopped.
    const lc = await standInLaunchctl(f, false);
    assert.equal((await launchHelper(plan(f, { from: head, to: head, oldPid: old.pid!, restartOnly: true, launchctl: lc.file, launchdTarget: STANDIN_TARGET, supervisorMs: 1500 }))).ok, true);
    old.kill('SIGTERM');
    newPid = await until(async () => { const l = await readLock(f.home); return l && l.pid !== old.pid ? l.pid : null; });
    await until(async () => /restarted, it answers/.test(await readFile(join(f.home, 'update.log'), 'utf8').catch(() => '')));
    const log = await readFile(join(f.home, 'update.log'), 'utf8');
    assert.match(log, /launchctl kickstart gui\/0\/test\.battuta\.not-a-real-agent/);
    assert.match(log, /launchd started nothing/);
    assert.match(await readFile(lc.calls, 'utf8'), /^kickstart /m);
  } finally { cleanupPids([old.pid, newPid]); await f.cleanup(); }
});

test('helper, the job named but kickstart fails (no such job): it starts Battuta at once, without waiting for launchd', { skip: noLaunchd }, async () => {
  const f = await makeFixture('battuta-a140-');
  process.env.BATTUTA_HOME = f.home;
  const old = startOld(f);
  let newPid: number | undefined;
  try {
    await until(() => version(f).catch(() => null));
    const head = f.head();
    const file = join(f.home, 'launchctl');
    await writeFile(file, '#!/bin/sh\necho "Could not find service" >&2\nexit 113\n');
    await chmod(file, 0o755);
    // A wait for launchd far longer than the test's: only starting at once passes.
    assert.equal((await launchHelper(plan(f, { from: head, to: head, oldPid: old.pid!, restartOnly: true, launchctl: file, launchdTarget: STANDIN_TARGET, supervisorMs: 120_000 }))).ok, true);
    old.kill('SIGTERM');
    newPid = await until(async () => { const l = await readLock(f.home); return l && l.pid !== old.pid ? l.pid : null; }, 'the new process', 20_000);
    await until(async () => /restarted, it answers/.test(await readFile(join(f.home, 'update.log'), 'utf8').catch(() => '')), 'the restart', 20_000);
    assert.match(await readFile(join(f.home, 'update.log'), 'utf8'), /launchctl kickstart failed: starting the entry/);
  } finally { cleanupPids([old.pid, newPid]); await f.cleanup(); }
});

test('helper, back under the job: a new version that fails is replaced by the previous one with kickstart -k, never left running', { skip: noLaunchd }, async () => {
  const f = await makeFixture();
  process.env.BATTUTA_HOME = f.home;
  const old = startOld(f);
  let newPid: number | undefined;
  try {
    await until(() => version(f).catch(() => null));
    const lc = await standInLaunchctl(f, true);
    await f.push({ 'src/mode.txt': 'crash\n', 'src/version.txt': 'v2\n' }, 'broken');
    const { from, to } = await applyHere(f, false);
    assert.equal((await launchHelper(plan(f, { from, to, oldPid: old.pid!, launchctl: lc.file, launchdTarget: STANDIN_TARGET, supervisorMs: 15_000 }))).ok, true);
    old.kill('SIGTERM');
    const r = await until(async () => { const x = await readResult(f.home); return x?.restarted !== null && x?.restarted !== undefined ? x : null; }, 'the rollback', 60_000);
    assert.deepEqual({ ok: r.ok, reason: r.reason, rolledBack: r.rolledBack, restarted: r.restarted }, { ok: false, reason: 'no-answer', rolledBack: true, restarted: true });
    newPid = (await readLock(f.home))?.pid;
    assert.equal(await version(f), 'v1');
    // The new version by kickstart; the previous one by kickstart -k, which replaces whatever the job runs.
    assert.deepEqual((await readFile(lc.calls, 'utf8')).trim().split('\n'), [`kickstart ${STANDIN_TARGET}`, `kickstart -k ${STANDIN_TARGET}`]);
  } finally { cleanupPids([old.pid, newPid]); await f.cleanup(); }
});

