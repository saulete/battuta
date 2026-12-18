import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, stateOf } from './web-dom.ts';

/**
 * The page reads a session, proposal or provider from an older server, without an assistant, as
 * Claude Code's: what it offers, its name, its switch and whom a provider serves.
 */
fakeServer({});
const { appState } = await import('../web/src/store.ts');
const { can, assistantName, assistantOff } = await import('../web/src/assistants.ts');
const { proposerAssistant } = await import('../web/src/session-proposal-actions.ts');
const { servesOf } = await import('../web/src/models.ts');

const table = { 'claude-code': { remoteControl: true }, opencode: { remoteControl: false } };

test('a session without an assistant is Claude Code\'s: its capabilities, its name and its switch', () => {
  assert.equal(can({}, 'remoteControl', table), true);
  assert.equal(can({ assistant: 'opencode' }, 'remoteControl', table), false);
  assert.equal(assistantName({}), 'Claude Code');
  assert.equal(assistantName({ assistant: 'opencode' }), 'OpenCode');
  appState.value = stateOf({ lang: 'es', claudeCode: { on: false, chosen: true, forced: false } });
  assert.equal(assistantOff({}), true, 'Claude Code turned off turns off a session without an assistant');
  appState.value = stateOf({ lang: 'es', claudeCode: { on: true, chosen: true, forced: false } });
  assert.equal(assistantOff({}), false);
});

test('a proposal whose session is unknown or has no assistant starts with Claude Code; a provider without the field serves Claude Code', () => {
  assert.equal(proposerAssistant({ sessionId: 'gone' }), 'claude-code');
  assert.deepEqual(servesOf({}), ['claude-code']);
  assert.deepEqual(servesOf({ assistants: ['opencode'] }), ['opencode']);
});
