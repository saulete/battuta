import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_ASSISTANT, LEGACY_ASSISTANT, firstReadyAssistant, savedAssistant } from '../src/shared/assistants.ts';

/**
 * Two facts that are Claude Code today: what a record saved without an assistant means (history,
 * never changes) and what something new is made with when none is chosen or ready (may change).
 */
test('a record saved without an assistant is Claude Code\'s; an empty one stays empty, as `??` reads it', () => {
  assert.equal(savedAssistant(undefined), 'claude-code');
  assert.equal(savedAssistant(null), 'claude-code');
  assert.equal(savedAssistant(''), '', 'not filled in: the schemas set it aside, or it is shown as it is');
  assert.equal(savedAssistant('opencode'), 'opencode');
  assert.equal(savedAssistant('claude-code'), 'claude-code');
  assert.equal(savedAssistant('a-third-one'), 'a-third-one', 'one this Battuta does not know is not taken for Claude Code');
});

test('something new takes the first ready assistant, else the default', () => {
  assert.equal(firstReadyAssistant(undefined), 'claude-code');
  assert.equal(firstReadyAssistant([]), 'claude-code');
  assert.equal(firstReadyAssistant(['opencode']), 'opencode');
  assert.equal(firstReadyAssistant(['opencode', 'claude-code']), 'opencode');
});

test('today both are Claude Code; they are two names because only the default may change', () => {
  assert.equal(LEGACY_ASSISTANT, 'claude-code');
  assert.equal(DEFAULT_ASSISTANT, 'claude-code');
});
