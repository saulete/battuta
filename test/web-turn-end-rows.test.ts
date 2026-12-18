import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { stateOf, summaryOf, text } from './web-dom.ts';
import type { ChatItem } from '../src/shared/chat.ts';

/**
 * How the chat says a turn ended without finishing: taken over by the next message (a plain row, not
 * an error), stopped, refused by the model (its own words), or failed; and «Te toca» names a refused
 * turn as such, never a bare «Falló».
 */
mock.timers.enable({ apis: ['setInterval'] });
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ChatView } = await import('../web/src/components/chat/index.ts');
const { sessions } = await import('../web/src/sessions.ts');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);

const turn = (id: string, more: Partial<Extract<ChatItem, { kind: 'turn' }>>): ChatItem => ({ kind: 'turn', id, ok: false, subtype: 'cancelled', costUsd: null, durationMs: 1, ...more } as ChatItem);
const draw = async (items: ChatItem[]) => {
  await act(async () => { render(null, box); });
  await act(async () => { render(h(ChatView, { items, cwd: '/w/demo', sessionId: 's1', asks: [] }), box); });
};

afterEach(async () => {
  await act(async () => { render(null, box); });
  sessions.value = [];
});

test('each way a turn ends has its own row: superseded is no error; refused and stopped say so', async () => {
  sessions.value = [summaryOf({ id: 's1' })];
  const rows = [
    { item: turn('t1', { end: 'superseded' }), want: tr('session.superseded'), bad: false },
    { item: turn('t2', { end: 'refused' }), want: tr('session.refused'), bad: true },
    { item: turn('t3', { end: 'stopped' }), want: tr('session.interrupted'), bad: true },
    { item: turn('t4', {}), want: tr('session.turnFailed'), bad: true },
  ];
  for (const r of rows) {
    await draw([r.item]);
    const row = box.querySelector('.row-note');
    assert.ok(row, r.want);
    assert.equal(text(row), r.want);
    assert.equal(row!.classList.contains('bad'), r.bad, `${r.want}: ${r.bad ? 'marked' : 'not marked'} as a problem`);
  }
  assert.equal(tr('session.superseded'), 'Se sustituyó por el mensaje siguiente');
  assert.equal(tr('session.refused'), 'El modelo no quiso responder a este mensaje');
});
