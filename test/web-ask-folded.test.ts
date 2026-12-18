import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ChatItem } from '../src/shared/chat.ts';

/**
 * A permission already answered stays in the chat as one folded line: its icon, its short sentence
 * and how it ended. Tapping it unfolds the call's detail; a permission still waiting keeps the full
 * card. Spanish and English.
 */
fakeServer(EMPTY_STATE_ROUTES);
const { appState } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Item } = await import('../web/src/components/chat/Item.tsx');
const box = document.createElement('div');
document.body.append(box);

const item = (status: Extract<ChatItem, { kind: 'ask' }>['status']): Extract<ChatItem, { kind: 'ask' }> => ({
  kind: 'ask', id: 'p1', ask: 'permission', toolName: 'Write',
  input: { file_path: '/w/notas.md', content: 'hola' },
  toolCall: { kind: 'edit', title: 'Write', locations: [{ path: '/w/notas.md' }], content: [{ type: 'diff', path: '/w/notas.md', oldText: null, newText: 'hola' }] },
  rule: null, acceptEdits: false, status, note: 'no gracias',
});

const Chat = (p: { item: ChatItem }) => h(Item as never, { item: p.item, cwd: '/w', sessionId: 's1', asks: [], model: null } as never);

const draw = async (status: Extract<ChatItem, { kind: 'ask' }>['status']) => {
  await act(async () => {
    render(h(Chat, { item: item(status) }), box);
  });
};

for (const [lang, allowed, denied, phrase] of [
  ['es', 'Permitido', 'Denegado', 'Quiere escribir notas.md.'],
  ['en', 'Allowed', 'Denied', 'Wants to write notas.md.'],
] as const) {
  test(`an answered permission is one folded line, an allowed one and a denied one (${lang})`, async () => {
    appState.value = stateOf({ lang });
    await draw('denied');
    assert.match(text(box), new RegExp(phrase.replace(/\./g, '\\.')));
    assert.match(text(box), new RegExp(denied));
    assert.ok(box.querySelector('.ask-fold'), 'folded');
    assert.ok(box.querySelector('[data-icon="lock"]'), 'with its icon');
    assert.equal(box.querySelector('.ask-input'), null, 'the detail is not shown');
    assert.equal(box.querySelector('.ask-fold-head')!.getAttribute('aria-expanded'), 'false');

    await act(async () => { box.querySelector<HTMLButtonElement>('.ask-fold-head')!.click(); });
    assert.equal(box.querySelector('.ask-fold-head')!.getAttribute('aria-expanded'), 'true');
    assert.ok(box.querySelector('.ask-input'), 'tapping it shows the call');
    assert.match(text(box), /no gracias/, 'and the note');

    await draw('allowed-always');
    assert.match(text(box), new RegExp(allowed));
    await act(async () => { render(null, box); });
  });
}
