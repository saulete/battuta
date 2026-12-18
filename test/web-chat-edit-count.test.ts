import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { toolItem } from './claude-tool.ts';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { madeChange } from '../src/shared/tool-view.ts';
import type { ChatItem } from '../src/shared/chat.ts';

/**
 * «Cambió un fichero (+42 −0)» counts only the changes that were made: an edit still waiting for
 * permission, refused, or cut short by the end of the turn changed nothing. The same for every
 * assistant (the neutral view), and the same rule for the chat's row and the details drawer.
 */
mock.timers.enable({ apis: ['setInterval'] });
fakeServer(EMPTY_STATE_ROUTES);
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ChatView } = await import('../web/src/components/chat/index.ts');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);

async function draw(items: ChatItem[]) {
  await act(async () => { render(null, box); });
  await act(async () => { render(h(ChatView, { items, cwd: '/w/demo', sessionId: 's1', asks: [] }), box); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
}
afterEach(async () => { await act(async () => { render(null, box); }); });

const write = (id: string, lines: number) => toolItem(id, 'Write', { file_path: `/w/demo/${id}.md`, content: Array.from({ length: lines }, (_, i) => `line ${i}`).join('\n') });
const waiting = (id: string, lines: number): ChatItem => { const { result: _, ...x } = write(id, lines); return { ...x, running: true }; };
const refused = (id: string, lines: number): ChatItem => ({ ...write(id, lines), result: { text: 'The user denied this', isError: true } });
const cut = (id: string, lines: number): ChatItem => { const { result: _, ...x } = write(id, lines); return { ...x, running: false }; };
const read = (id: string) => toolItem(id, 'Read', { file_path: `/w/demo/${id}.md` });
const head = () => text(box.querySelector('.tool-group .group-head'));

test('an edit waiting for permission is not counted as a change', async () => {
  await draw([read('r1'), waiting('acta', 42)]);
  assert.doesNotMatch(head(), /cambió/i, 'nothing changed yet');
  assert.doesNotMatch(head(), /\+42/);
});

test('a refused edit, or one the turn cut short, is not counted; a made one is, with its own lines', async () => {
  await draw([read('r1'), refused('a', 42), cut('b', 7), write('c', 3)]);
  assert.match(head(), new RegExp(tr('session.didEdit1', { added: 3, removed: 0 }).replace(/[()+]/g, '\\$&'), 'i'));
});

test('the rule, alone: only a call that answered without an error made its change', () => {
  assert.equal(madeChange(write('c', 3) as never)?.added, 3);
  for (const x of [waiting('a', 3), refused('b', 3), cut('d', 3)]) assert.equal(madeChange(x as never), null);
  assert.equal(madeChange(read('r1') as never), null, 'a read changes nothing');
});
