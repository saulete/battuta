import { test } from 'node:test';
import { claudeTool } from './claude-tool.ts';
import assert from 'node:assert/strict';
import { settle, stateOf, text } from './web-dom.ts';
import type { ChatItem } from '../src/shared/chat.ts';

/**
 * `file:line` in the chat: the paths of a finished answer open a tab of Ficheros at
 * their line; times, ratios, web addresses and code blocks stay as they are. Drawn in jsdom with
 * made-up text; no session behind it.
 */
const { appState, openFile, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ChatView } = await import('../web/src/components/chat/index.ts');
appState.value = stateOf({ lang: 'es' });

const box = document.createElement('div');
document.body.append(box);
async function draw(items: ChatItem[]) {
  await act(async () => { render(h(ChatView, { items, cwd: '/w/demo', sessionId: 's1', asks: [], model: 'Opus' }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
const answer = (id: string, text: string): ChatItem => ({ kind: 'assistant', id, text, streaming: false });
const refs = () => Array.from(box.querySelectorAll<HTMLButtonElement>('.msg.assistant .path-ref'));

test('the paths of an answer open in Ficheros at their line; what only looks like one stays text', async () => {
  await draw([answer('a1', [
    'El fallo está en `src/app.ts:42:7`, y la llamada en lib/util.py:3.',
    'Ver también [la prueba](test/app.test.ts#L12) y `package.json`.',
    'A las 10:42, con un ratio 3:2, en localhost:3000 y https://example.com/a.ts:3. Node.js 18.',
    '',
    '```',
    'src/inside-a-block.ts:9',
    '```',
  ].join('\n'))]);
  assert.deepEqual(refs().map((b) => text(b)), ['src/app.ts:42:7', 'lib/util.py:3', 'la prueba', 'package.json']);
  assert.ok(refs().every((b) => b.title === t.value('session.openInFiles')));
  assert.equal(box.querySelector('pre')?.querySelector('.path-ref'), null, 'a code block stays as it is');
  assert.ok(box.querySelector('a[href^="https://example.com"]'), 'a web address stays a web link');
  assert.equal(box.querySelector('a[href="test/app.test.ts#L12"]'), null, 'a link to a file is no longer a broken web link');

  await act(async () => { refs()[0]!.click(); });
  assert.deepEqual(openFile.value, { path: 'src/app.ts', line: 42, col: 7, to: 'session:s1' });
  assert.equal(location.hash, '#/session/s1/files');
  await act(async () => { refs()[2]!.click(); });
  assert.deepEqual(openFile.value, { path: 'test/app.test.ts', line: 12, to: 'session:s1' });
  await act(async () => { refs()[3]!.click(); });
  assert.deepEqual(openFile.value, { path: 'package.json', to: 'session:s1' });
  render(null, box);
});

test('an absolute path inside the folder opens; one outside it says so and opens nothing', async () => {
  openFile.value = null;
  await draw([answer('a1', 'Mira `/w/demo/src/a.ts:5` y `/etc/other/b.ts:1` y `../fuera/c.ts:2`.')]);
  await act(async () => { refs()[0]!.click(); });
  assert.deepEqual(openFile.value, { path: 'src/a.ts', line: 5, to: 'session:s1' });
  openFile.value = null;
  await act(async () => { refs()[1]!.click(); });
  assert.equal(openFile.value, null, 'outside the folder: nothing');
  await act(async () => { refs()[2]!.click(); });
  assert.equal(openFile.value, null, 'above the folder: nothing');
  render(null, box);
});

test('a line Grep found opens at that line', async () => {
  await draw([
    { kind: 'tool', id: 'g1', ...claudeTool('Grep', { pattern: 'todo', output_mode: 'content', '-n': true }), running: false, result: { text: 'src/app.ts:42:// todo: fix\nlib/x.py:7:# todo', isError: false } } as ChatItem,
  ]);
  await act(async () => { (box.querySelector('.tool-row .ds-icon-btn') as HTMLButtonElement).click(); });
  const found = Array.from(box.querySelectorAll<HTMLButtonElement>('.found .ds-btn--link'));
  assert.equal(found.length, 2);
  await act(async () => { found[1]!.click(); });
  assert.deepEqual(openFile.value, { path: 'lib/x.py', line: 7, to: 'session:s1' });
  render(null, box);
});
