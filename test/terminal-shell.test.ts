import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isShell } from '../src/shared/terminal.ts';

/**
 * When closing a terminal asks first: only when something other than the shell runs.
 * node-pty gives the name; on Windows it always gives the shell, so there the question never comes.
 */
test('the shell itself needs no question; anything else does', () => {
  for (const s of ['zsh', '/bin/zsh', 'bash', '-bash', '/usr/local/bin/fish', 'sh', 'pwsh', 'powershell.exe', 'cmd.exe', 'C:\\Windows\\cmd.exe']) {
    assert.equal(isShell(s), true, s);
  }
  for (const s of ['node', 'npm run dev', 'python3', 'vim', 'docker', 'go']) {
    assert.equal(isShell(s), false, s);
  }
  assert.equal(isShell(''), true, 'nothing known: no question');
});
