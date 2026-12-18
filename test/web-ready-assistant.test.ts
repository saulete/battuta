import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readyAssistant } from '../web/src/models.ts';

/** One rule for the settings and mail model menus: Claude Code if ready, or if OpenCode is not. */
test('the first ready assistant: Claude Code when it is ready or OpenCode is not', () => {
  assert.equal(readyAssistant(['claude-code', 'opencode']), 'claude-code');
  assert.equal(readyAssistant(['opencode', 'claude-code']), 'claude-code');
  assert.equal(readyAssistant(['opencode']), 'opencode');
  assert.equal(readyAssistant([]), 'claude-code', 'nothing ready: the old default');
});
