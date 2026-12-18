import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { Worktrees } from '../src/core/worktrees.ts';
import * as wt from '../src/system/worktrees.ts';
import { tempDir } from './helpers.ts';

/**
 * The worktree list is asked often (the session's git pill, its panel, the project page, the
 * parked list every minute): a repository with many worktrees must not run a full pass per caller.
 */

const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', ...a], { cwd }).toString();

async function repoWith(names: string[]) {
  const t = await tempDir();
  const dir = await realpath(t.dir);
  const remote = join(dir, 'remote.git');
  const repo = join(dir, 'repo');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  execFileSync('git', ['clone', '-q', remote, repo]);
  await writeFile(join(repo, 'a.txt'), 'uno\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  const paths = names.map((name) => {
    const p = join(repo, '.battuta', 'worktrees', name);
    git(repo, 'worktree', 'add', '-q', '-b', `wt-${name}`, p);
    return p;
  });
  return { ...t, dir, repo, paths };
}

test('one worktree alone: the same view as in the whole list, also from a subfolder; none for main or a folder outside', async () => {
  const f = await repoWith(['uno', 'dos', 'tres']);
  try {
    const [uno, dos] = f.paths as [string, string];
    await writeFile(join(uno, 'loose.txt'), 'x\n');
    await writeFile(join(dos, 'b.txt'), 'b\n');
    git(dos, 'add', '-A'); git(dos, 'commit', '-q', '-m', 'b');
    await mkdir(join(dos, 'sub'));
    const svc = new Worktrees({ home: join(f.dir, 'home'), busy: () => false, ownerOf: () => 'ours' });
    await svc.load();
    const all = await svc.forProject(f.repo);
    assert.deepEqual(await svc.forWorktree(f.repo, uno), all.find((w) => w.path === uno));
    assert.deepEqual(await svc.forWorktree(f.repo, dos), all.find((w) => w.path === dos));
    assert.equal((await svc.forWorktree(f.repo, join(dos, 'sub')))?.path, dos, 'a session in a subfolder of its worktree');
    assert.equal(await svc.forWorktree(f.repo, f.repo), null, 'main is not a worktree');
    assert.equal(await svc.forWorktree(f.repo, join(f.dir, 'elsewhere')), null);
    assert.equal(await svc.forWorktree(f.repo, `${uno}-not`), null, 'a sibling whose name starts the same is not inside it');
    // An action on a worktree (merge, trash, ask) names it exactly: a subfolder is not it.
    assert.deepEqual(await svc.exactly(f.repo, dos), all.find((w) => w.path === dos));
    assert.equal(await svc.exactly(f.repo, join(dos, 'sub')), null);
  } finally { await f.cleanup(); }
});

test('callers at the same time share passes, at most one running and one waiting; a call after a change sees it; the order is git\'s', async () => {
  const f = await repoWith(['a', 'b', 'c', 'd', 'e', 'f']);
  try {
    let passes = 0;
    // mainOccupancy is asked once per pass of the whole list.
    const svc = new Worktrees({ home: join(f.dir, 'home'), busy: () => false, ownerOf: () => 'ours', mainOccupancy: () => { passes++; return { working: null, open: null }; } });
    await svc.load();
    const first = svc.forProject(f.repo);
    // While the first pass runs, a commit lands in a worktree: a call made now must see it.
    const e = f.paths[4]!;
    await writeFile(join(e, 'e.txt'), 'e\n');
    git(e, 'add', '-A'); git(e, 'commit', '-q', '-m', 'e');
    const later = Array.from({ length: 5 }, () => svc.forProject(f.repo));
    const [one, ...rest] = await Promise.all([first, ...later]);
    assert.ok(passes <= 2, `six callers, ${passes} passes`);
    for (const r of rest) assert.deepEqual(r, rest[0], 'the callers that waited share one answer');
    assert.equal(rest[0]!.find((w) => w.path === e)?.ahead, 1, 'the commit made before the call is in its answer');
    assert.ok(one);
    const order = (await wt.list(f.repo)).slice(1).map((w) => w.path);
    assert.deepEqual(rest[0]!.map((w) => w.path), order, 'worktrees in the order git lists them');
    // Once settled, the next call runs a new pass: nothing is kept stale.
    const before = passes;
    await svc.forProject(f.repo);
    assert.equal(passes, before + 1);
  } finally { await f.cleanup(); }
});

test('a failing pass does not stick: the next call runs again', async () => {
  const f = await repoWith(['a']);
  try {
    let fail = true;
    const svc = new Worktrees({ home: join(f.dir, 'home'), busy: () => false, ownerOf: () => 'ours', mainOccupancy: () => { if (fail) throw new Error('boom'); return { working: null, open: null }; } });
    await svc.load();
    await assert.rejects(svc.forProject(f.repo), /boom/);
    fail = false;
    assert.equal((await svc.forProject(f.repo)).length, 1);
  } finally { await f.cleanup(); }
});

test('a few at a time: answers in order; a failure starts nothing new and is thrown once the running ones end', async () => {
  const { mapLimit } = await import('../src/core/passes.ts');
  let running = 0;
  let most = 0;
  const tick = () => new Promise((r) => setImmediate(r));
  const out = await mapLimit([5, 1, 4, 2, 3, 0], 2, async (n) => {
    running++; most = Math.max(most, running);
    for (let i = 0; i < n; i++) await tick();
    running--;
    return n * 10;
  });
  assert.deepEqual(out, [50, 10, 40, 20, 30, 0]);
  assert.equal(most, 2);
  const started: number[] = [];
  let ended = 0;
  await assert.rejects(mapLimit([0, 1, 2, 3, 4], 2, async (n) => {
    started.push(n);
    if (n === 0) throw new Error('first');
    for (let i = 0; i < 3; i++) await tick();
    ended++;
    return n;
  }), /first/);
  assert.deepEqual(started, [0, 1], 'nothing new after the failure');
  assert.equal(ended, 1, 'the one already running ended before the failure was thrown');
});
