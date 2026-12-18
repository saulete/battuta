import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import type { SessionSummary } from '../src/shared/api.ts';

/**
 * Messages from another session are formatted like the engine's answers, with the same
 * sanitiser; what the person writes shows as written. Drawn in jsdom against a fake server.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t, go } = await import('../web/src/store.ts');
const { sessions } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SessionPane } = await import('../web/src/screens/SessionPane.tsx');
appState.value = stateOf({ lang: 'es' });
const box = document.createElement('div');
document.body.append(box);
const SID = 's1';

async function flush() { for (let i = 0; i < 8; i++) await act(async () => { await settle(); }); }
async function open(items: ChatItem[], s: SessionSummary = summaryOf({ id: SID, state: 'idle' })) {
  await act(async () => { render(null, box); });
  sessions.value = [s];
  server.routes[`GET /api/sessions/${s.id}`] = { summary: s, items, seq: 1 };
  await act(async () => { go('session', s.id); });
  await settle();
  await act(async () => { render(h(SessionPane, { sessionId: s.id, activeWork: null, workTabs: [], splitNarrow: false, onSelectWork: () => {}, onOpenSession: () => {} }), box); });
  await flush();
}
const bubbles = () => [...box.querySelectorAll<HTMLElement>('.peer-msg, .msg.user')];

test('a message from another session is formatted and says where it comes from; the person\'s stays as written', async () => {
  await open([
    { kind: 'user', id: 'u1', text: '# Encargo\n\n- uno\n- dos\n\n```\ncódigo\n```', origin: 'peer', fromName: 'coord', pending: false },
    { kind: 'user', id: 'u2', text: '# no es un título\n**tal cual**', origin: 'human', pending: false },
  ]);
  const [peer, mine] = bubbles();
  assert.ok(peer && mine);
  assert.ok(peer.classList.contains('peer-msg'), 'its own card, apart from the person\'s');
  assert.ok(text(peer).includes(t.value('session.peerFrom', { name: 'coord' })));
  assert.equal(peer.querySelector('h1')?.textContent, 'Encargo');
  assert.equal(peer.querySelectorAll('li').length, 2);
  assert.ok(peer.querySelector('pre code'));
  assert.equal(mine.querySelector('h1, strong'), null);
  assert.ok(text(mine.querySelector('.bubble')!).includes('# no es un título'));
  assert.ok(text(mine.querySelector('.bubble')!).includes('**tal cual**'));
});

test('a message from another session goes through the same cleaning as the answers', async () => {
  await open([
    { kind: 'user', id: 'u1', text: 'Hola <script>window.__peer = 1</script><img src="x" onerror="window.__peer = 2"> <a href="javascript:alert(1)">x</a>', origin: 'peer', fromName: 'hija', pending: false },
  ]);
  const [peer] = bubbles();
  assert.ok(peer);
  assert.equal(peer.querySelector('script'), null);
  assert.equal(peer.querySelector('[onerror]'), null);
  assert.ok(![...peer.querySelectorAll('a')].some((a) => (a.getAttribute('href') ?? '').startsWith('javascript:')));
  assert.equal((window as unknown as { __peer?: number }).__peer, undefined);
});

test('one still on its way is formatted too, and an outside image in it is not loaded', async () => {
  await open([{ kind: 'user', id: 'u1', text: '**ya** ![x](https://example.com/x.png)', origin: 'peer', fromName: 'coord', pending: true }]);
  const [peer] = bubbles();
  assert.ok(peer);
  assert.ok(peer.classList.contains('pending'));
  assert.equal(peer.querySelector('strong')?.textContent, 'ya');
  assert.ok(![...peer.querySelectorAll('img')].some((i) => (i.getAttribute('src') ?? '').startsWith('https://')));
});
