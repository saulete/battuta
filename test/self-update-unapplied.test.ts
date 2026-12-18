import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inspect, startState, parkHead, unparkRef, headOf, switchToMain, fastForward, resetTo, runCommand, previousRef, savedBase, type StartState } from '../src/system/self-update.ts';
import { SelfUpdate, type SelfUpdateDeps } from '../src/core/self-update.ts';
import type { SelfUpdateResult, SelfUpdateWait } from '../src/shared/api.ts';
import { readBuildStamp, writeBuildStamp, stampOf } from '../src/system/build-stamp.ts';
import { makeFixture } from './self-update-fixture.ts';
import { tempDir } from './helpers.ts';

/**
 * The checkout moved on (a `git pull` by hand) while Battuta still runs the code it
 * started with, or hands out a page built from an older commit. Throwaway checkouts only.
 */
const P = 'battuta-a140-';
const needs = (t: { install: boolean; build: boolean; restart: boolean } | null | undefined) => t && { install: t.install, build: t.build, restart: t.restart };

test('build stamp: the commit the page was built from, dirty when its sources have changes, none outside a checkout', async () => {
  const f = await makeFixture(P);
  try {
    const dist = join(f.checkout, 'web', 'dist');
    assert.deepEqual(await writeBuildStamp(f.checkout, dist), { commit: f.head(), dirty: false, apps: [], left: [] });
    assert.deepEqual(await readBuildStamp(dist), { commit: f.head(), dirty: false, apps: [], left: [] });
    // A note in docs does not go into the page; a change in web does.
    await writeFile(join(f.checkout, 'docs', 'readme.md'), 'edited\n');
    assert.equal((await stampOf(f.checkout)).dirty, false);
    await writeFile(join(f.checkout, 'web', 'app.txt'), 'edited\n');
    assert.equal((await stampOf(f.checkout)).dirty, true);
    const { dir, cleanup } = await tempDir(P);
    try {
      assert.deepEqual(await stampOf(dir), { commit: null, dirty: false });
      assert.equal(await readBuildStamp(dir), null, 'no stamp: an older page');
    } finally { await cleanup(); }
  } finally { await f.cleanup(); }
});

test('startState: the commit Battuta started with, and only the uncommitted changes that run', async () => {
  const f = await makeFixture(P);
  try {
    const start = await startState(f.checkout);
    assert.deepEqual(start, { sha: f.head(), dirty: [] });
    assert.equal(f.git('for-each-ref', '--format=%(refname)', 'refs/battuta/previous/'), '', 'starting writes no ref: a test does not touch the real repository');
    await writeFile(join(f.checkout, 'docs', 'readme.md'), 'edited\n');
    assert.deepEqual((await startState(f.checkout)).dirty, [], 'a note does not change what runs');
    await writeFile(join(f.checkout, 'src', 'version.txt'), 'edited\n');
    assert.deepEqual((await startState(f.checkout)).dirty, ['src/version.txt']);
    // A folder inside a repo is not a checkout: nothing of the repo around it is read.
    assert.deepEqual(await startState(join(f.checkout, 'web')), { sha: null, dirty: [] });
    // git that does not answer in time does not hold Battuta's start: not known. The runner says
    // so itself (as execFile does when its timeout fires); a 1 ms wait raced with git on Linux.
    const silent = async (_cwd: string, _args: string[], ms?: number) => ({ ok: false, out: '', err: `timeout ${ms}` });
    assert.deepEqual(await startState(f.checkout, 1234, silent), { sha: null, dirty: [] });
  } finally { await f.cleanup(); }
});

test('the return point is per worktree: two checkouts never share the ref', async () => {
  const f = await makeFixture(P);
  try {
    const wt = join(f.dir, 'worktree');
    f.git('worktree', 'add', '-q', '--detach', wt, 'HEAD');
    const one = await previousRef(f.checkout);
    const two = await previousRef(wt);
    assert.notEqual(one, two);
    assert.match(one, /^refs\/battuta\/previous\/[0-9a-f]{16}$/);
    assert.match(two, /^refs\/battuta\/previous\/[0-9a-f]{16}$/);
  } finally { await f.cleanup(); }
});

test('pulled by hand without restarting: «sin aplicar», with what applying takes; nothing moved, nothing to do', async () => {
  const f = await makeFixture(P);
  try {
    const start = await startState(f.checkout);
    let v = await inspect(f.checkout, true, start);
    assert.equal(v.target, null);
    assert.equal(v.running?.sha, start.sha);

    // Only documents: nothing to apply and no notice.
    await f.push({ 'docs/readme.md': 'more notes\n' }, 'Docs');
    f.pull();
    v = await inspect(f.checkout, true, start);
    assert.equal(v.refusal, null);
    assert.equal(v.target, null, 'docs only: no notice');

    // The page changed and was not rebuilt.
    await f.push({ 'web/app.txt': 'page v2\n' }, 'Web: new page');
    f.pull();
    v = await inspect(f.checkout, true, start);
    assert.equal(v.target?.sha, f.head());
    assert.deepEqual({ behind: v.target?.behind, commits: v.target?.commits, unapplied: v.target?.unapplied }, { behind: 0, commits: [], unapplied: 2 });
    assert.deepEqual(v.target?.unappliedCommits.map((c) => c.subject), ['Web: new page', 'Docs']);
    assert.deepEqual(needs(v.target), { install: false, build: true, restart: false });
    // Rebuilt by hand: nothing left.
    f.build();
    assert.equal((await inspect(f.checkout, false, start)).target, null);

    // The server changed: the process still runs the old code, even with the page rebuilt.
    await f.push({ 'src/version.txt': 'v2\n' }, 'Server: v2');
    f.pull();
    f.build();
    v = await inspect(f.checkout, false, start);
    assert.equal(v.running?.sha, start.sha);
    assert.equal(v.head?.sha, f.head());
    assert.deepEqual(needs(v.target), { install: false, build: true, restart: true });
    assert.equal(v.target?.unapplied, 3);

    // The dependencies changed: npm ci too.
    await f.push({ 'package-lock.json': '{ "lockfileVersion": 3, "v": 2 }\n' }, 'Deps');
    f.pull();
    assert.deepEqual(needs((await inspect(f.checkout, false, start)).target), { install: true, build: true, restart: true });
  } finally { await f.cleanup(); }
});

test('restarted without rebuilding the page: only the page, with the commits since it was built', async () => {
  const f = await makeFixture(P);
  try {
    await f.push({ 'web/app.txt': 'page v2\n' }, 'Web: new page');
    await f.push({ 'src/version.txt': 'v2\n' }, 'Server: v2');
    f.pull();
    // Battuta started on the new commit, but web/dist is still the one of the first.
    const start = await startState(f.checkout);
    const v = await inspect(f.checkout, false, start);
    assert.deepEqual(needs(v.target), { install: false, build: true, restart: false });
    assert.deepEqual(v.target?.unappliedCommits.map((c) => c.subject), ['Server: v2', 'Web: new page']);
    // A stamp of a commit the checkout does not have, or of a page built with changes: rebuild.
    await writeFile(join(f.checkout, 'web', 'dist', 'build.stamp'), JSON.stringify({ commit: 'f'.repeat(40), dirty: false }));
    assert.deepEqual(needs((await inspect(f.checkout, false, start)).target), { install: false, build: true, restart: false });
    await writeFile(join(f.checkout, 'web', 'dist', 'build.stamp'), JSON.stringify({ commit: f.head(), dirty: true }));
    assert.equal((await inspect(f.checkout, false, start)).target?.build, true);
    await writeFile(join(f.checkout, 'web', 'dist', 'build.stamp'), JSON.stringify({ commit: f.head(), dirty: false }));
    assert.equal((await inspect(f.checkout, false, start)).target, null);
  } finally { await f.cleanup(); }
});

test('no stamp (an older page): taken as built with the code that started', async () => {
  const f = await makeFixture(P);
  try {
    const { rm } = await import('node:fs/promises');
    await rm(join(f.checkout, 'web', 'dist', 'build.stamp'));
    const start = await startState(f.checkout);
    assert.equal((await inspect(f.checkout, false, start)).target, null);
    await f.push({ 'web/app.txt': 'page v2\n' }, 'Web');
    f.pull();
    assert.deepEqual(needs((await inspect(f.checkout, false, start)).target), { install: false, build: true, restart: false });
  } finally { await f.cleanup(); }
});

test('the checkout is ahead of Battuta and main is ahead of the checkout: one «Actualizar» for both', async () => {
  const f = await makeFixture(P);
  try {
    const start = await startState(f.checkout);
    await f.push({ 'src/version.txt': 'v2\n' }, 'Server: v2');
    f.pull();
    const tip = await f.push({ 'web/app.txt': 'page v2\n' }, 'Web: new page');
    const v = await inspect(f.checkout, true, start);
    assert.equal(v.refusal, null);
    assert.equal(v.target?.sha, tip);
    assert.equal(v.target?.behind, 1);
    assert.deepEqual(v.target?.commits.map((c) => c.subject), ['Web: new page']);
    assert.equal(v.target?.unapplied, 1);
    assert.deepEqual(v.target?.unappliedCommits.map((c) => c.subject), ['Server: v2']);
    // What it takes counts from the commit Battuta runs, not from the checkout.
    assert.deepEqual(needs(v.target), { install: false, build: true, restart: true });
    assert.equal(v.local, false);
  } finally { await f.cleanup(); }
});

test('a local commit on main that the running Battuta does not use: it can be applied, and the facts say it is local', async () => {
  const f = await makeFixture(P);
  try {
    const start = await startState(f.checkout);
    const mine = await f.commit({ 'src/version.txt': 'mine\n' }, 'Local server change');
    const v = await inspect(f.checkout, true, start);
    assert.equal(v.refusal, null);
    assert.equal(v.target?.sha, mine);
    assert.equal(v.target?.restart, true);
    assert.equal(v.local, true, 'not in the origin: going back must keep it');
  } finally { await f.cleanup(); }
});

test('refused: Battuta started with uncommitted changes; a commit main dropped is kept for the way back', async () => {
  const f = await makeFixture(P);
  try {
    // Started with an edit in src that was committed afterwards: what runs is no commit.
    await writeFile(join(f.checkout, 'src', 'version.txt'), 'edited\n');
    let start = await startState(f.checkout);
    await f.commit({ 'src/version.txt': 'edited\n' }, 'The edit, committed');
    let v = await inspect(f.checkout, true, start);
    assert.equal(v.refusal, 'started-dirty');
    assert.match(v.detail ?? '', /src\/version\.txt/);
    // Still dirty now: that reason comes first.
    await writeFile(join(f.checkout, 'src', 'version.txt'), 'again\n');
    assert.equal((await inspect(f.checkout, false, start)).refusal, 'dirty');
    f.git('checkout', '--', 'src/version.txt');

    // Started on a commit main dropped (a reset or an amend): its own ref keeps it, so the update goes on.
    start = await startState(f.checkout);
    assert.equal(f.git('for-each-ref', '--format=%(refname)', 'refs/battuta/previous/'), '', 'starting writes no ref');
    f.git('reset', '-q', '--hard', 'HEAD~1');
    const tip = await f.push({ 'src/version.txt': 'v2\n' }, 'Server: v2');
    v = await inspect(f.checkout, true, start);
    assert.equal(f.git('rev-parse', await previousRef(f.checkout)), start.sha, 'the check keeps the running commit');
    assert.equal(v.refusal, null);
    assert.equal(v.running?.sha, start.sha);
    assert.equal(v.target?.sha, tip);
    // What main has is still shown, next to what runs.
    assert.equal(v.target?.behind, 1);
    assert.equal(v.target?.unapplied, 0);
    // Not read at start (git did not answer in time): not known, which is not «gone».
    const unknown = await inspect(f.checkout, false, { sha: null, dirty: [] });
    assert.deepEqual({ refusal: unknown.refusal, detail: unknown.detail, running: unknown.running }, { refusal: 'started-unknown', detail: '', running: null });
    // A commit git no longer has at all is still refused, with its own reason.
    const gone = await inspect(f.checkout, false, { sha: 'a'.repeat(40), dirty: [] });
    assert.deepEqual({ refusal: gone.refusal, detail: gone.detail, running: gone.running }, { refusal: 'started-gone', detail: 'aaaaaaa', running: null });
  } finally { await f.cleanup(); }
});

test('history rewritten while Battuta runs: the update goes and the way back works', async () => {
  const f = await makeFixture(P);
  try {
    await f.push({ 'docs/old.md': 'old\n' }, 'Old tip');
    f.pull();
    const start = await startState(f.checkout);
    const from = start.sha!;
    // Rewritten while Battuta runs: a force-push drops the commit it runs from every branch.
    const rewritten = await f.rewrite({ 'src/version.txt': 'v2\n' }, 'Rewritten history');
    f.git('fetch', '--quiet', 'origin');
    f.git('reset', '--quiet', '--hard', 'origin/main');
    // The check before updating keeps the commit that runs on its own ref, per worktree.
    const v = await inspect(f.checkout, true, start);
    assert.equal(v.refusal, null);
    assert.equal(v.running?.sha, from);
    assert.equal(v.target?.sha, rewritten);
    // The checkout is equal to the origin; what will run is the rewritten commit, and the page says so.
    assert.deepEqual({ behind: v.target?.behind, unapplied: v.target?.unapplied, restart: v.target?.restart }, { behind: 0, unapplied: 1, restart: true });
    assert.deepEqual(v.target?.unappliedCommits.map((c) => c.sha), [rewritten], 'the list shows the commit that will run');
    const ref = await previousRef(f.checkout);
    assert.equal(f.git('rev-parse', ref), from);
    f.git('reflog', 'expire', '--expire=now', '--all');
    f.git('gc', '--prune=now');
    assert.equal(f.head(), rewritten);
    // The local ref is what keeps the commit alive; without it, gc would have taken it.
    f.git('cat-file', '-e', from);

    let builds = 0;
    const w = realUpdate(f, start, {
      build: async () => {
        builds++;
        return builds === 1 ? { ok: false, detail: 'build broke' } : runCommand(f.checkout, [process.execPath, 'scripts/build.mjs']);
      },
    });
    assert.equal(await w.su.apply(rewritten), 'ok');
    await until(() => w.result() !== null);
    assert.equal(f.head(), from, 'the rollback lands on the commit that ran');
    assert.equal(f.git('rev-parse', 'main'), rewritten, 'main stays on the rewritten history');
    assert.equal(f.git('rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD', 'the way back is detached, not a branch move');
    assert.equal(w.result()?.rolledBack, true);
    assert.equal(w.result()?.detached, true, 'the result tells the page to detach');
    assert.equal(f.git('rev-parse', ref), from);
    const after = await inspect(f.checkout, false, start);
    assert.equal(after.refusal, 'branch');
    assert.equal(after.switchTo?.main, 'main', '«Volver a main» is offered');
    assert.notEqual(after.refusal, 'diverged');
  } finally { await f.cleanup(); }
});

test('a rewritten history shows what will run, and the recipe of saved commits starts after it', async () => {
  const f = await makeFixture(P);
  try {
    await f.push({ 'docs/old.md': 'old\n' }, 'Old tip');
    f.pull();
    const start = await startState(f.checkout);
    const from = start.sha!;
    const rewritten = await f.rewrite({ 'src/version.txt': 'v2\n' }, 'Rewritten history');
    f.git('fetch', '--quiet', 'origin');
    f.git('reset', '--quiet', '--hard', 'origin/main');
    const local = await f.commit({ 'docs/local.md': 'mine\n' }, 'Local work on the rewritten main');
    const v = await inspect(f.checkout, false, start);
    assert.equal(v.refusal, null);
    assert.deepEqual({ running: v.running?.sha, head: v.head?.sha, target: v.target?.sha, unapplied: v.target?.unapplied }, { running: from, head: local, target: local, unapplied: 2 });
    assert.deepEqual(v.target?.unappliedCommits.map((c) => c.sha), [local, rewritten], 'the rewritten commit and the local one');

    let builds = 0;
    const w = realUpdate(f, start, {
      build: async () => (++builds === 1 ? { ok: false, detail: 'build broke' } : runCommand(f.checkout, [process.execPath, 'scripts/build.mjs'])),
    });
    assert.equal(await w.su.apply(local), 'ok');
    await until(() => w.result() !== null);
    const r = w.result()!;
    assert.equal(r.rolledBack, true);
    assert.equal(r.detached, true);
    assert.equal(f.git('rev-parse', 'main'), local, 'main keeps the folder’s history');
    assert.equal(f.git('rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD', 'the old version runs detached');
    const ref = r.saved![0]!;
    assert.match(r.detail, new RegExp(`git cherry-pick ${rewritten.slice(0, 7)}\\.\\.${ref}`), 'the recipe starts after the rewritten history');
    const [saved] = (await inspect(f.checkout, false, start)).saved;
    assert.equal(saved?.base, rewritten);
  } finally { await f.cleanup(); }
});

test('unparkRef drops a parked ref only while it still points at the commit, and only refs Battuta parks', async () => {
  const f = await makeFixture(P);
  try {
    const base = f.head();
    const ref = (await parkHead(f.checkout, base))!;
    assert.equal(await unparkRef(f.checkout, ref, 'f'.repeat(40)), false, 'it moved: kept');
    assert.equal(f.git('rev-parse', ref), base);
    assert.equal(await unparkRef(f.checkout, 'refs/heads/main', base), false);
    assert.equal(await unparkRef(f.checkout, `${ref}/../../../heads/main`, base), false);
    assert.equal(await unparkRef(f.checkout, ref, base), true);
    assert.deepEqual((await inspect(f.checkout, false)).saved, []);
    assert.equal(f.head(), base);
  } finally { await f.cleanup(); }
});

test('the page build writes its stamp (scripts/web-build.ts)', async () => {
  const src = await readFile(new URL('../scripts/web-build.ts', import.meta.url), 'utf8');
  assert.match(src, /writeBuildStamp\(root, outdir, /);
});

/** The real decisions over a real throwaway checkout: only the restart and «busy» are played. */
function realUpdate(f: Awaited<ReturnType<typeof makeFixture>>, start: StartState, over: Partial<SelfUpdateDeps> = {}) {
  let busy: SelfUpdateWait[] = [];
  let result: SelfUpdateResult | null = null;
  const su = new SelfUpdate({
    enabled: true,
    inspect: (fetch) => inspect(f.checkout, fetch, start),
    head: () => headOf(f.checkout),
    switchToMain: (main) => switchToMain(f.checkout, main),
    park: (b) => parkHead(f.checkout, b),
    savedBase: (from, ref) => savedBase(f.checkout, from, ref),
    unpark: (r, sha) => unparkRef(f.checkout, r, sha),
    fastForward: (sha) => fastForward(f.checkout, sha),
    resetTo: (sha) => resetTo(f.checkout, sha),
    install: () => runCommand(f.checkout, [process.execPath, 'scripts/install.mjs']),
    build: () => runCommand(f.checkout, [process.execPath, 'scripts/build.mjs']),
    handOver: async () => ({ ok: true, detail: '' }),
    relaunch: async () => ({ ok: true, detail: '' }),
    readResult: async () => result,
    writeResult: async (r) => { result = r; },
    pageCommit: async () => null,
    pageBuilt: async () => {},
    waitingFor: () => busy,
    publish: () => {},
    pollMs: 20,
    ...over,
  });
  return { su, setBusy: (b: SelfUpdateWait[]) => { busy = b; }, result: () => result };
}
const until = async (ok: () => boolean | Promise<boolean>, ms = 15_000) => { const end = Date.now() + ms; while (!(await ok())) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 20)); } };
const working: SelfUpdateWait = { kind: 'working', id: 's1', name: 'Arreglar el login', n: 1 };

test('the recipe for saved commits is worked out now: local + new dependencies + something starting mid-apply + a session commit after the retry went forward', async () => {
  const f = await makeFixture(P);
  try {
    const start = await startState(f.checkout);
    const from = start.sha!;
    // A local commit that Battuta does not run yet, with new dependencies.
    const to = await f.commit({ 'src/version.txt': 'local\n', 'package-lock.json': '{ "lockfileVersion": 3, "v": 9 }\n' }, 'Local server change');
    let installs = 0;
    let builds = 0;
    let session = '';
    const w = realUpdate(f, start, {
      // Something starts while it installs, the first time.
      install: async () => { installs++; if (installs === 1) w.setBusy([working]); return runCommand(f.checkout, [process.execPath, 'scripts/install.mjs']); },
      // On the retry, after going forward to `to` again, a session commits on main and the build fails.
      build: async () => {
        builds++;
        if (builds === 3) { session = await f.commit({ 'docs/session.md': 'work\n' }, 'A session commits on main'); return { ok: false, detail: 'build broke' }; }
        return runCommand(f.checkout, [process.execPath, 'scripts/build.mjs']);
      },
    });
    assert.equal(await w.su.apply(to), 'ok');
    await until(() => w.su.view().phase === 'waiting');
    assert.equal(f.head(), from, 'went back to wait');
    w.setBusy([]);
    await until(() => w.result() !== null);
    const r = w.result()!;
    assert.deepEqual({ reason: r.reason, rolledBack: r.rolledBack }, { reason: 'build-failed', rolledBack: true });
    assert.equal(f.head(), from);
    // One ref left (the one parked for the wait went when it went forward), on the session's commit.
    const saved = (await inspect(f.checkout, false, start)).saved;
    assert.equal(saved.length, 1);
    assert.equal(f.git('rev-parse', saved[0]!.ref), session);
    assert.equal(saved[0]!.base, from);
    // The recipe the page shows brings back both, the local commit and the session's, and nothing else.
    f.git('cherry-pick', `${saved[0]!.base}..${saved[0]!.ref}`);
    assert.equal(f.git('rev-list', '--count', `${from}..HEAD`), '2');
    assert.equal(await readFile(join(f.checkout, 'src', 'version.txt'), 'utf8'), 'local\n');
    assert.equal(await readFile(join(f.checkout, 'docs', 'session.md'), 'utf8'), 'work\n');
  } finally { await f.cleanup(); }
});

test('the recipe for saved commits after an update from the origin rolled back: only the session commit, never a copy of the origin’s', async () => {
  const f = await makeFixture(P);
  try {
    const start = await startState(f.checkout);
    const from = start.sha!;
    const to = await f.push({ 'src/version.txt': 'v2\n' }, 'Server: v2');
    let builds = 0;
    const w = realUpdate(f, start, {
      build: async () => {
        builds++;
        if (builds === 1) { await f.commit({ 'docs/session.md': 'work\n' }, 'A session commits on main'); return { ok: false, detail: 'build broke' }; }
        return runCommand(f.checkout, [process.execPath, 'scripts/build.mjs']);
      },
    });
    await w.su.check(true);
    assert.equal(await w.su.apply(to), 'ok');
    await until(() => w.result() !== null);
    assert.equal(f.head(), from);
    const [s] = (await inspect(f.checkout, true, start)).saved;
    // Where the ref meets the origin is newer than where it meets main: the update's commit.
    assert.equal(s!.base, to);
    f.git('cherry-pick', `${s!.base}..${s!.ref}`);
    assert.equal(f.git('rev-list', '--count', `${from}..HEAD`), '1');
    assert.equal(await readFile(join(f.checkout, 'docs', 'session.md'), 'utf8'), 'work\n');
  } finally { await f.cleanup(); }
});

test('a ref parked for a wait that could not be dropped after going forward again: its recipe brings nothing (its commits are in main)', async () => {
  const f = await makeFixture(P);
  try {
    const start = await startState(f.checkout);
    const from = start.sha!;
    const to = await f.commit({ 'src/version.txt': 'local\n', 'package-lock.json': '{ "lockfileVersion": 3, "v": 9 }\n' }, 'Local server change');
    let installs = 0;
    const w = realUpdate(f, start, {
      install: async () => { installs++; if (installs === 1) w.setBusy([working]); return runCommand(f.checkout, [process.execPath, 'scripts/install.mjs']); },
      unpark: async () => false,
    });
    await w.su.apply(to);
    await until(() => w.su.view().phase === 'waiting');
    w.setBusy([]);
    await until(() => w.su.view().phase === 'restarting');
    assert.equal(f.head(), to);
    const [s] = (await inspect(f.checkout, false, start)).saved;
    // Named after the commit Battuta ran, but worked out now: from `to`, nothing to bring back.
    assert.match(s!.ref, new RegExp(`-${from.slice(0, 7)}$`));
    assert.equal(s!.base, to);
    assert.equal(f.git('rev-list', '--count', `${s!.base}..${s!.ref}`), '0');
  } finally { await f.cleanup(); }
});
