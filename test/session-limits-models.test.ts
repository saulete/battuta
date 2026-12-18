import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstAllowed, modelAllowed } from '../src/shared/session-limits.ts';

/**
 * The models a project's limits allow (docs/spec.md, «Los límites de un proyecto»): Battuta's
 * references `<provider>/<model>`, compared as the reference that answers (`storedRef`). A session
 * with no model named is never one the limits allowed.
 */

test('modelAllowed: no list allows any model, even none named', () => {
  assert.equal(modelAllowed('claude/claude-opus-5', null), true);
  assert.equal(modelAllowed(undefined, null), true);
});

test('modelAllowed: same provider and model; another provider or model is not', () => {
  const list = ['claude/claude-opus-5', 'mistral/mistral-large'];
  assert.equal(modelAllowed('claude/claude-opus-5', list), true);
  assert.equal(modelAllowed('mistral/mistral-large', list), true);
  assert.equal(modelAllowed('claude/claude-sonnet-5', list), false);
  assert.equal(modelAllowed('openai/mistral-large', list), false, 'the same name from another provider is another place');
  assert.equal(modelAllowed(null, list), false, 'the assistant\'s own default is not a model the limits named');
  assert.equal(modelAllowed('claude/claude-opus-5', []), false, 'an empty list allows none');
});

test('modelAllowed: a reference without provider is Claude\'s; both sides go by the reference that answers', () => {
  assert.equal(modelAllowed('claude-opus-5', ['claude/claude-opus-5']), true);
  const canon = (r: string) => r.replace('claude-opus-5-20261101', 'claude-opus-5');
  assert.equal(modelAllowed('claude/claude-opus-5-20261101', ['claude/claude-opus-5'], canon), true);
  assert.equal(modelAllowed('claude/claude-opus-5', ['claude/claude-opus-5-20261101'], canon), true);
});

test('firstAllowed: the first the assistant serves, in the limits\' order; none, null', () => {
  const list = ['ollama/llama-4', 'claude/claude-opus-5', 'mistral/mistral-large'];
  assert.equal(firstAllowed(list, (p) => p !== 'ollama'), 'claude/claude-opus-5');
  assert.equal(firstAllowed(list, (p) => p === 'mistral'), 'mistral/mistral-large');
  assert.equal(firstAllowed(list, () => false), null);
});
