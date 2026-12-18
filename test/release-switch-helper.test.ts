import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { chmod, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { entryScript, versionsDirOf } from '../src/system/packaged.ts';
import { backupDirOf, launchSwitchHelper, readPending, type SwitchPlan } from '../src/system/release-switch.ts';
import { readFailed } from '../src/system/release-install.ts';
import { readLock } from '../src/system/lock.ts';
import { tempDir } from './helpers.ts';
import { until as waitUntil } from './until.ts';

/**
 * The switch of the app's version with real processes: the real helper, the app's real entry
 * (/bin/sh), and versions whose «Battuta» is a small server that does what a start does here: take
 * battuta.lock, settle a switch (release-switch.ts), write its data, answer whoami, and confirm
 * itself when it is the new one on trial. Nothing of the user's is touched.
 */
const skip = process.platform !== 'darwin' && process.platform !== 'linux' ? 'the app switches versions on macOS' : false;
const REPO = fileURLToPath(new URL('..', import.meta.url));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** How long the helper waits for a stand-in launchd that does start Battuta: a busy machine takes seconds. */
const STANDIN_LAUNCHD_MS = 15_000;
/** A launchd job that exists nowhere: never the person's own (dev.battuta), even if a real launchctl were reached. */
const STANDIN_TARGET = 'gui/0/test.battuta.not-a-real-agent';

/** The file's own wait, as its local `until` had it: 30 s at most, a 150 ms poll. */
const until = <T>(ok: () => T | null | undefined | false | Promise<T | null | undefined | false>, what = 'the condition', ms = 30_000): Promise<T> => waitUntil(ok, what, ms, 150);

/** A version's «Battuta»: written into app/src/main.ts of each fake version. */
const FAKE_MAIN = `
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const REPO = process.env.TEST_REPO;
const { acquireLock } = await import(REPO + 'src/system/lock.ts');
const { settleSwitch, confirmSwitch } = await import(REPO + 'src/system/release-switch.ts');
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const version = readFileSync(join(root, 'VERSION'), 'utf8').trim();
const home = process.env.BATTUTA_HOME;
const versionsDir = join(process.env.HOME, 'Library', 'Application Support', 'Battuta', 'versions');
const token = readFileSync(join(home, 'token'), 'utf8').trim();
const proof = (n) => createHmac('sha256', token).update('whoami:' + n).digest('base64url');
const isOurs = async (l) => { try { const r = await fetch('http://127.0.0.1:' + l.port + '/api/whoami?nonce=x'); return (await r.json()).proof === proof('x'); } catch { return false; } };
// As main.ts: the lock first; another Battuta that answers is left alone, and nothing is settled.
const lock = await acquireLock(home, 0, isOurs);
if (!lock.ok) { console.log(version, 'another Battuta answers'); process.exit(0); }
const s = await settleSwitch({ versionsDir, home, running: version, codeRoot: join(root, 'app'), waitMs: 10000 });
if (s.kind === 'refuse') { console.log(version, 'refuses: the switch goes back'); await lock.release(); process.exit(3); }
console.log(version, 'settled', JSON.stringify(s));
const before = JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')).v;
writeFileSync(join(home, 'settings.json'), JSON.stringify({ v: version, found: before }));
if (existsSync(join(root, 'BROKEN'))) { console.log(version, 'broken: exits'); await lock.release(); process.exit(3); }
const server = createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/api/whoami') { res.end(JSON.stringify({ proof: proof(u.searchParams.get('nonce')) })); return; }
  res.end(version);
});
server.listen(0, '127.0.0.1', async () => {
  await lock.setPort(server.address().port);
  if (s.kind === 'confirm') setTimeout(() => void confirmSwitch({ versionsDir, home, to: version }), Number(process.env.TEST_CONFIRM_MS ?? 400));
});
const stop = async () => { server.close(); await lock.release(); process.exit(0); };
// Never outlives its test, even if the test process is killed from outside.
setTimeout(() => void stop(), 180000).unref();
process.on('SIGTERM', () => void stop());
`;

interface World {
  root: string; home: string; userHome: string; versions: string; entry: string; log: string; env: Record<string, string>; cleanup: () => Promise<void>;
}

async function fakeCopy(root: string, version: string): Promise<void> {
  await mkdir(join(root, 'node', 'bin'), { recursive: true });
  await mkdir(join(root, 'app', 'src'), { recursive: true });
  await writeFile(join(root, 'node', 'bin', 'node'), `#!/bin/sh\nexec "${process.execPath}" "$@"\n`);
  await chmod(join(root, 'node', 'bin', 'node'), 0o755);
  await writeFile(join(root, 'app', 'src', 'main.ts'), FAKE_MAIN);
  await writeFile(join(root, 'app', 'src', 'launcher.ts'), '');
  await writeFile(join(root, 'app', 'packaged.json'), JSON.stringify({ version }));
  await writeFile(join(root, 'VERSION'), `${version}\n`);
  await writeFile(join(root, 'LAYOUT'), '1\n');
}

async function world(): Promise<World> {
  const t = await tempDir();
  const root = t.dir;
  const home = join(root, 'data');
  const userHome = join(root, 'user');
  const versions = versionsDirOf(userHome);
  await mkdir(home, { recursive: true, mode: 0o700 });
  await writeFile(join(home, 'token'), 'test-token');
  await writeFile(join(home, 'settings.json'), JSON.stringify({ v: '0.3.1' }));
  const app = join(root, 'Battuta.app');
  const res = join(app, 'Contents', 'Resources');
  await fakeCopy(res, '0.3.0');
  await mkdir(join(res, 'bin'), { recursive: true });
  const entry = join(res, 'bin', 'battuta');
  await writeFile(entry, entryScript());
  await chmod(entry, 0o755);
  await mkdir(versions, { recursive: true, mode: 0o700 });
  await chmod(join(versions, '..'), 0o700);
  for (const v of ['0.2.9', '0.3.1', '0.3.2']) await fakeCopy(join(versions, v), v);
  await writeFile(join(versions, 'current'), '0.3.1\n');
  const env = { HOME: userHome, BATTUTA_HOME: home, TEST_REPO: REPO, PATH: '/usr/bin:/bin', TEST_CONFIRM_MS: '400' };
  return { root, home, userHome, versions, entry, log: join(home, 'switch-start.log'), env, cleanup: t.cleanup };
}

/**
 * Every process a test starts (entries, helpers): never left behind, never holding the test file
 * open (unref), and stopped at the end of each test whatever happened.
 */
const live = new Set<number>();
function track(child: ChildProcess): ChildProcess {
  if (child.pid) live.add(child.pid);
  child.unref();
  return child;
}

/** Starts Battuta through the app's entry, as the icon or the autostart job would. */
function startEntry(w: World): ChildProcess {
  return track(spawn(w.entry, ['start'], { env: w.env, stdio: 'ignore', detached: true }));
}

/** A child's exit, waited for at most `ms`: a test never waits without a limit. */
function exitWithin(child: ChildProcess, ms: number): Promise<number | null> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(child.exitCode);
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`still running after ${ms} ms`)), ms);
    child.once('exit', (code) => { clearTimeout(t); resolve(code); });
  });
}

const running = async (w: World) => {
  const lock = await readLock(w.home);
  if (!lock) return null;
  // Never longer than 2 s: a holder that accepts and never answers must not block past until()'s cap.
  try { return await (await fetch(`http://127.0.0.1:${lock.port}/version`, { signal: AbortSignal.timeout(2000) })).text(); } catch { return null; }
};

function plan(w: World, oldPid: number, over: Partial<SwitchPlan> = {}): SwitchPlan {
  return {
    mode: 'switch', checkout: w.root, git: null, home: w.home, from: '0.3.1', to: '0.3.2', oldPid, supervised: false, local: false,
    start: [w.entry, 'start'], install: null, build: null, log: w.log, answerMs: 8000, stableMs: 300, supervisorMs: 1000,
    versionsDir: w.versions, backup: backupDirOf(w.home, '0.3.1', '0.3.2'), confirmMs: 1500, launchctl: null, launchdTarget: null, ...over,
  };
}

/** The old Battuta hands over: the helper starts, then it stops (with 0: launchd would not restart it). Returns the helper's pid. */
async function handOver(w: World, p: SwitchPlan): Promise<number | null> {
  const lock = await readLock(w.home);
  const r = await launchSwitchHelper(p, { env: w.env });
  assert.equal(r.ok, true);
  if (r.ok) live.add(r.pid);
  if (lock) process.kill(lock.pid, 'SIGTERM');
  return r.ok ? r.pid : null;
}

/** The process is gone (a child of this test, reaped by Node); EPERM is someone else's, so still there. */
const gone = (pid: number): boolean => {
  try { process.kill(pid, 0); return false; } catch (e) { return (e as NodeJS.ErrnoException).code === 'ESRCH'; }
};

async function stopAll(w: World): Promise<void> {
  const lock = await readLock(w.home);
  if (lock) live.add(lock.pid);
  for (const pid of live) { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } }
  // The lock going and the processes with it is a condition, not a fixed pause.
  await until(async () => (await readLock(w.home)) === null && [...live].every((pid) => gone(pid)), 'the versions to stop', 10_000).catch(() => {});
  // Whatever did not stop (a helper waiting out its window, an entry started by a stand-in launchd).
  const again = await readLock(w.home);
  if (again) live.add(again.pid);
  for (const pid of live) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  live.clear();
}

const settings = async (w: World) => JSON.parse(await readFile(join(w.home, 'settings.json'), 'utf8')) as { v: string; found?: string };

test('a good switch: the new version starts, confirms itself, the backup goes and old versions are removed', { skip }, async () => {
  const w = await world();
  try {
    startEntry(w);
    assert.equal(await until(() => running(w)), '0.3.1');
    const old = (await readLock(w.home))!.pid;
    await handOver(w, plan(w, old));
    assert.equal(await until(async () => ((await running(w)) === '0.3.2' ? '0.3.2' : null)), '0.3.2');
    await until(async () => (await readPending(w.versions)) === null && !(await readFile(join(w.versions, 'pending')).catch(() => null)));
    assert.equal(await readFile(join(w.versions, 'current'), 'utf8'), '0.3.2\n');
    const res = await until(async () => JSON.parse(await readFile(join(w.home, 'release-result.json'), 'utf8').catch(() => 'null')));
    assert.deepEqual([res.ok, res.from, res.to], [true, '0.3.1', '0.3.2']);
    await until(async () => !(await readdir(w.versions)).includes('0.2.9'), 'the old version to be gone', 10_000);
    assert.ok((await readdir(w.versions)).includes('0.3.1'), 'the previous one stays');
    await assert.rejects(readdir(backupDirOf(w.home, '0.3.1', '0.3.2')));
    assert.equal((await settings(w)).v, '0.3.2');
  } catch (e) { console.log('UPDATE.LOG', await readFile(join(w.home, 'update.log'), 'utf8').catch(() => '-'), 'START.LOG', await readFile(w.log, 'utf8').catch(() => '-')); throw e; } finally { await stopAll(w); await w.cleanup(); }
});

test('a broken new version: rolling back, the previous one restores the data, and the new one is not offered again', { skip }, async () => {
  const w = await world();
  try {
    await writeFile(join(w.versions, '0.3.2', 'BROKEN'), '');
    startEntry(w);
    assert.equal(await until(() => running(w)), '0.3.1');
    const old = (await readLock(w.home))!.pid;
    await handOver(w, plan(w, old, { answerMs: 2500, confirmMs: 500 }));
    // The broken one wrote its data and died; the previous one comes back over the restored data.
    const back = await until(async () => { const v = await running(w); const r = await readFile(join(w.home, 'release-result.json'), 'utf8').catch(() => ''); return v === '0.3.1' && r ? v : null; }, 'the previous version back', 40_000);
    assert.equal(back, '0.3.1');
    assert.equal((await settings(w)).found, '0.3.1', 'it found the data as it was before the switch');
    assert.deepEqual(await readFailed(w.versions), ['0.3.2']);
    assert.equal(await readFile(join(w.versions, 'current'), 'utf8'), '0.3.1\n');
    assert.equal(await readPending(w.versions), null);
    const res = JSON.parse(await readFile(join(w.home, 'release-result.json'), 'utf8'));
    assert.deepEqual([res.ok, res.reason], [false, 'no-answer']);
  } catch (e) { console.log('UPDATE.LOG', await readFile(join(w.home, 'update.log'), 'utf8').catch(() => '-'), 'START.LOG', await readFile(w.log, 'utf8').catch(() => '-')); throw e; } finally { await stopAll(w); await w.cleanup(); }
});

for (const [cutAt, restores] of [['copying', false], ['copied', false], ['current', false], ['switched', true]] as const) {
  test(`the helper cut after «${cutAt}»: the next start runs the previous version, ${restores ? 'which restores the data' : 'with nothing to restore'}`, { skip }, async () => {
    const w = await world();
    try {
      startEntry(w);
      assert.equal(await until(() => running(w)), '0.3.1');
      const old = (await readLock(w.home))!.pid;
      const helper = await handOver(w, plan(w, old, { stopAt: cutAt }));
      assert.ok(helper);
      // The old Battuta is gone, and the helper has reached that step and stopped there (
      // a busy machine takes longer; nothing is written before it got there). Something starts Battuta again.
      await until(async () => ((await readLock(w.home)) === null && gone(old) ? true : null), 'the old one to stop', 30_000);
      // At most 30 s: with the waits around it, under the runner's limit per test, so a failure still shows the logs.
      await until(async () => (gone(helper) ? true : null), 'the helper to stop', 30_000);
      assert.match(await readFile(join(w.home, 'update.log'), 'utf8'), new RegExp(`stopped at ${cutAt} \\(test\\)`), 'it stopped at that step, not for another reason');
      if (cutAt === 'switched') {
        // As if the new one had run and written before the cut.
        await writeFile(join(w.home, 'settings.json'), JSON.stringify({ v: '0.3.2' }));
      }
      startEntry(w);
      assert.equal(await until(() => running(w), 'the previous one to run', 40_000), '0.3.1');
      assert.equal(await readFile(join(w.versions, 'current'), 'utf8'), '0.3.1\n');
      assert.equal(await readPending(w.versions), null);
      assert.equal((await settings(w)).found, '0.3.1', restores ? 'the data written by the new one was put back' : 'the data as it was');
      if (restores) assert.deepEqual(await readFailed(w.versions), ['0.3.2']);
      else assert.deepEqual(await readFailed(w.versions), []);
    } catch (e) { console.log('UPDATE.LOG', await readFile(join(w.home, 'update.log'), 'utf8').catch(() => '-'), 'START.LOG', await readFile(w.log, 'utf8').catch(() => '-')); throw e; } finally { await stopAll(w); await w.cleanup(); }
  });
}

test('under launchd: the helper starts nothing itself, launchd starts the new version (kickstart)', { skip }, async () => {
  const w = await world();
  try {
    const calls = join(w.root, 'launchctl.calls');
    const launchctl = join(w.root, 'launchctl');
    // A stand-in launchctl: it writes what it was asked and starts the job (the app's entry).
    await writeFile(launchctl, `#!/bin/sh\necho "$@" >> "${calls}"\n"${w.entry}" start >/dev/null 2>&1 &\n`);
    await chmod(launchctl, 0o755);
    startEntry(w);
    assert.equal(await until(() => running(w)), '0.3.1');
    const old = (await readLock(w.home))!.pid;
    await handOver(w, plan(w, old, { supervised: true, launchctl, launchdTarget: STANDIN_TARGET, supervisorMs: STANDIN_LAUNCHD_MS }));
    assert.equal(await until(async () => ((await running(w)) === '0.3.2' ? '0.3.2' : null)), '0.3.2');
    await until(async () => (await readFile(join(w.versions, 'pending')).catch(() => null)) === null ? true : null);
    assert.match(await readFile(calls, 'utf8'), /^kickstart gui\/0\/test\.battuta\.not-a-real-agent$/m);
  } catch (e) { console.log('UPDATE.LOG', await readFile(join(w.home, 'update.log'), 'utf8').catch(() => '-'), 'START.LOG', await readFile(w.log, 'utf8').catch(() => '-')); throw e; } finally { await stopAll(w); await w.cleanup(); }
});

test('while the helper copies, a start from the icon or the command line waits instead of starting', { skip }, async () => {
  const w = await world();
  try {
    startEntry(w);
    assert.equal(await until(() => running(w)), '0.3.1');
    const old = (await readLock(w.home))!.pid;
    // The old Battuta does not stop yet: the helper sits in «copying» with its beat.
    const helper = await launchSwitchHelper(plan(w, old), { env: w.env });
    if (helper.ok) live.add(helper.pid);
    await until(async () => ((await readPending(w.versions))?.step === 'copying' ? true : null));
    const early = track(spawn(w.entry, ['start'], { env: w.env, stdio: ['ignore', 'pipe', 'pipe'] }));
    let out = '';
    early.stdout!.on('data', (d: Buffer) => { out += d.toString(); });
    await sleep(1200);
    assert.equal(out, '', 'nothing started during the copy');
    process.kill(old, 'SIGTERM');
    await until(async () => ((await running(w)) === '0.3.2' ? true : null));
  } catch (e) { console.log('UPDATE.LOG', await readFile(join(w.home, 'update.log'), 'utf8').catch(() => '-'), 'START.LOG', await readFile(w.log, 'utf8').catch(() => '-')); throw e; } finally { await stopAll(w); await w.cleanup(); }
});

test('the previous version restores only with battuta.lock: with another Battuta answering, nothing is touched', { skip }, async () => {
  const w = await world();
  try {
    startEntry(w);
    assert.equal(await until(() => running(w)), '0.3.1');
    // A switch said to go back, with its backup, while a Battuta holds the lock and answers.
    const backup = backupDirOf(w.home, '0.3.1', '0.3.2');
    await mkdir(backup, { recursive: true });
    await writeFile(join(backup, 'settings.json'), JSON.stringify({ v: 'backup' }));
    await writeFile(join(w.versions, 'pending'), 'rolling-back 0.3.1 0.3.2 1\n');
    const second = track(spawn(w.entry, ['start'], { env: w.env, stdio: ['ignore', 'pipe', 'pipe'] }));
    let out = '';
    second.stdout!.on('data', (d: Buffer) => { out += d.toString(); });
    await exitWithin(second, 20_000);
    assert.match(out, /another Battuta answers/);
    assert.ok(await readPending(w.versions), 'pending is still there');
    assert.deepEqual(await readdir(backup), ['settings.json'], 'the backup is still there');
    assert.notEqual((await settings(w)).v, 'backup');
  } catch (e) { console.log('UPDATE.LOG', await readFile(join(w.home, 'update.log'), 'utf8').catch(() => '-'), 'START.LOG', await readFile(w.log, 'utf8').catch(() => '-')); throw e; } finally { await stopAll(w); await w.cleanup(); }
});

test('a helper that fails before the pointer moves never leaves Battuta stopped: the same version comes back', { skip }, async () => {
  const w = await world();
  try {
    // A store the backup cannot read: the copy fails.
    await writeFile(join(w.home, 'locked.json'), '{}');
    await chmod(join(w.home, 'locked.json'), 0o000);
    startEntry(w);
    assert.equal(await until(() => running(w)), '0.3.1');
    const old = (await readLock(w.home))!.pid;
    await handOver(w, plan(w, old));
    await until(async () => { const l = await readLock(w.home); return l && l.pid !== old && (await running(w)) === '0.3.1' ? true : null; }, 'the new start', 30_000);
    assert.equal(await readFile(join(w.versions, 'current'), 'utf8'), '0.3.1\n');
    assert.equal(await readPending(w.versions), null);
    const res = await until(async () => JSON.parse(await readFile(join(w.home, 'release-result.json'), 'utf8').catch(() => 'null')));
    assert.deepEqual([res.ok, res.reason], [false, 'interrupted']);
  } finally { await chmod(join(w.home, 'locked.json'), 0o600).catch(() => {}); await stopAll(w); await w.cleanup(); }
});

test('under launchd the helper starts nothing itself when launchd does', { skip }, async () => {
  const w = await world();
  try {
    const launchctl = join(w.root, 'launchctl');
    await writeFile(launchctl, `#!/bin/sh\n"${w.entry}" start >/dev/null 2>&1 &\n`);
    await chmod(launchctl, 0o755);
    startEntry(w);
    assert.equal(await until(() => running(w)), '0.3.1');
    const old = (await readLock(w.home))!.pid;
    // launchd's start is a whole new process: on a busy machine it takes longer than a second to
    // take the lock, and that wait is not what this test is about.
    await handOver(w, plan(w, old, { supervised: true, launchctl, launchdTarget: STANDIN_TARGET, supervisorMs: STANDIN_LAUNCHD_MS }));
    await until(async () => ((await running(w)) === '0.3.2' ? true : null));
    await until(async () => (await readFile(join(w.versions, 'pending')).catch(() => null)) === null ? true : null);
    assert.doesNotMatch(await readFile(join(w.home, 'update.log'), 'utf8'), / update started \d+/, 'the helper did not start the entry itself');
  } finally { await stopAll(w); await w.cleanup(); }
});

test('under launchd, if kickstart starts nothing, the helper starts the entry: Battuta is never left stopped', { skip }, async () => {
  const w = await world();
  try {
    const launchctl = join(w.root, 'launchctl');
    await writeFile(launchctl, '#!/bin/sh\nexit 0\n');
    await chmod(launchctl, 0o755);
    startEntry(w);
    assert.equal(await until(() => running(w)), '0.3.1');
    const old = (await readLock(w.home))!.pid;
    await handOver(w, plan(w, old, { supervised: true, launchctl, launchdTarget: STANDIN_TARGET }));
    assert.equal(await until(async () => ((await running(w)) === '0.3.2' ? '0.3.2' : null)), '0.3.2');
    assert.match(await readFile(join(w.home, 'update.log'), 'utf8'), /launchd started nothing: starting the entry/);
  } finally { await stopAll(w); await w.cleanup(); }
});
