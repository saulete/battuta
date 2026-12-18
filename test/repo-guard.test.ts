import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { repoChanges, repoState } from '../scripts/repo-guard.ts';
import { tempDir } from './helpers.ts';

/**
 * The third protection of the real checkout: this checkout only, and only what a test could break in it.
 * The dangerous config keys fail the check; this worktree's HEAD and index are said, not failed,
 * because the person may be working in the same checkout; branches and the shared config are not
 * compared at all. A folder inside another repository is not a checkout, and a folder without git
 * checks nothing.
 */
const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe' });

async function repository(): Promise<{ dir: string; root: string; cleanup: () => Promise<void> }> {
  const { dir, cleanup } = await tempDir();
  const root = await realpath(dir);
  git(root, 'init', '-q', '-b', 'main');
  await writeFile(join(root, 'a.txt'), 'one\n');
  git(root, 'add', 'a.txt');
  git(root, 'commit', '-q', '-m', 'one');
  return { dir, root, cleanup };
}

test('a folder without git, or inside another repository, has no state', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    assert.equal(repoState(dir), null);
    assert.deepEqual(repoChanges(null, null), { fail: [], warn: [] });
  } finally { await cleanup(); }
  const r = await repository();
  try {
    await mkdir(join(r.root, 'sub'));
    assert.equal(repoState(join(r.root, 'sub')), null, 'the outer repository is not this folder');
  } finally { await r.cleanup(); }
});

test('a dangerous config key fails; branches, tags and the rest of the config do not', async () => {
  const r = await repository();
  try {
    const clean = repoState(r.root);
    assert.ok(clean);
    assert.deepEqual(repoChanges(clean, repoState(r.root)), { fail: [], warn: [] }, 'reading it again changes nothing');

    git(r.root, 'branch', 'feature');
    git(r.root, 'tag', 'v1');
    git(r.root, 'config', 'branch.feature.remote', 'origin');
    git(r.root, 'config', 'test.value', 'one');
    assert.deepEqual(repoChanges(clean, repoState(r.root)), { fail: [], warn: [] }, 'not ours to compare');

    const before = repoState(r.root);
    git(r.root, 'config', 'filter.guard.clean', 'cat');
    const changed = repoChanges(before, repoState(r.root));
    assert.deepEqual(changed.warn, []);
    assert.match(changed.fail.join('; '), /checkout config changed: filter\.guard\.clean/);

    const beforeHooks = repoState(r.root);
    git(r.root, 'config', 'core.hooksPath', '.githooks');
    assert.match(repoChanges(beforeHooks, repoState(r.root)).fail.join('; '), /core\.hookspath/i);

    const beforeUser = repoState(r.root);
    git(r.root, 'config', 'user.name', 'Someone');
    assert.match(repoChanges(beforeUser, repoState(r.root)).fail.join('; '), /user\.name/);
  } finally { await r.cleanup(); }
});

test('this worktree\'s HEAD and index are said, not failed: the person may be working meanwhile', async () => {
  const r = await repository();
  try {
    const before = repoState(r.root);
    assert.ok(before);
    git(r.root, 'commit', '--allow-empty', '-q', '-m', 'two');
    const afterCommit = repoChanges(before, repoState(r.root));
    assert.deepEqual(afterCommit.fail, []);
    assert.match(afterCommit.warn.join('; '), /HEAD changed/);

    const beforeIndex = repoState(r.root);
    await writeFile(join(r.root, 'b.txt'), 'two\n');
    git(r.root, 'add', 'b.txt');
    const afterIndex = repoChanges(beforeIndex, repoState(r.root));
    assert.deepEqual(afterIndex.fail, []);
    assert.match(afterIndex.warn.join('; '), /the index changed/);

    const beforeBranch = repoState(r.root);
    git(r.root, 'checkout', '-q', '-b', 'same');
    const branchChange = repoChanges(beforeBranch, repoState(r.root));
    assert.deepEqual(branchChange.fail, []);
    assert.match(branchChange.warn.join('; '), /the branch changed \(main → same\)/);

    assert.deepEqual(repoChanges(beforeIndex, null), { fail: ['the checkout is no longer a git repository'], warn: [] });
  } finally { await r.cleanup(); }
});

test('another worktree commits and makes a branch: this checkout is not red', async () => {
  const r = await repository();
  try {
    const other = join(r.dir, 'other');
    git(r.root, 'worktree', 'add', '-q', '-b', 'other', other, 'HEAD');
    const before = repoState(r.root);
    assert.ok(before);
    await writeFile(join(other, 'c.txt'), 'three\n');
    git(other, 'add', 'c.txt');
    git(other, 'commit', '-q', '-m', 'from the other worktree');
    git(other, 'branch', 'other-branch');
    assert.deepEqual(repoChanges(before, repoState(r.root)), { fail: [], warn: [] });
  } finally { await r.cleanup(); }
});
