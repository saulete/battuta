import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, failure, summaryOf, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * Cerrar, Archivar, Borrar and Retomar a session without a word on screen: the one rule its menu, its
 * row's buttons and a batch share, and what the session's own notices say with it.
 */
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t, go } = await import('../web/src/store.ts');
const { sessions, projects } = await import('../web/src/sessions.ts');
const { confirmState } = await import('../web/src/confirm.ts');
const { toast } = await import('../web/src/toast.ts');
const { saveDraftLater } = await import('../web/src/catalog.ts');
const { lifeBusy, runLife } = await import('../web/src/session-life.ts');
const { deleteSession, closeSession } = await import('../web/src/components/SessionActions.tsx');
const { settle } = await import('./web-dom.ts');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;

const POSTS = ['close', 'archive', 'remove', 'reopen'] as const;
beforeEach(() => {
  server.calls.length = 0;
  for (const p of POSTS) server.routes[`POST /api/sessions/s1/${p}`] = () => undefined;
  server.routes['POST /api/drafts/s1'] = () => undefined;
  sessions.value = [summaryOf({ id: 's1', name: 'checkout' })];
  projects.value = [];
  toast.value = null;
});
const posted = () => server.calls.filter((c) => c.method === 'POST').map((c) => c.path.replace('/api/sessions/s1/', ''));

test('each action asks the server for its own thing and says it was done, with no notice', async () => {
  assert.deepEqual(await runLife('close', 's1'), { done: true });
  assert.deepEqual(await runLife('archive', 's1'), { done: true });
  assert.deepEqual(await runLife('reopen', 's1'), { done: true });
  assert.deepEqual(posted(), ['close', 'archive', 'reopen']);
  assert.equal(toast.value, null);
});

test('deleting an open one asks the server to close it first; a closed one, not', async () => {
  assert.deepEqual(await runLife('delete', 's1'), { done: true });
  assert.deepEqual(server.to('POST /api/sessions/s1/remove')[0]!.body, { close: true });
  assert.equal(sessions.value.length, 0, 'out of the list at once');
  sessions.value = [summaryOf({ id: 's1', status: 'closed' })];
  await runLife('delete', 's1');
  assert.deepEqual(server.to('POST /api/sessions/s1/remove')[1]!.body, {});
});

test('one that waited for its first message goes when it is closed: done, with nothing to undo', async () => {
  server.routes['POST /api/sessions/s1/close'] = { removed: true };
  assert.deepEqual(await runLife('close', 's1'), { done: true, removed: true });
});

test('deleted meanwhile from another tab: it is deleted, not a failure', async () => {
  server.routes['POST /api/sessions/s1/remove'] = () => failure(404, 'not-found');
  assert.deepEqual(await runLife('delete', 's1'), { done: true });
  assert.equal(sessions.value.length, 0);
});

test('why it was not done: closed but not deleted, a process alive, nothing known, gone, anything else', async () => {
  const why = async (action: 'close' | 'delete', res: () => Response) => {
    server.routes[`POST /api/sessions/s1/${action === 'close' ? 'close' : 'remove'}`] = res;
    sessions.value = [summaryOf({ id: 's1' })];
    const r = await runLife(action, 's1');
    return r.done ? 'done' : r.why;
  };
  assert.equal(await why('delete', () => failure(409, 'still-running', { closed: true })), 'closedOnly');
  assert.equal(await why('delete', () => failure(409, 'still-running')), 'running');
  assert.equal(await why('delete', () => failure(409, 'unknown')), 'unknown');
  assert.equal(await why('delete', () => failure(500, 'trash-unsaved')), 'trash');
  assert.equal(await why('close', () => failure(404, 'not-found')), 'gone');
  assert.equal(await why('close', () => failure(500, 'boom')), 'failed');
  assert.equal(sessions.value.length, 1, 'it stays in the list');
});

test('what was typed and cannot be saved stops the action: nothing else is asked', async () => {
  server.routes['POST /api/drafts/s1'] = () => failure(500, 'disk');
  saveDraftLater('s1', 'a medias');
  const r = await runLife('close', 's1');
  assert.equal(r.done ? 'done' : r.why, 'draft');
  assert.deepEqual(server.to('POST /api/sessions/s1/close'), []);
  // Saved again: nothing pending for the next test.
  server.routes['POST /api/drafts/s1'] = () => undefined;
  saveDraftLater('s1', '');
  await runLife('close', 's1');
});

test('while it goes on, the session is marked as busy, and never after', async () => {
  let end!: () => void;
  server.routes['POST /api/sessions/s1/remove'] = () => new Promise((r) => { end = () => r(undefined); });
  const going = runLife('delete', 's1');
  await settle();
  assert.equal(lifeBusy.value.get('s1'), 'delete');
  end();
  await going;
  assert.equal(lifeBusy.value.size, 0);
});

test('«Borrar» of an open one: one question that says it closes, what is cut, and the 7 days', async () => {
  deleteSession(summaryOf({ id: 's1', name: 'checkout', state: 'running' }), { stay: true });
  const body = confirmState.value!.body;
  assert.match(body, /Está trabajando: lo que hace se corta/);
  assert.match(body, /se cierra/);
  assert.match(body, /7 días en la papelera de Battuta/);
  confirmState.value = null;
  deleteSession(summaryOf({ id: 's1', name: 'checkout' }), { stay: true });
  assert.match(confirmState.value!.body, /Está abierta: primero se cierra/);
  assert.doesNotMatch(confirmState.value!.body, /se corta/);
});

test('«Borrar» from a list stays there; from the session itself, it goes to its project', async () => {
  location.hash = '#/sessions/all';
  const s = summaryOf({ id: 's1', name: 'checkout', status: 'closed' });
  deleteSession(s, { stay: true });
  await confirmState.value!.onYes();
  assert.equal(location.hash, '#/sessions/all');
  assert.equal(toast.value?.text, tr('life.deletedToast', { name: 'checkout' }));
  go('session', 's1');
  confirmState.value = null;
  deleteSession(s);
  await confirmState.value!.onYes();
  assert.equal(location.hash, '#/projects');
});

test('closed but not deleted is said as it is', async () => {
  server.routes['POST /api/sessions/s1/remove'] = () => failure(409, 'still-running', { closed: true });
  deleteSession(sessions.value[0]!, { stay: true });
  await confirmState.value!.onYes();
  assert.equal(toast.value?.text, tr('life.deleteClosedOnly', { name: 'checkout' }));
});

test('a close the server refuses is said, not lost', async () => {
  server.routes['POST /api/sessions/s1/close'] = () => failure(500, 'boom');
  closeSession(sessions.value[0]!);
  await settle();
  assert.ok(toast.value, 'a notice');
  assert.equal(toast.value?.undo, undefined);
});
