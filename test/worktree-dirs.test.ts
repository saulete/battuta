import { test } from 'node:test';
import assert from 'node:assert/strict';
import { throughWorktreeDir, worktreeBranchOf, worktreeDirOf } from '../src/shared/worktree-dirs.ts';

/**
 * The folders of worktrees inside a project, one list for all (spec 6): Battuta's own
 * (`.battuta-worktrees`), Claude Code's (`.claude/worktrees`) and a plain `.worktrees`, which
 * Entregables also takes as one when a document's folder was not marked as a worktree.
 */

test('a folder under a folder of worktrees, Battuta\'s or another, by its parts', () => {
  assert.equal(throughWorktreeDir('.battuta-worktrees/rama'), true);
  assert.equal(throughWorktreeDir('.battuta-worktrees/rama/pkg'), true);
  assert.equal(throughWorktreeDir('.claude/worktrees/rama'), true);
  assert.equal(throughWorktreeDir('.worktrees/rama'), true);
  assert.equal(throughWorktreeDir('.claude\\worktrees\\rama'), true, 'Windows separators');
  assert.equal(throughWorktreeDir('docs/rama'), false);
  assert.equal(throughWorktreeDir('x.battuta-worktrees/rama'), false, 'a name that only ends the same');
  assert.equal(throughWorktreeDir('.claude/settings'), false);
  assert.equal(throughWorktreeDir(''), false);
});

test('its folder and name, and the branch it was made on', () => {
  assert.deepEqual(worktreeDirOf('.battuta-worktrees/rama/pkg'), { dir: '.battuta-worktrees', name: 'rama' });
  assert.deepEqual(worktreeDirOf('.claude/worktrees/rama'), { dir: '.claude/worktrees', name: 'rama' });
  assert.equal(worktreeDirOf('src/rama'), null);
  assert.equal(worktreeBranchOf('.battuta-worktrees', 'rama'), 'battuta/rama');
  assert.equal(worktreeBranchOf('.claude/worktrees', 'rama'), 'worktree-rama');
});
