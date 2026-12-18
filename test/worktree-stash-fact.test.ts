import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stashFact } from '../web/src/worktree-facts.ts';
import { makeT } from '../src/shared/i18n/t.ts';

test('a parked worktree mentions the stashes of its branch: one or several; none, or not parked, says nothing', () => {
  const t = makeT('es');
  assert.equal(stashFact(t, { parked: true, stashes: 1 }), 'hay un stash de su rama (no se pierde al quitar el worktree)');
  assert.equal(stashFact(t, { parked: true, stashes: 3 }), 'hay 3 stashes de su rama (no se pierden al quitar el worktree)');
  assert.equal(stashFact(t, { parked: true, stashes: 0 }), null);
  assert.equal(stashFact(t, { parked: true }), null, 'an older server sends no count');
  assert.equal(stashFact(t, { parked: false, stashes: 2 }), null, 'only on a parked worktree');
});
