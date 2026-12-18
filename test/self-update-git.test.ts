import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { classify, inspect, switchToMain, fastForward, resetTo, parkHead } from '../src/system/self-update.ts';
import { makeFixture } from './self-update-fixture.ts';
import { tempDir } from './helpers.ts';

test('resetTo outside the branch says it detached, and leaves main on the new history', async () => {
  const f = await makeFixture();
  try {
    const tip = f.head();
    const old = await f.push({ 'src/version.txt': 'v2\n' }, 'Old tip');
    await f.pull();
    // A rewrite of main drops `old`; the checkout follows the new history.
    const rewritten = await f.rewrite({ 'src/version.txt': 'v3\n' }, 'Rewritten history');
    f.git('fetch', '--quiet', 'origin');
    f.git('reset', '--quiet', '--hard', 'origin/main');
    assert.equal(f.head(), rewritten);
    const out = await resetTo(f.checkout, old);
    assert.equal(out.ok, true);
    assert.equal(out.detached, true, 'the way back is detached, for the page to offer the same command by hand');
    assert.equal(f.head(), old);
    assert.equal(f.git('rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD');
    assert.equal(f.git('rev-parse', 'main'), rewritten, 'main stays on the new history');
    // A commit on the branch still goes back with reset --keep, not detached.
    f.git('switch', '--quiet', 'main');
    const onBranch = await resetTo(f.checkout, tip);
    assert.equal(onBranch.ok, true);
    assert.notEqual(onBranch.detached, true);
  } finally { await f.cleanup(); }
});

test('classify: what each kind of change needs', () => {
  assert.deepEqual(classify(['docs/a.md', 'test/x.test.ts']), { install: false, build: false, restart: false });
  assert.deepEqual(classify(['web/src/app.tsx', 'web/styles/a.css']), { install: false, build: true, restart: false });
  assert.deepEqual(classify(['scripts/build-web.ts']), { install: false, build: true, restart: false });
  // The page uses src/shared too, so a server change also rebuilds it.
  assert.deepEqual(classify(['src/wiring.ts']), { install: false, build: true, restart: true });
  assert.deepEqual(classify(['package-lock.json']), { install: true, build: true, restart: true });
  assert.deepEqual(classify(['package.json']), { install: true, build: true, restart: true });
});

test('inspect: up to date, then each kind of change from the origin', async () => {
  const f = await makeFixture();
  try {
    let v = await inspect(f.checkout, true);
    assert.equal(v.refusal, null);
    assert.equal(v.branch, 'main');
    assert.equal(v.head?.sha, f.head());
    assert.equal(v.head?.subject, 'first');
    assert.equal(v.target, null);

    await f.push({ 'web/app.txt': 'page v2\n' }, 'Web: new page');
    // Without fetching, the checkout does not know yet.
    assert.equal((await inspect(f.checkout, false)).target, null);
    v = await inspect(f.checkout, true);
    assert.equal(v.refusal, null);
    assert.equal(v.target?.behind, 1);
    assert.deepEqual(v.target?.commits.map((c) => c.subject), ['Web: new page']);
    assert.deepEqual({ install: v.target?.install, build: v.target?.build, restart: v.target?.restart }, { install: false, build: true, restart: false });

    await f.push({ 'src/version.txt': 'v2\n' }, 'Server: v2');
    v = await inspect(f.checkout, true);
    assert.equal(v.target?.behind, 2);
    assert.deepEqual(v.target?.commits.map((c) => c.subject), ['Server: v2', 'Web: new page']);
    assert.equal(v.target?.restart, true);
    assert.equal(v.target?.install, false);

    await f.push({ 'package-lock.json': '{ "lockfileVersion": 3, "v": 2 }\n' }, 'Deps');
    v = await inspect(f.checkout, true);
    assert.equal(v.target?.install, true);
    assert.equal(v.target?.sha, f.git('rev-parse', 'origin/main'));
  } finally { await f.cleanup(); }
});

test('inspect: refusals with their reason', async () => {
  const f = await makeFixture();
  try {
    await f.push({ 'src/version.txt': 'v2\n' }, 'Server: v2');
    // Uncommitted changes in a tracked file: it still says what is new, and why it cannot update.
    await writeFile(join(f.checkout, 'web', 'app.txt'), 'edited by hand\n');
    let v = await inspect(f.checkout, true);
    assert.equal(v.refusal, 'dirty');
    assert.match(v.detail ?? '', /web\/app\.txt/);
    assert.equal(v.target?.behind, 1);
    f.git('checkout', '--', 'web/app.txt');
    // A new untracked file does not block a fast-forward.
    await writeFile(join(f.checkout, 'notes.txt'), 'mine\n');
    assert.equal((await inspect(f.checkout, true)).refusal, null);

    // Another branch.
    f.git('switch', '-q', '-c', 'feature');
    v = await inspect(f.checkout, true);
    assert.equal(v.refusal, 'branch');
    assert.equal(v.branch, 'feature');
    f.git('switch', '-q', 'main');

    // Diverged: a local commit that is not in the origin, and the origin moved on.
    await writeFile(join(f.checkout, 'docs', 'local.md'), 'local\n');
    f.git('add', 'docs/local.md');
    f.git('commit', '-q', '-m', 'local');
    v = await inspect(f.checkout, true);
    assert.equal(v.refusal, 'diverged');
    f.git('reset', '-q', '--hard', 'HEAD~1');

    // No network (the origin cannot be reached).
    f.git('remote', 'set-url', 'origin', join(f.dir, 'gone.git'));
    v = await inspect(f.checkout, true);
    assert.equal(v.refusal, 'offline');
    // What the last fetch brought is still shown, next to the refusal.
    assert.equal(v.target?.behind, 1);
    assert.deepEqual(v.target?.commits.map((c) => c.subject), ['Server: v2']);
    // Offline is the last reason: uncommitted changes still say so first.
    await writeFile(join(f.checkout, 'web', 'app.txt'), 'edited by hand\n');
    assert.equal((await inspect(f.checkout, true)).refusal, 'dirty');
    f.git('checkout', '--', 'web/app.txt');
    // Without network the forward is local: the update the last fetch brought can be applied.
    assert.equal((await inspect(f.checkout, false)).refusal, null);
    f.git('remote', 'set-url', 'origin', f.origin);

    // main without an upstream.
    f.git('branch', '--unset-upstream');
    assert.equal((await inspect(f.checkout, true)).refusal, 'no-upstream');
  } finally { await f.cleanup(); }
});

test('inspect: not a git checkout, or a folder inside another repo', async () => {
  const { dir, cleanup } = await tempDir('battuta-a4-');
  try {
    assert.equal((await inspect(dir, true)).refusal, 'not-git');
    const f = await makeFixture();
    try {
      const inner = join(f.checkout, 'web');
      await mkdir(inner, { recursive: true });
      // Battuta copied inside some other repo is not that repo's checkout.
      assert.equal((await inspect(inner, true)).refusal, 'not-git');
    } finally { await f.cleanup(); }
  } finally { await cleanup(); }
});

test('«Volver a main»: only the branch; merged says whether its work is already in main', async () => {
  const f = await makeFixture();
  try {
    f.git('switch', '-q', '-c', 'docs/x');
    let v = await inspect(f.checkout, false);
    assert.equal(v.refusal, 'branch');
    assert.equal(v.branch, 'docs/x');
    assert.deepEqual(v.switchTo, { branch: 'docs/x', main: 'main', merged: true, dirty: [] });
    assert.equal((await switchToMain(f.checkout, 'main')).ok, true);
    assert.equal(f.git('branch', '--show-current'), 'main');

    // A commit only on the branch: the button is still offered, but it says it is not merged.
    f.git('switch', '-q', 'docs/x');
    await writeFile(join(f.checkout, 'docs', 'only-here.md'), 'x\n');
    f.git('add', 'docs/only-here.md');
    f.git('commit', '-q', '-m', 'only here');
    const only = f.git('rev-parse', 'HEAD');
    v = await inspect(f.checkout, false);
    assert.deepEqual(v.switchTo, { branch: 'docs/x', main: 'main', merged: false, dirty: [] });
    // It still switches; the commit stays in its branch and does not reach main.
    assert.equal((await switchToMain(f.checkout, 'main')).ok, true);
    assert.equal(f.git('branch', '--show-current'), 'main');
    assert.equal(f.git('rev-parse', 'docs/x'), only);
    assert.notEqual(f.git('rev-parse', 'main'), only);

    // Tracked changes: the page says which files keep it from being offered.
    f.git('switch', '-q', 'docs/x');
    await writeFile(join(f.checkout, 'web', 'app.txt'), 'edited by hand\n');
    v = await inspect(f.checkout, false);
    assert.deepEqual(v.switchTo?.dirty, ['web/app.txt']);
  } finally { await f.cleanup(); }
});

test('fastForward to the sha that was shown, and resetTo goes back', async () => {
  const f = await makeFixture();
  try {
    const before = f.head();
    const shown = await f.push({ 'src/version.txt': 'v2\n' }, 'v2');
    await f.push({ 'src/version.txt': 'v3\n' }, 'v3');
    await inspect(f.checkout, true);
    assert.equal((await fastForward(f.checkout, shown)).ok, true);
    assert.equal(f.head(), shown);
    // Untracked files survive going back.
    await writeFile(join(f.checkout, 'notes.txt'), 'mine\n');
    const back = await resetTo(f.checkout, before);
    assert.equal(back.ok, true);
    assert.notEqual(back.detached, true, 'the commit is on the branch: reset --keep, not detached');
    assert.equal(f.head(), before);
    assert.equal(f.git('status', '--porcelain'), '?? notes.txt');
    assert.equal((await fastForward(f.checkout, '--upload-pack=x')).ok, false);
    // Parking HEAD before going back keeps it on its own ref, which inspect lists with its base.
    assert.equal((await fastForward(f.checkout, shown)).ok, true);
    const ref = await parkHead(f.checkout, shown);
    assert.match(ref ?? '', /^refs\/battuta\/saved\/\d{8}T\d{6}-[0-9a-f]{7}$/);
    assert.equal(f.git('rev-parse', ref!), shown);
    // Already all in main: the recipe starts at the ref itself and brings nothing.
    assert.deepEqual((await inspect(f.checkout, false)).saved, [{ ref, base: shown }]);
    assert.equal(await parkHead(f.checkout, '--bad'), null);
  } finally { await f.cleanup(); }
});
