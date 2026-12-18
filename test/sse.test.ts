import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSse } from '../web/src/sse.ts';
import { backoffSeconds } from '../src/shared/backoff.ts';
import { claudeTool } from './claude-tool.ts';

test('parses complete messages and keeps the unfinished rest', () => {
  const { messages, rest } = parseSse('id: 3\nevent: ui\ndata: {"a":1}\n\n: keep-alive\n\nevent: hello\ndata: {}\n\nid: 4\nevent: ui\nda');
  assert.deepEqual(messages, [{ id: '3', event: 'ui', data: '{"a":1}' }, { event: 'hello', data: '{}' }]);
  assert.equal(rest, 'id: 4\nevent: ui\nda');
});

test('reconnect back-off goes 1, 2, 4… and stops at 30 s', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map(backoffSeconds), [1, 2, 4, 8, 16, 30, 30]);
});

test('tool cards show paths relative to the session folder', async () => {
  const { relativeTo, toolLine } = await import('../web/src/format.ts');
  assert.equal(relativeTo('/w/repo', '/w/repo/src/a.ts'), 'src/a.ts');
  assert.equal(relativeTo('/w/repo/', '/w/repo/a.ts'), 'a.ts');
  assert.equal(relativeTo('/w/repo', '/w/repository/a.ts'), '/w/repository/a.ts');
  assert.equal(relativeTo('C:\\w\\repo', 'C:\\w\\repo\\a.ts'), 'a.ts');
  assert.equal(toolLine(claudeTool('Read', { file_path: '/w/repo/README.md' }), '/w/repo'), 'README.md');
  assert.equal(toolLine(claudeTool('Bash', { command: 'ls -la' }), '/w/repo'), 'ls -la');
});
