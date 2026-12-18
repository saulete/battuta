import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { SessionSummary } from '../src/shared/api.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import { addLocalUser } from '../src/shared/chat.ts';

/**
 * Battuta's own message in a chat: «Mensaje de Battuta», never also «Aviso automático»;
 * Claude Code's own notices keep theirs; a session called «Battuta» is a session.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t, go } = await import('../web/src/store.ts');
const { sessions } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SessionPane } = await import('../web/src/screens/SessionPane.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);

async function open(s: SessionSummary, items: ChatItem[]) {
  await act(async () => { render(null, box); });
  sessions.value = [s];
  server.routes[`GET /api/sessions/${s.id}`] = { summary: s, items, seq: 1 };
  await act(async () => { go('session', s.id); });
  await settle();
  await act(async () => { render(h(SessionPane, { sessionId: s.id, activeWork: null, workTabs: [], splitNarrow: false, onSelectWork: () => {}, onOpenSession: () => {} }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}

test('Battuta’s message says so once; an automatic notice keeps its own line', async () => {
  const items: ChatItem[] = [
    ...addLocalUser([], 'b1', 'Battuta va a reiniciarse.', undefined, true).map((x) => ({ ...x, pending: false }) as ChatItem),
    { kind: 'user', id: 'c1', text: '[Request interrupted by user]', origin: 'system', pending: false },
  ];
  await open(summaryOf({ id: 'one' }), items);
  const all = text(box);
  assert.equal(all.split(tr('session.fromBattuta')).length - 1, 1, 'one «Mensaje de Battuta»');
  assert.equal(all.split(tr('session.system')).length - 1, 1, 'one «Aviso automático», on its own notice');
});

test('a session called «Battuta» answering to another is that session, not Battuta', () => {
  const [item] = addLocalUser([], 'p1', 'Hecho', 'Battuta');
  assert.deepEqual([item!.kind, (item as { origin: string }).origin, (item as { battuta?: true }).battuta], ['user', 'peer', undefined]);
});
