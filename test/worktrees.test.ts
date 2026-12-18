import { gitIn } from '../src/system/git-ops.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, stat, realpath, rm, readFile } from 'node:fs/promises';

const rmFile = (path: string, dir = false) => rm(path, { force: true, recursive: dir });
const readText = (path: string) => readFile(path, 'utf8');
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import * as wt from '../src/system/worktrees.ts';
import { hasLsof, tempDir } from './helpers.ts';
import { UNTIL_MS } from './until.ts';

/** These tests are about merging and the sweep: their repositories are trusted, unless a test says otherwise. */
const trustAll = async () => true;

/** The worktree was used: its branch moved once, into main, so it is clean and merged but not untouched. */
function usedAndMerged(repo: string, p: string) {
  execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'work'], { cwd: p });
  const branch = execFileSync('git', ['branch', '--show-current'], { cwd: p }).toString().trim();
  execFileSync('git', ['merge', '-q', '--ff-only', branch], { cwd: repo });
}

const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', ...a], { cwd }).toString();

async function repoWithRemote() {
  const t = await tempDir();
  const dir = await realpath(t.dir);
  const remote = join(dir, 'remote.git');
  const repo = join(dir, 'repo');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  execFileSync('git', ['clone', '-q', remote, repo]);
  // A merge makes a commit: CI machines have no git identity of their own.
  git(repo, 'config', 'user.email', 't@e.st');
  git(repo, 'config', 'user.name', 't');
  await writeFile(join(repo, 'a.txt'), 'uno\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  const add = (name: string) => { const p = join(repo, '.claude', 'worktrees', name); git(repo, 'worktree', 'add', '-q', '-b', `worktree-${name}`, p); return p; };
  return { ...t, dir, repo, remote, add };
}

test('list, clean, merged (also through rebase and squash), not merged', async () => {
  const f = await repoWithRemote();
  try {
    const merged = f.add('merged');
    await writeFile(join(merged, 'b.txt'), 'b\n');
    git(merged, 'add', '-A'); git(merged, 'commit', '-q', '-m', 'b');
    git(f.repo, 'merge', '-q', '--ff-only', 'worktree-merged'); git(f.repo, 'push', '-q');

    const pending = f.add('pending');
    await writeFile(join(pending, 'c.txt'), 'c\n');
    git(pending, 'add', '-A'); git(pending, 'commit', '-q', '-m', 'c');

    const dirty = f.add('dirty');
    await writeFile(join(dirty, 'loose.txt'), 'x\n');

    const squashed = f.add('squashed');
    await writeFile(join(squashed, 'd.txt'), 'd\n');
    git(squashed, 'add', '-A'); git(squashed, 'commit', '-q', '-m', 'd1');
    await writeFile(join(squashed, 'd.txt'), 'dd\n');
    git(squashed, 'add', '-A'); git(squashed, 'commit', '-q', '-m', 'd2');
    git(f.repo, 'merge', '-q', '--squash', 'worktree-squashed'); git(f.repo, 'commit', '-q', '-m', 'squash d'); git(f.repo, 'push', '-q');

    const list = await wt.list(f.repo);
    assert.deepEqual(list.map((w) => w.path).sort(), [f.repo, merged, pending, dirty, squashed].sort());
    assert.equal(list.find((w) => w.path === merged)?.branch, 'worktree-merged');
    const main = await wt.mainBranch(f.repo);
    assert.equal(main, 'origin/main');
    assert.deepEqual([await wt.isClean(merged), await wt.isMerged(f.repo, merged, main)], [true, true]);
    assert.deepEqual([await wt.isClean(pending), await wt.isMerged(f.repo, pending, main)], [true, false]);
    assert.equal(await wt.isClean(dirty), false);
    assert.equal(await wt.isMerged(f.repo, squashed, main), true, 'squashed: merging it would add nothing to main');
    await writeFile(join(f.repo, 'later.txt'), 'later\n');
    git(f.repo, 'add', 'later.txt'); git(f.repo, 'commit', '-q', '-m', 'later on main'); git(f.repo, 'push', '-q');
    assert.equal(await wt.isMerged(f.repo, squashed, main), true, 'still merged after main moves on');
    await writeFile(join(squashed, 'e.txt'), 'e\n');
    git(squashed, 'add', '-A'); git(squashed, 'commit', '-q', '-m', 'after the squash');
    assert.equal(await wt.isMerged(f.repo, squashed, main), false, 'a commit after the squash is work not in main');

    // The same file changed on both sides: the merge would conflict, so it is not «merged» (the safe side).
    const clash = f.add('clash');
    await writeFile(join(clash, 'a.txt'), 'dos\n');
    git(clash, 'add', '-A'); git(clash, 'commit', '-q', '-m', 'a in the worktree');
    await writeFile(join(f.repo, 'a.txt'), 'tres\n');
    git(f.repo, 'add', 'a.txt'); git(f.repo, 'commit', '-q', '-m', 'a on main'); git(f.repo, 'push', '-q');
    assert.equal(await wt.isMerged(f.repo, clash, main), false);
  } finally { await f.cleanup(); }
});

test('merge check without touching anything, then merge into the main checkout; lock and remove', async () => {
  const f = await repoWithRemote();
  try {
    const ok = f.add('ok');
    await writeFile(join(ok, 'e.txt'), 'e\n');
    git(ok, 'add', '-A'); git(ok, 'commit', '-q', '-m', 'e');
    const clash = f.add('clash');
    await writeFile(join(clash, 'a.txt'), 'otra cosa\n');
    git(clash, 'add', '-A'); git(clash, 'commit', '-q', '-m', 'clash');
    await writeFile(join(f.repo, 'a.txt'), 'en main\n');
    git(f.repo, 'add', '-A'); git(f.repo, 'commit', '-q', '-m', 'main change');
    const why = await gitIn(f.repo, ['merge-tree', '--write-tree', 'main', 'worktree-ok']);
    assert.equal(await wt.mergesCleanly(f.repo, 'worktree-ok', 'main'), true, `git merge-tree: ${why.err} ${why.out}`);
    assert.equal(await wt.mergesCleanly(f.repo, 'worktree-clash', 'main'), false);
    assert.equal(git(f.repo, 'status', '--porcelain'), '', 'checking touched nothing');
    assert.equal((await wt.mergeInto(f.repo, 'worktree-ok')).ok, true);
    assert.equal(await stat(join(f.repo, 'e.txt')).then(() => true, () => false), true);
    git(f.repo, 'worktree', 'lock', '--reason', 'claude session', ok);
    assert.equal((await wt.list(f.repo)).find((w) => w.path === ok)?.locked, true);
    await wt.unlock(f.repo, ok);
    assert.equal((await wt.list(f.repo)).find((w) => w.path === ok)?.locked, false);
    assert.equal((await wt.remove(f.repo, ok, 'worktree-ok')).ok, true);
    assert.equal(await stat(ok).then(() => true, () => false), false);
    assert.equal(git(f.repo, 'branch', '--list', 'worktree-ok').trim(), '', 'its merged branch went too');
  } finally { await f.cleanup(); }
});

test('closing a session: unlock always; clean and merged to the trash; otherwise parked. Sweep: test mode touches nothing', async (t) => {
  const f = await repoWithRemote();
  try {
    const { Worktrees } = await import('../src/core/worktrees.ts');
    const { readFile } = await import('node:fs/promises');
    const home = join(f.dir, 'home');
    let now = Date.now();
    const busy = new Set<string>();
    // Battuta's own worktrees: the sweep only ever acts on those.
    const svc = new Worktrees({ repoTrusted: trustAll, home, busy: (p) => busy.has(p), now: () => now, trashDir: join(home, 'trash'), ownerOf: () => 'ours' });
    await svc.load();
    const done = f.add('done');
    usedAndMerged(f.repo, done);
    git(f.repo, 'worktree', 'lock', '--reason', 'claude session', done);
    assert.equal(await svc.onSessionClosed(f.repo, done), 'trashed', 'its work is in main: clean and merged');
    assert.equal((await wt.list(f.repo)).find((w) => w.path === done)?.locked, false, 'unlocked');
    const work = f.add('work');
    await writeFile(join(work, 'w.txt'), 'w\n');
    assert.equal(await svc.onSessionClosed(f.repo, work), 'parked');
    const views = await svc.forProject(f.repo);
    assert.equal(views.find((v) => v.path === work)?.parked, true);
    assert.ok(views.find((v) => v.path === done)?.trashedUntil);
    now += 8 * 864e5;
    const lines = await svc.sweep([f.repo], 'test');
    assert.ok(lines.some((l) => l.startsWith('would remove') && l.includes('done')));
    assert.equal(await stat(done).then(() => true, () => false), true, 'test mode removes nothing');
    assert.match(await readFile(join(home, 'cleanup.log'), 'utf8'), /\[prueba\] would remove/);
    busy.add(done);
    await svc.sweep([f.repo], 'real');
    assert.equal(await stat(done).then(() => true, () => false), true, 'never with a session inside');
    assert.equal((await svc.forProject(f.repo)).find((v) => v.path === done)?.trashedUntil, null, 'and it leaves the trash');
    busy.delete(done);
    await writeFile(join(done, 'notes.local'), 'only here\n');
    await writeFile(join(f.repo, '.git', 'info', 'exclude'), 'notes.local\n');
    await svc.trash(f.repo, done, 'worktree-done');
    now += 8 * 864e5;
    const real = await svc.sweep([f.repo], 'real');
    // Without lsof (Windows, a machine without it): Battuta cannot tell whether a process has the
    // folder open, so it keeps it.
    if (!hasLsof()) { assert.ok(real.some((l) => l.includes('cannot tell')), real.join(' | ')); await svc.flush(); return; }
    assert.equal(await stat(done).then(() => true, () => false), false, `real mode removes after 7 days: ${real.join(' | ')}`);
    assert.equal(await stat(work).then(() => true, () => false), true, 'the parked one stays');
    const { readdir } = await import('node:fs/promises');
    const kept = await readdir(join(home, 'trash', 'worktrees'));
    assert.equal(kept.length, 1);
    assert.equal(await readFile(join(home, 'trash', 'worktrees', kept[0]!, 'notes.local'), 'utf8'), 'only here\n', 'its ignored file was kept');
    await svc.flush();
  } finally { await f.cleanup(); }
});

test('sending a worktree to the trash logs why it would stay there, never «clean and merged» when it is not', async () => {
  const f = await repoWithRemote();
  try {
    const { Worktrees } = await import('../src/core/worktrees.ts');
    const home = join(f.dir, 'home');
    const svc = new Worktrees({ repoTrusted: trustAll, home, busy: () => false, ownerOf: () => 'ours' });
    await svc.load();
    const dirty = f.add('dirty');
    await writeFile(join(dirty, 'd.txt'), 'd\n');
    const pending = f.add('pending');
    await writeFile(join(pending, 'p.txt'), 'p\n');
    git(pending, 'add', '-A'); git(pending, 'commit', '-q', '-m', 'p');
    await svc.trash(f.repo, dirty, 'worktree-dirty');
    await svc.trash(f.repo, pending, 'worktree-pending');
    await svc.flush();
    const log = await readText(join(home, 'cleanup.log'));
    assert.match(log, /trash .*dirty: 1 uncommitted file; removed after 7 days/);
    assert.match(log, /trash .*pending: not merged into main; removed after 7 days/);
    assert.doesNotMatch(log, /trash .*(dirty|pending).*clean and merged/);
  } finally { await f.cleanup(); }
});

test('the closing rule run again (each start-up runs it for closed sessions) keeps the 7 days counted from the first time', async () => {
  const f = await repoWithRemote();
  try {
    const { Worktrees } = await import('../src/core/worktrees.ts');
    const home = join(f.dir, 'home');
    let now = Date.now();
    const svc = new Worktrees({ repoTrusted: trustAll, home, busy: () => false, now: () => now, trashDir: join(home, 'trash'), ownerOf: () => 'ours' });
    await svc.load();
    const done = f.add('done');
    usedAndMerged(f.repo, done);
    assert.equal(await svc.onSessionClosed(f.repo, done), 'trashed');
    const first = (await svc.forProject(f.repo)).find((v) => v.path === done)?.trashedUntil;
    assert.ok(first);
    now += 3 * 864e5;
    assert.equal(await svc.onSessionClosed(f.repo, done), 'trashed');
    assert.equal((await svc.forProject(f.repo)).find((v) => v.path === done)?.trashedUntil, first, 'the clock does not start again');
    now += 5 * 864e5;
    const lines = await svc.sweep([f.repo], 'test');
    assert.ok(lines.some((l) => l.startsWith('would remove') && l.includes('done')), lines.join(' | '));
    await svc.flush();
  } finally { await f.cleanup(); }
});

test('a worktree nobody did anything in goes when its session closes, with every check of a removal', async () => {
  const f = await repoWithRemote();
  try {
    const { Worktrees } = await import('../src/core/worktrees.ts');
    const home = join(f.dir, 'home');
    const svc = new Worktrees({ repoTrusted: trustAll, home, busy: () => false, trashDir: join(home, 'trash'), ownerOf: () => 'ours' });
    await svc.load();
    const fresh = f.add('fresh');
    const r = await svc.onSessionClosed(f.repo, fresh);
    // Without lsof Battuta cannot tell whether a process has it open: the trash, as before.
    if (!hasLsof()) { assert.equal(r, 'trashed'); await svc.flush(); return; }
    assert.equal(r, 'removed', 'nothing to undo: no 7 days in the trash');
    assert.equal(await stat(fresh).then(() => true, () => false), false);
    assert.equal(git(f.repo, 'branch', '--list', 'worktree-fresh').trim(), '', 'its branch goes with it');
    assert.match(await readText(join(home, 'cleanup.log')), /never changed\): removed/);
    // A stash made on its branch is something done in it: the trash, where it can be looked at.
    const stashed = f.add('stashed');
    await writeFile(join(stashed, 'a.txt'), 'half done\n');
    git(stashed, 'stash', 'push', '-q', '-m', 'half done');
    assert.equal(await svc.onSessionClosed(f.repo, stashed), 'trashed');
    await svc.flush();
  } finally { await f.cleanup(); }
});

test('a worktree nobody used that cannot be removed now keeps its 7 days in the trash from the first close', async () => {
  const f = await repoWithRemote();
  try {
    const { Worktrees } = await import('../src/core/worktrees.ts');
    let now = Date.now();
    // An untrusted repository: removing would run its programs, so it never happens at close.
    const svc = new Worktrees({ repoTrusted: async () => false, home: join(f.dir, 'home'), busy: () => false, now: () => now, ownerOf: () => 'ours' });
    await svc.load();
    const fresh = f.add('fresh');
    assert.equal(await svc.onSessionClosed(f.repo, fresh), 'trashed');
    const first = (await svc.forProject(f.repo)).find((v) => v.path === fresh)?.trashedUntil;
    assert.ok(first);
    now += 3 * 864e5;
    assert.equal(await svc.onSessionClosed(f.repo, fresh), 'trashed');
    assert.equal((await svc.forProject(f.repo)).find((v) => v.path === fresh)?.trashedUntil, first);
    assert.equal(await stat(fresh).then(() => true, () => false), true);
    await svc.flush();
  } finally { await f.cleanup(); }
});

test('«Juntar con main» end to end: offered only on the main branch, counts as merged after it, quiet time from the reflog', async () => {
  const f = await repoWithRemote();
  try {
    const { Worktrees } = await import('../src/core/worktrees.ts');
    const svc = new Worktrees({ repoTrusted: trustAll, home: join(f.dir, 'home'), busy: () => false });
    await svc.load();
    const p = f.add('feat');
    await writeFile(join(p, 'f.txt'), 'f\n');
    git(p, 'add', '-A'); git(p, 'commit', '-q', '-m', 'f');
    let v = (await svc.forProject(f.repo)).find((w) => w.path === p)!;
    assert.equal(v.canMergeHere, true, 'the .claude/worktrees folder does not make the main checkout dirty');
    git(f.repo, 'switch', '-q', '-c', 'other');
    v = (await svc.forProject(f.repo)).find((w) => w.path === p)!;
    assert.equal(v.canMergeHere, false, 'not while the main checkout is on another branch');
    git(f.repo, 'switch', '-q', 'main');
    assert.equal((await svc.mergeHere(f.repo, p)).ok, true);
    v = (await svc.forProject(f.repo)).find((w) => w.path === p)!;
    assert.equal(v.merged, true, 'merged locally counts, before any push');
    const quiet = await wt.quietFor(p);
    assert.ok(quiet !== null && quiet < 600, `quiet time from the reflog, not the commit date (${quiet})`);
    await svc.trash(f.repo, p, 'worktree-feat');
    await svc.onSessionStart(join(p, 'sub'));
    assert.equal((await svc.forProject(f.repo)).find((w) => w.path === p)!.trashedUntil, null, 'a session starting inside takes it out of the trash');
    await svc.flush();
  } finally { await f.cleanup(); }
});

test('a main branch that only takes pull requests: no «Juntar con main», the merge is refused, «Pedir que lo junte» stays', async () => {
  const f = await repoWithRemote();
  try {
    const { Worktrees } = await import('../src/core/worktrees.ts');
    const asked: string[] = [];
    const svc = new Worktrees({ repoTrusted: trustAll, home: join(f.dir, 'home'), busy: () => false, mainProtected: async (repo, branch) => { asked.push(`${repo} ${branch}`); return true; } });
    await svc.load();
    const p = f.add('feat');
    await writeFile(join(p, 'f.txt'), 'f\n');
    git(p, 'add', '-A'); git(p, 'commit', '-q', '-m', 'f');
    const v = (await svc.forProject(f.repo)).find((w) => w.path === p)!;
    assert.equal(v.mainProtected, true);
    assert.equal(v.canMergeHere, false, 'a local merge GitHub would refuse to take');
    assert.deepEqual(asked, [`${f.repo} main`]);
    const r = await svc.mergeHere(f.repo, p);
    assert.equal(r.ok, false);
    assert.equal(git(f.repo, 'rev-list', '--count', 'main').trim(), '1', 'the main checkout is untouched');

    const open = new Worktrees({ repoTrusted: trustAll, home: join(f.dir, 'home2'), busy: () => false, mainProtected: async () => false });
    await open.load();
    const w = (await open.forProject(f.repo)).find((x) => x.path === p)!;
    assert.equal(w.mainProtected, false);
    assert.equal(w.canMergeHere, true);
  } finally { await f.cleanup(); }
});

test('why a worktree stays: changed files, commits outside main; folder sizes leave out what is skipped', async () => {
  const f = await repoWithRemote();
  try {
    const { folderSize } = await import('../src/system/fsinfo.ts');
    const p = f.add('why');
    await writeFile(join(p, 'b.txt'), 'dos\n');
    git(p, 'add', '-A');
    git(p, 'commit', '-q', '-m', 'b');
    await writeFile(join(p, 'c.txt'), 'tres\n');
    await writeFile(join(p, 'a.txt'), 'cambio\n');
    assert.equal(await wt.changedFiles(p), 2);
    assert.equal(await wt.aheadOf(p, await wt.mainBranch(f.repo)), 1);
    const all = await folderSize(f.repo);
    const without = await folderSize(f.repo, { skip: [join(f.repo, '.claude')] });
    assert.equal(all.complete, true);
    assert.ok(all.bytes > without.bytes && without.bytes > 0);
  } finally { await f.cleanup(); }
});

// — One button with the step that is due —

async function svcFor(f: { dir: string }, extra: Partial<import('../src/core/worktrees.ts').WorktreeDeps> = {}) {
  const { Worktrees } = await import('../src/core/worktrees.ts');
  const svc = new Worktrees({ repoTrusted: trustAll, home: join(f.dir, `home-${Math.random().toString(36).slice(2)}`), busy: () => false, ...extra });
  await svc.load();
  return svc;
}
const viewOf = async (svc: { forProject: (r: string) => Promise<import('../src/core/worktrees.ts').WorktreeView[]> }, repo: string, p: string) => (await svc.forProject(repo)).find((w) => w.path === p)!;

test('why it cannot be merged, in order: PR only, uncommitted, conflicts, its session working, main busy, main dirty, other branch', async () => {
  const f = await repoWithRemote();
  try {
    const p = f.add('feat');
    await writeFile(join(p, 'a.txt'), 'dos\n');
    git(p, 'commit', '-qam', 'feat');
    await writeFile(join(p, 'loose.txt'), 'x\n');
    let working = false;
    let occupancy = { working: null as string | null, open: null as { id: string; name: string } | null };
    let protectedMain = true;
    const svc = await svcFor(f, {
      mainProtected: async () => protectedMain,
      sessionIn: (path) => (path === p ? { id: 's1', name: 'Feat', working } : null),
      mainOccupancy: () => occupancy,
    });
    let v = await viewOf(svc, f.repo, p);
    assert.deepEqual(v.mergeBlock, { reason: 'protected' });
    assert.deepEqual(v.session, { id: 's1', name: 'Feat' });
    protectedMain = false;
    assert.deepEqual((await viewOf(svc, f.repo, p)).mergeBlock, { reason: 'uncommitted' });
    git(p, 'add', '-A'); git(p, 'commit', '-qm', 'loose');
    // main changes the same line: a conflict.
    await writeFile(join(f.repo, 'a.txt'), 'tres\n');
    git(f.repo, 'commit', '-qam', 'main');
    assert.deepEqual((await viewOf(svc, f.repo, p)).mergeBlock, { reason: 'conflicts' });
    git(p, 'merge', '-q', '-X', 'ours', '--no-edit', 'main');
    working = true;
    assert.deepEqual((await viewOf(svc, f.repo, p)).mergeBlock, { reason: 'worktree-busy', who: 'Feat' });
    working = false;
    occupancy = { working: 'Otra', open: { id: 's2', name: 'Otra' } };
    assert.deepEqual((await viewOf(svc, f.repo, p)).mergeBlock, { reason: 'main-busy', who: 'Otra' });
    occupancy = { working: null, open: { id: 's2', name: 'Otra' } };
    // Unsaved work in main on a file the merge brings: blocked, and asked of main's session.
    await writeFile(join(f.repo, 'loose.txt'), 'main\n');
    assert.deepEqual((await viewOf(svc, f.repo, p)).mergeBlock, { reason: 'main-dirty', who: { id: 's2', name: 'Otra' } });
    // Staged work, even elsewhere: blocked.
    await rmFile(join(f.repo, 'loose.txt'));
    await writeFile(join(f.repo, 'other.txt'), 'o\n');
    git(f.repo, 'add', 'other.txt');
    assert.equal((await viewOf(svc, f.repo, p)).mergeBlock?.reason, 'main-dirty');
    git(f.repo, 'reset', '-q');
    // Unsaved work the merge does not touch: it can be merged, and the confirmation counts it.
    v = await viewOf(svc, f.repo, p);
    assert.equal(v.mergeBlock, null);
    assert.equal(v.canMergeHere, true);
    assert.equal(v.mainDirty, 1);
    git(f.repo, 'switch', '-q', '-c', 'side');
    assert.deepEqual((await viewOf(svc, f.repo, p)).mergeBlock, { reason: 'not-on-main', branch: 'side' });
    git(f.repo, 'switch', '-q', 'main');
    const r = await svc.mergeHere(f.repo, p);
    assert.equal(r.ok, true, r.detail);
    assert.equal(git(f.repo, 'status', '--porcelain', '--', '.', ':(exclude).claude').trim(), '?? other.txt', 'the unsaved work in main is left alone, out of the commit');
    assert.deepEqual(r.push, { ahead: 4, github: false });
    v = await viewOf(svc, f.repo, p);
    assert.deepEqual([v.merged, v.mergeBlock, v.canMergeHere], [true, null, false]);
    await svc.flush();
  } finally { await f.cleanup(); }
});

test('in a repository its person does not trust, «Juntar con main» merges nothing and runs no hook; trusted, it does', async () => {
  const f = await repoWithRemote();
  try {
    const p = f.add('feat');
    await writeFile(join(p, 'b.txt'), 'b\n');
    git(p, 'add', '-A'); git(p, 'commit', '-qm', 'b');
    await writeFile(join(f.repo, 'c.txt'), 'c\n');
    git(f.repo, 'add', '-A'); git(f.repo, 'commit', '-qm', 'c');
    const marker = join(f.dir, 'post-merge-ran');
    await writeFile(join(f.repo, '.git', 'hooks', 'post-merge'), `#!/bin/sh\necho ran > "${marker}"\n`, { mode: 0o755 });
    const before = git(f.repo, 'rev-parse', 'HEAD').trim();
    const untrusted = await svcFor(f, { repoTrusted: async () => false });
    assert.deepEqual(await untrusted.mergeHere(f.repo, p), { ok: false, detail: 'repo-untrusted' });
    assert.equal(git(f.repo, 'rev-parse', 'HEAD').trim(), before, 'nothing merged');
    assert.equal(await stat(marker).then(() => true, () => false), false, 'no hook ran');
    await untrusted.flush();
    const trusted = await svcFor(f, { repoTrusted: async () => true });
    assert.equal((await trusted.mergeHere(f.repo, p)).ok, true);
    if (process.platform !== 'win32') assert.equal(await stat(marker).then(() => true, () => false), true, 'trusted: as today');
    await trusted.flush();
  } finally { await f.cleanup(); }
});

test('the sweep never removes a worktree of a repository its person does not trust', async () => {
  const f = await repoWithRemote();
  try {
    const { Worktrees } = await import('../src/core/worktrees.ts');
    let now = Date.now();
    const svc = new Worktrees({ repoTrusted: async () => false, home: join(f.dir, 'home'), busy: () => false, now: () => now, ownerOf: () => 'ours' });
    await svc.load();
    const done = f.add('done');
    assert.equal(await svc.onSessionClosed(f.repo, done), 'trashed');
    now += 8 * 864e5;
    const lines = await svc.sweep([f.repo], 'real');
    assert.equal(await stat(done).then(() => true, () => false), true, `kept: ${lines.join(' | ')}`);
    if (hasLsof()) assert.ok(lines.some((l) => l.includes('not trusted')), lines.join(' | '));
    await svc.flush();
  } finally { await f.cleanup(); }
});

test('a merge that fails halfway is undone and says why; one merge at a time; a worktree removed by hand is skipped', async () => {
  const f = await repoWithRemote();
  try {
    const p = f.add('feat');
    await writeFile(join(p, 'b.txt'), 'b\n');
    git(p, 'add', '-A'); git(p, 'commit', '-qm', 'b');
    // main moves on, so the merge needs a merge commit, and a hook refuses it.
    await writeFile(join(f.repo, 'c.txt'), 'c\n');
    git(f.repo, 'add', '-A'); git(f.repo, 'commit', '-qm', 'c');
    const hook = join(f.repo, '.git', 'hooks', 'pre-merge-commit');
    await writeFile(hook, '#!/bin/sh\necho "tests failed: 3" >&2\nexit 1\n', { mode: 0o755 });
    const svc = await svcFor(f);
    const before = git(f.repo, 'rev-parse', 'HEAD').trim();
    const r = await svc.mergeHere(f.repo, p);
    assert.equal(r.ok, false);
    assert.match(r.detail, /tests failed: 3/);
    assert.equal(git(f.repo, 'rev-parse', 'HEAD').trim(), before);
    assert.equal(git(f.repo, 'status', '--porcelain', '--', '.', ':(exclude).claude').trim(), '', 'no merge left half done');
    await rmFile(hook);
    const [a, b] = await Promise.all([svc.mergeHere(f.repo, p), svc.mergeHere(f.repo, p)]);
    assert.deepEqual([a.ok, b.ok, b.detail], [true, false, 'merging'], 'the second click waits its turn and is refused');

    const gone = f.add('gone');
    await rmFile(gone, true);
    const list = await svc.forProject(f.repo);
    assert.equal(list.some((w) => w.path === gone), false);
    assert.equal(git(f.repo, 'worktree', 'list').includes('gone'), true, 'not pruned: its drive may only be unmounted');
    await svc.flush();
  } finally { await f.cleanup(); }
});

test('one merge at a time goes to the first click, even when its folder resolves last', async () => {
  const f = await repoWithRemote();
  const fsp = (await import('node:fs/promises')).default;
  const { syncBuiltinESMExports } = await import('node:module');
  const realpathOf = fsp.realpath;
  try {
    const p = f.add('feat');
    await writeFile(join(p, 'b.txt'), 'b\n');
    git(p, 'add', '-A'); git(p, 'commit', '-qm', 'b');
    const svc = await svcFor(f);
    // Under load the threadpool may finish the second click's realpath first: forced here.
    let calls = 0;
    fsp.realpath = (async (...a: Parameters<typeof realpathOf>) => {
      if (calls++ === 0) await new Promise((r) => setTimeout(r, 100));
      return realpathOf(...a);
    }) as typeof realpathOf;
    syncBuiltinESMExports();
    const [a, b] = await Promise.all([svc.mergeHere(f.repo, p), svc.mergeHere(f.repo, p)]);
    // The delay must land on the first call's lookup: nothing else calls realpath in between.
    assert.equal(calls, 2, 'one realpath per call, the delayed one first');
    assert.deepEqual([a.ok, b.ok, b.detail], [true, false, 'merging'], 'the first click merges, the second is refused');
    await svc.flush();
  } finally {
    fsp.realpath = realpathOf;
    syncBuiltinESMExports();
    await f.cleanup();
  }
});

test('«Subir» pushes main only when it follows a remote branch and is ahead of it', async () => {
  const f = await repoWithRemote();
  try {
    const svc = await svcFor(f);
    assert.equal(await svc.pushable(f.repo), null, 'nothing to push');
    assert.equal((await svc.pushMain(f.repo)).ok, false);
    await writeFile(join(f.repo, 'n.txt'), 'n\n');
    git(f.repo, 'add', '-A'); git(f.repo, 'commit', '-qm', 'n');
    assert.deepEqual(await svc.pushable(f.repo), { ahead: 1, github: false });
    assert.equal((await svc.pushMain(f.repo)).ok, true);
    assert.equal(execFileSync('git', ['--git-dir', f.remote, 'log', '-1', '--format=%s', 'main']).toString().trim(), 'n');
    assert.equal(await svc.pushable(f.repo), null);
    const prot = await svcFor(f, { mainProtected: async () => true });
    await writeFile(join(f.repo, 'm.txt'), 'm\n');
    git(f.repo, 'add', '-A'); git(f.repo, 'commit', '-qm', 'm');
    assert.equal(await prot.pushable(f.repo), null, 'a main that only takes PRs is not pushed');
    assert.equal(await wt.upstreamIsGitHub(f.repo, 'origin/main'), false);
    git(f.repo, 'remote', 'set-url', 'origin', 'git@github.com:someone/thing.git');
    assert.equal(await wt.upstreamIsGitHub(f.repo, 'origin/main'), true);
  } finally { await f.cleanup(); }
});

test('through a PR, a branch merged on the remote stops asking for one (fetched now and then)', async () => {
  const f = await repoWithRemote();
  try {
    const p = f.add('feat');
    await writeFile(join(p, 'b.txt'), 'b\n');
    git(p, 'add', '-A'); git(p, 'commit', '-qm', 'b');
    let t = 1_000_000;
    const svc = await svcFor(f, { mainProtected: async () => true, now: () => t });
    const fetchHead = join(f.repo, '.git', 'FETCH_HEAD');
    const before = (await stat(fetchHead).catch(() => null))?.mtimeMs ?? -1;
    assert.deepEqual((await viewOf(svc, f.repo, p)).mergeBlock, { reason: 'protected' });
    // The look's fetch runs in the background: let it land before the remote moves, so this test is
    // about the «now and then» rule and not about when a fetch finishes (later reads
    // added calls before it, which delayed it past this point).
    for (const end = Date.now() + UNTIL_MS; Date.now() < end;) {
      if (((await stat(fetchHead).catch(() => null))?.mtimeMs ?? -1) !== before) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    // Someone merges the PR on the remote (here: from a second clone).
    const other = join(f.dir, 'other');
    execFileSync('git', ['clone', '-q', f.remote, other]);
    git(p, 'push', '-q', 'origin', 'worktree-feat');
    git(other, 'fetch', '-q', 'origin', 'worktree-feat');
    git(other, 'merge', '-q', '--ff-only', 'FETCH_HEAD');
    git(other, 'push', '-q', 'origin', 'main');
    t += 60_000;
    assert.equal((await viewOf(svc, f.repo, p)).merged, false, 'not fetched again within 5 minutes');
    t += 5 * 60_000;
    // The fetch runs in the background: a later look sees the merge.
    let v = await viewOf(svc, f.repo, p);
    for (const end = Date.now() + UNTIL_MS; !v.merged && Date.now() < end;) { await new Promise((r) => setTimeout(r, 50)); v = await viewOf(svc, f.repo, p); }
    assert.deepEqual([v.merged, v.mergeBlock, v.mainProtected], [true, null, false]);
  } finally { await f.cleanup(); }
});

test('an ignored file, a merge left half done in main, main on another branch, renames, push.default', async () => {
  const f = await repoWithRemote();
  try {
    await writeFile(join(f.repo, '.gitignore'), '.env\n.claude/\n');
    git(f.repo, 'add', '.gitignore'); git(f.repo, 'commit', '-qm', 'ignore');
    const p = f.add('feat');
    // The branch adds a file that main ignores and has locally (a .env with secrets).
    await writeFile(join(p, '.env'), 'FROM_BRANCH=1\n');
    git(p, 'add', '-f', '.env'); git(p, 'commit', '-qm', 'env');
    await writeFile(join(f.repo, '.env'), 'SECRET=mine\n');
    const svc = await svcFor(f);
    let v = await viewOf(svc, f.repo, p);
    assert.equal(v.mergeBlock?.reason, 'main-dirty', 'an ignored file the merge would overwrite blocks it');
    assert.equal((await svc.mergeHere(f.repo, p)).ok, false);
    assert.equal(await readText(join(f.repo, '.env')), 'SECRET=mine\n');
    await rmFile(join(f.repo, '.env'));
    assert.equal((await viewOf(svc, f.repo, p)).mergeBlock, null);

    // Someone's merge left half done in main, with a clean status: never ours to abort.
    const other = f.add('other');
    await writeFile(join(other, 'o.txt'), 'o\n');
    git(other, 'add', '-A'); git(other, 'commit', '-qm', 'o');
    git(f.repo, 'merge', '-q', '-s', 'ours', '--no-commit', 'worktree-other');
    v = await viewOf(svc, f.repo, p);
    assert.equal(v.mergeBlock?.reason, 'main-dirty');
    assert.equal((await wt.mergeInto(f.repo, 'worktree-feat')).ok, false);
    assert.equal(git(f.repo, 'rev-parse', '-q', '--verify', 'MERGE_HEAD').trim().length > 0, true, 'their merge is still there');
    git(f.repo, 'merge', '--abort');

    // The project folder on a branch that clashes with the worktree, main itself does not: not «conflicts».
    git(f.repo, 'switch', '-q', '-c', 'side');
    await writeFile(join(f.repo, '.env'), 'side\n');
    git(f.repo, 'add', '-f', '.env'); git(f.repo, 'commit', '-qm', 'side env');
    assert.deepEqual((await viewOf(svc, f.repo, p)).mergeBlock, { reason: 'not-on-main', branch: 'side' });
    git(f.repo, 'switch', '-q', 'main');

    // A rename in the working tree only (« R new\0old»): the old path is not read as an entry.
    await writeFile(join(f.repo, 'a2.txt'), 'uno\n');
    git(f.repo, 'add', '-N', 'a2.txt');
    await rmFile(join(f.repo, 'a.txt'));
    const d = await wt.dirtyFiles(f.repo);
    assert.equal(d?.staged, false);
    assert.deepEqual(d?.files.sort(), ['a.txt', 'a2.txt']);
    git(f.repo, 'reset', '-q'); git(f.repo, 'checkout', '-q', '--', 'a.txt'); await rmFile(join(f.repo, 'a2.txt'));

    // «Subir» pushes main only, whatever push.default says.
    git(f.repo, 'config', 'push.default', 'matching');
    git(f.repo, 'branch', '-q', 'wip');
    git(f.repo, 'push', '-q', 'origin', 'wip');
    git(f.repo, 'switch', '-q', 'wip');
    await writeFile(join(f.repo, 'w.txt'), 'w\n');
    git(f.repo, 'add', 'w.txt'); git(f.repo, 'commit', '-qm', 'wip work');
    git(f.repo, 'switch', '-q', 'main');
    assert.equal((await svc.mergeHere(f.repo, p)).ok, true);
    assert.equal((await svc.pushMain(f.repo)).ok, true);
    const remoteLog = (b: string) => execFileSync('git', ['--git-dir', f.remote, 'log', '-1', '--format=%s', b]).toString().trim();
    assert.equal(remoteLog('wip'), 'ignore', 'the other branch stays where it was on the remote, without «wip work»');
    assert.notEqual(remoteLog('main'), 'ignore');
    await svc.flush();
  } finally { await f.cleanup(); }
});

test('a session that worked in a subfolder of its worktree (a project inside a monorepo) still gets the closing rule', async () => {
  const f = await repoWithRemote();
  try {
    const { Worktrees } = await import('../src/core/worktrees.ts');
    // Battuta's own: the closing rule sends nothing else to the trash.
    const svc = new Worktrees({ repoTrusted: trustAll, home: join(f.dir, 'home-sub'), busy: () => false, ownerOf: () => 'ours' });
    await svc.load();
    const p = f.add('pkg');
    usedAndMerged(f.repo, p);
    assert.equal(await svc.onSessionClosed(f.repo, join(p, 'packages', 'web')), 'trashed', 'clean and merged: to the trash');
    await svc.flush();
  } finally { await f.cleanup(); }
});

test('the daily sweep leaves alone the worktree of a session taken to the terminal', async (t) => {
  if (!hasLsof()) { t.skip('lsof is not installed: the sweep cannot tell whether a worktree is in use'); return; }
  const f = await repoWithRemote();
  try {
    const { Worktrees } = await import('../src/core/worktrees.ts');
    const { utimes } = await import('node:fs/promises');
    const home = join(f.dir, 'home');
    const out = f.add('out');
    const done = f.add('done');
    // Clean, merged and quiet for two days, both.
    const old = new Date(Date.now() - 2 * 864e5);
    for (const name of ['out', 'done']) await utimes(join(f.repo, '.git', 'worktrees', name, 'logs', 'HEAD'), old, old);
    const svc = new Worktrees({ repoTrusted: trustAll, home, busy: () => false, kept: (p) => p === out, ownerOf: () => 'ours' });
    await svc.load();
    const lines = await svc.sweep([f.repo], 'real');
    const trashed = svc.trashedPaths();
    assert.equal(trashed.has(done), true, lines.join(' | '));
    assert.equal(trashed.has(out), false, 'the terminal goes on working there');
    await svc.flush();
  } finally { await f.cleanup(); }
});

test('a stash from its branch is only shown on a parked worktree: clean, the merge and the cleanup do not change', async () => {
  const f = await repoWithRemote();
  try {
    const { Worktrees } = await import('../src/core/worktrees.ts');
    const home = join(f.dir, 'home');
    let now = Date.now();
    const svc = new Worktrees({ repoTrusted: trustAll, home, busy: () => false, now: () => now, trashDir: join(home, 'trash'), ownerOf: () => 'ours' });
    await svc.load();
    // Parked: a commit outside main, then two stashes made on its branch (with and without a message).
    const parked = f.add('parked');
    await writeFile(join(parked, 'p.txt'), 'p\n');
    git(parked, 'add', '-A'); git(parked, 'commit', '-q', '-m', 'p');
    await writeFile(join(parked, 'p.txt'), 'p, half done\n');
    git(parked, 'stash', 'push', '-q', '-m', 'half done');
    await writeFile(join(parked, 'p.txt'), 'p, another try\n');
    git(parked, 'stash', 'push', '-q');
    // One on main and one from a branch with a longer name: not this worktree's.
    await writeFile(join(f.repo, 'a.txt'), 'main wip\n');
    git(f.repo, 'stash', 'push', '-q', '-m', 'on main');
    const other = f.add('parked-2');
    await writeFile(join(other, 'a.txt'), 'other\n');
    git(other, 'stash', 'push', '-q', '-m', 'other');
    // Nothing new in it but a stash: still clean and merged.
    const done = f.add('done');
    await writeFile(join(done, 'a.txt'), 'done wip\n');
    git(done, 'stash', 'push', '-q', '-m', 'kept anyway');

    const msgs = await wt.stashMessages(f.repo);
    assert.equal(msgs.length, 5);
    assert.equal(wt.stashesOf(msgs, 'worktree-parked'), 2);
    assert.equal(wt.stashesOf(msgs, 'main'), 1);

    const views = await svc.forProject(f.repo);
    const p = views.find((v) => v.path === parked)!;
    assert.deepEqual([p.parked, p.clean, p.stashes, p.canMergeHere, p.mergeBlock], [true, true, 2, true, null], 'it says so, and «Juntar con main» stays');
    const d = views.find((v) => v.path === done)!;
    assert.deepEqual([d.clean, d.merged, d.parked, d.stashes], [true, true, false, 1]);
    assert.equal(views.find((v) => v.path === other)?.stashes, 1);
    assert.equal(await wt.isClean(done), true, 'a stash never makes it unclean');
    assert.equal(await svc.onSessionClosed(f.repo, done), 'trashed', 'the cleanup rule as before');
    assert.equal(await svc.onSessionClosed(f.repo, parked), 'parked');
    // What the page says: removing the worktree and its branch loses no stash. The real sweep, 7 days
    // later; without lsof the sweep keeps it there and git removes it by hand.
    now += 8 * 864e5;
    if (!hasLsof()) { git(f.repo, 'worktree', 'remove', '--force', done); git(f.repo, 'branch', '-D', 'worktree-done'); }
    else { const lines = await svc.sweep([f.repo], 'real'); assert.equal(await stat(done).then(() => true, () => false), false, lines.join(' | ')); }
    assert.equal(git(f.repo, 'branch', '--list', 'worktree-done').trim(), '', 'its branch is gone');
    const left = await wt.stashMessages(f.repo);
    assert.equal(left.length, 5, 'and every stash is still there');
    assert.equal(wt.stashesOf(left, 'worktree-done'), 1, 'its own one too');
    await svc.flush();
  } finally { await f.cleanup(); }
});
