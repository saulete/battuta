import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shortTitle, commandTitle, SHORT_TITLE_MAX } from '../src/shared/tool-view.ts';
import { viewFromAcp } from '../src/engine/acp/translate.ts';
import { claudeToolCall } from '../src/engine/claude-tools.ts';

/**
 * A short title for a long command: one piece for both assistants. The description the
 * assistant gives; without one, the first line of the command, with «…» when there is more. Never
 * the whole script.
 */
const script = 'set -e\ncd src\nfor f in *.ts; do\n  echo $f\ndone';

test('the description comes first, in one line', () => {
  assert.equal(shortTitle(script, 'Lista los ficheros de src'), 'Lista los ficheros de src');
  assert.equal(shortTitle(script, '  Lista\n  y cuenta  '), 'Lista…', 'a description of several lines: its first one');
});

test('without a description: the first line of the command, «…» when there is more', () => {
  assert.equal(shortTitle(script), 'set -e…');
  assert.equal(shortTitle(script, '   '), 'set -e…', 'an empty description is none');
  assert.equal(shortTitle('\n\n  npm test  \n'), 'npm test', 'one line, trimmed: whole');
  assert.equal(shortTitle('ls -la'), 'ls -la');
  assert.equal(shortTitle(''), '');
  assert.equal(shortTitle(undefined), '');
});

test('a single very long line is cut with «…»', () => {
  const long = `python3 -c "${'x'.repeat(400)}"`;
  const t = shortTitle(long);
  assert.equal(t.length, SHORT_TITLE_MAX + 1);
  assert.ok(t.endsWith('…'));
});

test('both assistants give the description in the same field, so one piece titles both', () => {
  // Claude Code: Bash's own `description`.
  const cc = claudeToolCall('Bash', { command: script, description: 'Lista los ficheros de src' });
  assert.equal(commandTitle(cc), 'Lista los ficheros de src');
  // OpenCode: its bash tool's `description`, in ACP's raw input.
  const oc = viewFromAcp({ kind: 'execute', title: 'Lista los ficheros de src', rawInput: { command: script, description: 'Lista los ficheros de src' } });
  assert.equal(oc.detail?.description, 'Lista los ficheros de src');
  assert.equal(commandTitle(oc), 'Lista los ficheros de src');
  // Without one, either way: the first line.
  assert.equal(commandTitle(viewFromAcp({ kind: 'execute', title: 'sh', rawInput: { command: script } })), 'set -e…');
  assert.equal(commandTitle(claudeToolCall('Bash', { command: script })), 'set -e…');
});

test('OpenCode: the description is kept through an update that does not repeat it', () => {
  const first = viewFromAcp({ kind: 'execute', title: 'x', rawInput: { command: 'ls', description: 'Mira la carpeta' } });
  const later = viewFromAcp({ kind: 'execute', title: 'x', rawInput: { command: 'ls' } }, first);
  assert.equal(later.detail?.description, 'Mira la carpeta');
});
