import { test } from 'node:test';
import assert from 'node:assert/strict';
import { proposalAssistant, proposalChoiceProblem } from '../src/core/session-proposals.ts';

/**
 * A proposed session starts with the assistant of the session that proposed it, unless the
 * card names one: never the default of the moment, which may be another one.
 */
test('the proposer\'s assistant when the card names none', () => {
  assert.equal(proposalAssistant({}, { assistant: 'opencode' }), 'opencode');
  assert.equal(proposalAssistant({}, { assistant: 'claude-code' }), 'claude-code');
});

test('the card\'s when it names one', () => {
  assert.equal(proposalAssistant({ assistant: 'claude-code' }, { assistant: 'opencode' }), 'claude-code');
});

test('a proposer from before assistants (none said) is Claude Code\'s', () => {
  assert.equal(proposalAssistant({}, {}), 'claude-code');
});

/** What the server refuses before launching with the proposer's assistant. */
const servesOpencode = (provider: string) => provider === 'openrouter';

test('OpenCode: no model (it chooses), its free models and a provider that serves it go', () => {
  assert.equal(proposalChoiceProblem('opencode', {}, servesOpencode), null);
  assert.equal(proposalChoiceProblem('opencode', { model: 'opencode/big-pickle' }, servesOpencode), null);
  assert.equal(proposalChoiceProblem('opencode', { model: 'openrouter/glm-5' }, servesOpencode), null);
});

test('OpenCode: a model of Claude Code\'s or of a provider that does not serve it is refused', () => {
  assert.equal(proposalChoiceProblem('opencode', { model: 'claude/opus' }, servesOpencode), 'assistant-model', 'a page from before sends Claude\'s default');
  assert.equal(proposalChoiceProblem('opencode', { model: 'ollama/llama3' }, servesOpencode), 'assistant-model');
});

test('OpenCode: ultracode is Claude Code\'s; a new worktree Battuta makes for it', () => {
  assert.equal(proposalChoiceProblem('opencode', { worktree: 'pruebas-ab12' }, servesOpencode), null);
  assert.equal(proposalChoiceProblem('opencode', { ultracode: true }, servesOpencode), 'not-for-assistant');
});

test('Claude Code: nothing refused here (its models are checked as before, «model-unavailable»)', () => {
  assert.equal(proposalChoiceProblem('claude-code', { model: 'opencode/big-pickle' }, servesOpencode), null);
  assert.equal(proposalChoiceProblem('claude-code', { model: 'claude/opus', worktree: 'x', ultracode: true }, servesOpencode), null);
});
