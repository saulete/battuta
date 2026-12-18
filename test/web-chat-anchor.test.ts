import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle, stateOf } from './web-dom.ts';
import * as preact from 'preact';
import { act } from 'preact/test-utils';
import type { ChatItem } from '../src/shared/chat.ts';

/** «Ver en el chat» with an old item: the chat shows what it needs to reach it, then clears the anchor. */
const { appState, chatAnchor } = await import('../web/src/store.ts');
const { ChatView } = await import('../web/src/components/chat/index.ts');
appState.value = stateOf({ lang: 'es' });
const box = document.createElement('div');
document.body.append(box);
async function flush() { for (let i = 0; i < 5; i++) await act(async () => { await settle(); }); }
afterEach(async () => { await act(async () => { preact.render(null, box); }); chatAnchor.value = null; });

test('an anchor older than the page shown loads it and clears once it is on screen', async () => {
  const items: ChatItem[] = Array.from({ length: 160 }, (_, i) => ({ kind: 'assistant', id: `i${i}`, text: `respuesta ${i}`, streaming: false }));
  chatAnchor.value = { sessionId: 's1', itemId: 'i0' };
  await act(async () => { preact.render(preact.h(ChatView, { items, cwd: '/w/demo', sessionId: 's1', asks: [] }), box); });
  await flush();
  assert.ok(box.querySelector('[data-item-id="i0"]'), 'the first item is shown');
  assert.equal(chatAnchor.value, null);
});
