import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { buttons, failure, fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import type { SessionSummary } from '../src/shared/api.ts';

/**
 * A message of the person on its way: «Cancelar» and «Editar» while the session has not taken
 * it; nothing on one taken, delivered, or from another session. «Editar» puts the text in the box
 * only once it was withdrawn. Drawn in jsdom against a fake server.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t, go } = await import('../web/src/store.ts');
const { sessions } = await import('../web/src/sessions.ts');
const { drafts } = await import('../web/src/catalog.ts');
const { toast } = await import('../web/src/toast.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SessionPane } = await import('../web/src/screens/SessionPane.tsx');
appState.value = stateOf({ lang: 'es' });
const box = document.createElement('div');
document.body.append(box);
const SID = 's1';
const tr = () => t.value;

async function flush() { for (let i = 0; i < 8; i++) await act(async () => { await settle(); }); }
async function open(items: ChatItem[], s: SessionSummary = summaryOf({ id: SID, state: 'running' })) {
  await act(async () => { render(null, box); });
  sessions.value = [s];
  server.routes[`GET /api/sessions/${s.id}`] = { summary: s, items, seq: 1 };
  server.routes[`POST /api/drafts/${s.id}`] = {};
  await act(async () => { go('session', s.id); });
  await settle();
  await act(async () => { render(h(SessionPane, { sessionId: s.id, activeWork: null, workTabs: [], splitNarrow: false, onSelectWork: () => {}, onOpenSession: () => {} }), box); });
  await flush();
}
const labels = (el: Element) => buttons(el).map((b) => text(b));
const bubble = (t: string) => [...box.querySelectorAll('.msg.user, .peer-msg')].find((m) => text(m).includes(t))!;
const mine = (id: string, txt: string, more: Partial<Extract<ChatItem, { kind: 'user' }>> = {}): ChatItem => ({ kind: 'user', id, text: txt, origin: 'human', pending: true, ...more });

test('only a message of the person on its way, not taken, offers «Cancelar» and «Editar»', async () => {
  await open([
    mine('local-a', 'en camino'),
    mine('local-b', 'recogido', { taken: true }),
    mine('u1', 'entregado', { pending: false }),
    { kind: 'user', id: 'local-p', text: 'de la coordinadora', origin: 'peer', fromName: 'coord', pending: true },
  ]);
  const both = [tr()('session.cancelMessage'), tr()('session.editMessage')];
  assert.deepEqual(labels(bubble('en camino')), both);
  for (const x of ['recogido', 'entregado', 'de la coordinadora']) assert.deepEqual(labels(bubble(x)), [], x);
});

test('«Cancelar» withdraws it; one already taken says so', async () => {
  server.routes[`POST /api/sessions/${SID}/messages/local-a/cancel`] = () => undefined;
  await open([mine('local-a', 'en camino')]);
  const calls = () => server.to(`POST /api/sessions/${SID}/messages/local-a/cancel`).length;
  await act(async () => { buttons(bubble('en camino')).find((b) => text(b) === tr()('session.cancelMessage'))!.click(); });
  await flush();
  assert.equal(calls(), 1);
  assert.equal(toast.value?.text, tr()('session.messageCancelled'));
  server.routes[`POST /api/sessions/${SID}/messages/local-a/cancel`] = () => failure(409, 'already-taken');
  await act(async () => { buttons(bubble('en camino')).find((b) => text(b) === tr()('session.cancelMessage'))!.click(); });
  await flush();
  assert.equal(toast.value?.text, tr()('session.messageTaken'));
});

test('«Editar» puts the text in the box after what is there, only once withdrawn', async () => {
  drafts.value = { [SID]: 'ya escrito' };
  server.routes[`POST /api/sessions/${SID}/messages/local-a/cancel`] = () => failure(409, 'already-taken');
  await open([mine('local-a', 'a cambiar')]);
  const drafted = () => server.to(`POST /api/drafts/${SID}`).map((c) => (c.body as { text: string }).text);
  const before = drafted().length;
  await act(async () => { buttons(bubble('a cambiar')).find((b) => text(b) === tr()('session.editMessage'))!.click(); });
  await flush();
  assert.equal(drafted().length, before, 'taken: nothing goes to the box');
  server.routes[`POST /api/sessions/${SID}/messages/local-a/cancel`] = () => undefined;
  await act(async () => { buttons(bubble('a cambiar')).find((b) => text(b) === tr()('session.editMessage'))!.click(); });
  await flush();
  assert.equal(drafted().at(-1), 'ya escrito\n\na cambiar');
});
