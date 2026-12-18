import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mainBusyBy, type MainOccupants } from '../src/core/placement.ts';

const P = '/repo';
const base = (o: Partial<MainOccupants>): MainOccupants => ({ path: P, battuta: [], outside: [], mainDirty: false, ...o });

test('a sleeping or idle session that left nothing half done does not occupy main', () => {
  assert.equal(mainBusyBy(base({ battuta: [{ cwd: P, name: 'a', status: 'open', state: 'dormant' }, { cwd: P, name: 'b', status: 'open', state: 'idle' }] })), null);
  assert.equal(mainBusyBy(base({ outside: [{ cwd: P, name: 'ide', status: 'idle' }] })), null);
});

test('a session working in main occupies it: a turn running, starting or waiting for a permission', () => {
  for (const state of ['running', 'starting', 'requires_action']) {
    assert.equal(mainBusyBy(base({ battuta: [{ cwd: P, name: 'x', status: 'open', state }] })), 'x');
  }
  assert.equal(mainBusyBy(base({ outside: [{ cwd: P, name: null, status: 'busy' }] })), '');
  assert.equal(mainBusyBy(base({ outside: [{ cwd: P, name: 'term', status: 'waiting' }] })), 'term');
});

test('unsaved work in main counts while another session is open there', () => {
  assert.equal(mainBusyBy(base({ mainDirty: true, battuta: [{ cwd: P, name: 'a', status: 'open', state: 'dormant' }] })), 'a');
  assert.equal(mainBusyBy(base({ mainDirty: true, outside: [{ cwd: P, name: 'ide', status: 'idle' }] })), 'ide');
  assert.equal(mainBusyBy(base({ mainDirty: true })), null);
});

test('sessions in a worktree, closed ones or in another project do not count', () => {
  assert.equal(mainBusyBy(base({ mainDirty: true, battuta: [
    { cwd: `${P}/.claude/worktrees/w`, name: 'wt', status: 'open', state: 'running' },
    { cwd: P, name: 'closed', status: 'closed', state: 'closed' },
    { cwd: '/other', name: 'other', status: 'open', state: 'running' },
  ] })), null);
});
