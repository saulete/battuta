import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as wt from '../src/system/worktrees.ts';
import { squashedInto } from '../src/system/git-squash.ts';
import { tempDir } from './helpers.ts';

// A branch squashed into main and then main changed the same lines: `git cherry` and the test
// merge both miss it, so it stayed «parado» with its change already in main.

const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', ...a], { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
const LINES = Array.from({ length: 30 }, (_, i) => `line ${i}`);
const text = (lines: string[]) => `${lines.join('\n')}\n`;

/** A repository on main with `f.txt`, and a worktree on branch `w` made from it. */
async function fixture() {
  const t = await tempDir();
  const dir = await realpath(t.dir);
  const repo = join(dir, 'repo');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  await writeFile(join(repo, 'f.txt'), text(LINES));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  const path = join(dir, 'w');
  git(repo, 'worktree', 'add', '-q', '-b', 'w', path);
  const edit = async (cwd: string, file: string, body: string | Buffer, msg: string) => {
    await writeFile(join(cwd, file), body);
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', msg);
  };
  /** Main takes the branch as one commit, as a squash merge on GitHub does. */
  const squash = () => { git(repo, 'merge', '-q', '--squash', 'w'); git(repo, 'commit', '-q', '-m', 'squash w'); };
  return { repo, path, edit, squash, cleanup: t.cleanup };
}

/** The branch changes line 20 in two commits; main changed line 2 first, so the squash lands at other line numbers. */
async function squashedThenChanged() {
  const f = await fixture();
  const mine = [...LINES]; mine[20] = 'mine A';
  await f.edit(f.path, 'f.txt', text(mine), 'w1');
  mine[20] = 'mine B';
  await f.edit(f.path, 'f.txt', text(mine), 'w2');
  const early = [...LINES]; early[2] = 'main early';
  await f.edit(f.repo, 'f.txt', text(early), 'main early');
  f.squash();
  // Main changes the very line the branch changed: the test merge now conflicts.
  const later = [...early]; later[20] = 'main later';
  await f.edit(f.repo, 'f.txt', text(later), 'main later');
  return f;
}

test('a branch squashed into main is merged, also when main changed the same lines afterwards', async () => {
  const f = await squashedThenChanged();
  try {
    assert.equal(await wt.mergesCleanly(f.repo, 'w', 'main'), false, 'the test merge conflicts: the old rules could not tell');
    assert.equal(await wt.isMerged(f.repo, f.path, 'main'), true);
    // Removing its worktree keeps the branch: for git it is not in main, and `branch -d` refuses it.
    const r = await wt.remove(f.repo, f.path, 'w');
    assert.equal(r.ok, true);
    assert.match(git(f.repo, 'branch', '--list', 'w'), /\bw\b/, 'the squashed branch stays');
  } finally { await f.cleanup(); }
});

test('a commit on the branch after the squash: not merged', async () => {
  const f = await squashedThenChanged();
  try {
    await f.edit(f.path, 'g.txt', 'after\n', 'after the squash');
    assert.equal(await wt.isMerged(f.repo, f.path, 'main'), false);
  } finally { await f.cleanup(); }
});

test('a squash that also changed another file is not the branch\'s change: not merged', async () => {
  const f = await fixture();
  try {
    const mine = [...LINES]; mine[20] = 'mine';
    await f.edit(f.path, 'f.txt', text(mine), 'w1');
    git(f.repo, 'merge', '-q', '--squash', 'w');
    await writeFile(join(f.repo, 'extra.txt'), 'extra\n');
    git(f.repo, 'add', '-A');
    git(f.repo, 'commit', '-q', '-m', 'squash w and more');
    const head = git(f.path, 'rev-parse', 'HEAD').trim();
    assert.equal(await squashedInto(f.repo, head, 'main'), false);
  } finally { await f.cleanup(); }
});

test('indentation counts: the same change with other whitespace is not merged', async () => {
  const f = await fixture();
  try {
    const mine = [...LINES]; mine[20] = '\tindented';
    await f.edit(f.path, 'f.txt', text(mine), 'w1');
    const theirs = [...LINES]; theirs[20] = '    indented';
    await f.edit(f.repo, 'f.txt', text(theirs), 'main with spaces');
    const head = git(f.path, 'rev-parse', 'HEAD').trim();
    assert.equal(await squashedInto(f.repo, head, 'main'), false);
  } finally { await f.cleanup(); }
});

test('an empty change is never merged by this rule', async () => {
  const f = await fixture();
  try {
    const mine = [...LINES]; mine[20] = 'mine';
    await f.edit(f.path, 'f.txt', text(mine), 'w1');
    await f.edit(f.path, 'f.txt', text(LINES), 'w1 undone');
    await f.edit(f.repo, 'g.txt', 'main\n', 'main moves');
    const head = git(f.path, 'rev-parse', 'HEAD').trim();
    assert.equal(await squashedInto(f.repo, head, 'main'), false);
  } finally { await f.cleanup(); }
});

test('past the limit of main\'s commits it is not known: not merged', async () => {
  const f = await fixture();
  try {
    const mine = [...LINES]; mine[20] = 'mine';
    await f.edit(f.path, 'f.txt', text(mine), 'w1');
    f.squash();
    const later = [...mine]; later[25] = 'main later';
    await f.edit(f.repo, 'f.txt', text(later), 'main later');
    const head = git(f.path, 'rev-parse', 'HEAD').trim();
    assert.equal(await squashedInto(f.repo, head, 'main', { max: 1 }), false, 'two commits touch it, one looked at');
    assert.equal(await squashedInto(f.repo, head, 'main', { max: 2 }), true);
  } finally { await f.cleanup(); }
});

test('binary changes are compared by their bytes', async () => {
  const f = await fixture();
  try {
    await f.edit(f.repo, 'b.bin', Buffer.from([0, 1, 2, 3, 0, 5]), 'binary');
    git(f.path, 'merge', '-q', '--ff-only', 'main');
    await f.edit(f.path, 'b.bin', Buffer.from([0, 9, 9, 9, 0, 5]), 'w binary');
    const head = git(f.path, 'rev-parse', 'HEAD').trim();
    await f.edit(f.repo, 'b.bin', Buffer.from([0, 8, 8, 8, 0, 5]), 'main other binary');
    assert.equal(await squashedInto(f.repo, head, 'main'), false, 'another binary change of the same size');
    await f.edit(f.repo, 'b.bin', Buffer.from([0, 1, 2, 3, 0, 5]), 'main back');
    f.squash();
    assert.equal(await squashedInto(f.repo, head, 'main'), true, 'the same bytes from the same start');
  } finally { await f.cleanup(); }
});

test('bytes that are not UTF-8 cannot be told apart as text: not merged', async () => {
  const f = await fixture();
  try {
    await f.edit(f.path, 'l.txt', Buffer.from('caf\xe9\n', 'latin1'), 'w latin-1');
    const head = git(f.path, 'rev-parse', 'HEAD').trim();
    await f.edit(f.repo, 'l.txt', Buffer.from('caf\xe8\n', 'latin1'), 'main other latin-1');
    assert.equal(await squashedInto(f.repo, head, 'main'), false);
  } finally { await f.cleanup(); }
});

test('the answer follows main: not merged before the squash, merged after', async () => {
  const f = await fixture();
  try {
    const mine = [...LINES]; mine[20] = 'mine';
    await f.edit(f.path, 'f.txt', text(mine), 'w1');
    await f.edit(f.path, 'f.txt', text([...mine.slice(0, 21), 'mine 2', ...mine.slice(22)]), 'w2');
    await f.edit(f.repo, 'g.txt', 'main\n', 'main moves');
    assert.equal(await wt.isMerged(f.repo, f.path, 'main'), false);
    f.squash();
    const later = git(f.repo, 'show', 'HEAD:f.txt').split('\n').slice(0, -1); later[21] = 'main later';
    await f.edit(f.repo, 'f.txt', text(later), 'main later');
    assert.equal(await wt.isMerged(f.repo, f.path, 'main'), true);
  } finally { await f.cleanup(); }
});

test('only main\'s commits that change exactly the branch\'s files are read as a diff', async () => {
  const f = await fixture();
  try {
    const mine = [...LINES]; mine[20] = 'mine';
    await f.edit(f.path, 'f.txt', text(mine), 'w1');
    const head = git(f.path, 'rev-parse', 'HEAD').trim();
    // A commit of main that touches f.txt and another file: listed, never sent to patch-id.
    const other = [...LINES]; other[5] = 'main other';
    await writeFile(join(f.repo, 'g.txt'), 'g\n');
    await f.edit(f.repo, 'f.txt', text(other), 'main touches f and g');
    const sent: string[][] = [];
    assert.equal(await squashedInto(f.repo, head, 'main', { candidates: (s) => sent.push(s) }), false);
    assert.equal(sent.length, 0, 'no commit of main changes exactly f.txt yet');
    f.squash();
    const squash = git(f.repo, 'rev-parse', 'HEAD').trim();
    assert.equal(await squashedInto(f.repo, head, 'main', { candidates: (s) => sent.push(s) }), true);
    assert.deepEqual(sent, [[squash]], 'only the squash, not the commit with g.txt');
  } finally { await f.cleanup(); }
});

test('two looks at the same time share one', async () => {
  const f = await squashedThenChanged();
  try {
    const head = git(f.path, 'rev-parse', 'HEAD').trim();
    let looks = 0;
    const count = () => { looks++; };
    const [a, b] = await Promise.all([squashedInto(f.repo, head, 'main', { candidates: count }), squashedInto(f.repo, head, 'main', { candidates: count })]);
    assert.equal(a, true);
    assert.equal(b, true);
    assert.equal(looks, 1);
  } finally { await f.cleanup(); }
});
