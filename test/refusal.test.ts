import { test } from 'node:test';
import assert from 'node:assert/strict';
import { moduleOf, refusal, refusalDetail } from '../web/src/builder/refusal.ts';

/** The server's refusals in words: every code the API can send has its key, and a module says which. */
test('the codes of a recipe and a module have their own words', () => {
  assert.equal(refusal('recipe-cannot-launch'), 'recipes.run.cannot');
  assert.equal(refusal('recipe-name-taken'), 'recipes.run.nameTaken');
  assert.equal(refusal('bad-folder'), 'routines.new.errNotProject');
  assert.equal(refusal('no-prompt'), 'routines.new.errPrompt');
  assert.equal(refusal('empty-prompt'), 'routines.new.errPrompt');
  assert.equal(refusal('already-saved'), 'routines.editForm.alreadySaved');
  assert.equal(refusal('not-found'), 'routines.editForm.failed');
  assert.equal(refusal('not-found', { notFound: 'recipes.editor.err.notFound' }), 'recipes.editor.err.notFound');
  assert.equal(refusal('module_disabled', { module: 'recipes' }), 'recipes.run.off');
  assert.equal(refusal('module_disabled', { module: 'worktrees' }), 'routines.editForm.worktreesOff');
  assert.equal(refusal('module_disabled', { module: 'library' }), 'library.proposal.moduleOff');
  assert.equal(refusal('module_disabled', { module: 'other' }), 'routines.editForm.failed');
});

test('a module and the detail of missing recipe data', () => {
  assert.equal(moduleOf({ body: { module: 'recipes' } }), 'recipes');
  assert.equal(moduleOf({ body: {} }), undefined);
  assert.equal(moduleOf(new Error('no body')), undefined);
  assert.equal(refusalDetail('recipe-missing: Cliente, Tipo'), 'Cliente, Tipo');
  assert.equal(refusalDetail('invalid'), 'invalid');
});
