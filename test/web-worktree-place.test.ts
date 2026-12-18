import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inWorktree, placeOf, worktreeLabel } from '../web/src/format.ts';

/**
 * Where a session works, on screen: a worktree in Battuta's folder (`.battuta-worktrees/<name>`, on
 * `battuta/<name>`) or in Claude Code's (`.claude/worktrees/<name>`, on `worktree-<name>`) is a
 * worktree, named by the branch it was made on; never a name made up with the wrong prefix.
 */

test('a worktree in Battuta\'s folder or in Claude Code\'s is a worktree; a subfolder of the project is not', () => {
  assert.equal(inWorktree({ cwd: '/w/demo/.battuta-worktrees/rama', projectPath: '/w/demo' }), true);
  assert.equal(inWorktree({ cwd: '/w/demo/.battuta-worktrees/rama/pkg', projectPath: '/w/demo' }), true);
  assert.equal(inWorktree({ cwd: '/w/demo/.claude/worktrees/rama', projectPath: '/w/demo' }), true);
  assert.equal(inWorktree({ cwd: 'C:\\W\\Demo\\.battuta-worktrees\\rama', projectPath: 'c:/w/demo' }), true);
  assert.equal(inWorktree({ cwd: '/w/demo/docs', projectPath: '/w/demo' }), false);
  assert.equal(inWorktree({ cwd: '/w/demo', projectPath: '/w/demo' }), false);
});

test('its place is the branch it was made on', () => {
  assert.equal(placeOf({ cwd: '/w/demo', projectPath: '/w/demo' }), 'main');
  assert.equal(placeOf({ cwd: '/w/demo/.battuta-worktrees/rama', projectPath: '/w/demo' }), 'battuta/rama');
  assert.equal(placeOf({ cwd: '/w/demo/.battuta-worktrees/rama/pkg', projectPath: '/w/demo' }), 'battuta/rama', 'a project in a subfolder');
  assert.equal(placeOf({ cwd: '/w/demo/.claude/worktrees/rama', projectPath: '/w/demo' }), 'worktree-rama');
  assert.equal(placeOf({ cwd: 'C:\\W\\Demo\\.battuta-worktrees\\rama', projectPath: 'c:/w/demo' }), 'battuta/rama');
  // One git joined elsewhere: its folder's name, as before.
  assert.equal(placeOf({ cwd: '/w/demo-rama', projectPath: '/w/demo' }), 'worktree-demo-rama');
});

test('a routine run\'s worktree, by its folder', () => {
  assert.equal(worktreeLabel('/w/demo/.battuta-worktrees/informe-1a2b'), 'battuta/informe-1a2b');
  assert.equal(worktreeLabel('/w/demo/.claude/worktrees/informe-1a2b'), 'worktree-informe-1a2b');
  assert.equal(worktreeLabel('C:\\w\\demo\\.battuta-worktrees\\x'), 'battuta/x');
});
