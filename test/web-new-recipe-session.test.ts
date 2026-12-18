import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { failure, fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView } from '../src/shared/api.ts';

/**
 * «✦ Nueva receta» (polish batch 4A, task 5): Nueva sesión with the recipe's notice
 * (`#/new?automate=recipe`), and the session it starts opens on its «Automatizar» tab with a recipe's
 * draft, made after any question of the folder's trust. `?automate=routine` stays as it was (no
 * draft). An unknown value is none. Made-up data.
 */
const project: ProjectView = { id: 'p1', path: '/w/tienda', name: 'tienda', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: Date.now() };
const other: ProjectView = { ...project, id: 'p2', path: '/w/blog', name: 'blog' };
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'POST /api/sessions': { id: 'nueva-1' },
  'GET /api/sessions/nueva-1': { summary: summaryOf({ id: 'nueva-1', projectPath: '/w/tienda', cwd: '/w/tienda' }) },
  'POST /api/sessions/nueva-1/automation/draft': { kind: 'recipe' },
  'GET /api/sessions/nueva-1/automation': { draft: null },
});
const { appState, routeId, routeQuery, t } = await import('../web/src/store.ts');
const { projects } = await import('../web/src/sessions.ts');
const { folderTrustAsk } = await import('../web/src/folder-trust.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { NewSessionScreen } = await import('../web/src/screens/NewSessionScreen.tsx');

const tr = t.value;
const box = document.createElement('div');
document.body.append(box);

async function flush() { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); }
async function open(hash: string) {
  location.hash = hash;
  await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
  appState.value = stateOf({ lang: 'es', modules: { profile: 'office', start: 'office', on: ['recipes', 'routines', 'library'], ask: false } });
  projects.value = [project, other];
  await act(async () => { render(h(NewSessionScreen, {}), box); });
  await flush();
}
async function launch(words = 'Una receta para revisar contratos') {
  const ta = box.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { ta.value = words; ta.dispatchEvent(new Event('input', { bubbles: true })); });
  await flush();
  await act(async () => { box.querySelector<HTMLButtonElement>('.bt-create-btn')!.click(); });
  await flush();
}
const writes = () => server.calls.filter((c) => c.method === 'POST').map((c) => c.path);

afterEach(async () => {
  await act(async () => { render(null, box); });
  location.hash = '';
  routeId.value = null;
  routeQuery.value = new URLSearchParams();
  folderTrustAsk.value = null;
  server.routes['POST /api/sessions'] = { id: 'nueva-1' };
  server.routes['POST /api/sessions/nueva-1/automation/draft'] = { kind: 'recipe' };
  server.calls.length = 0;
});

test('#/new?automate=recipe says what to tell, with the form a click away', async () => {
  await open('#/new/p1?automate=recipe');
  const notice = box.querySelector('.bt-new-automate')!;
  assert.ok(notice, 'the notice');
  assert.match(text(notice), new RegExp(tr('newSession.automateRecipeLine')));
  assert.equal(tr('newSession.automateRecipeLine'), 'Cuenta qué receta quieres: qué hace y qué datos te pide cada vez.');
  assert.match(text(notice), new RegExp(tr('newSession.automateManualHint').replace('?', '\\?')));
  const manual = [...notice.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === tr('newSession.automateManual'))!;
  await act(async () => { manual.click(); });
  assert.equal(location.hash, '#/recipes/_new?tab=edit', 'the recipe\'s form, by hand');
});

test('launching makes the session, saying what it is for; the server makes its draft before the first turn', async () => {
  await open('#/new/p1?automate=recipe');
  await launch();
  assert.deepEqual(writes(), ['/api/sessions'], 'the session alone: its draft is the server\'s');
  assert.equal((server.to('POST /api/sessions')[0]!.body as { automate?: string }).automate, 'recipe');
  assert.equal(location.hash, '#/session/nueva-1/automate');
});

test('?automate=routine says it too, and opens the «Automatizar» tab', async () => {
  await open('#/new/p1?automate=routine');
  assert.match(text(box.querySelector('.bt-new-automate')), new RegExp(tr('newSession.automateLine')));
  const manual = [...box.querySelectorAll<HTMLButtonElement>('.bt-new-automate button')].find((b) => text(b) === tr('newSession.automateManual'))!;
  await launch('Cada lunes, el informe');
  assert.deepEqual(writes(), ['/api/sessions']);
  assert.equal((server.to('POST /api/sessions')[0]!.body as { automate?: string }).automate, 'routine');
  assert.equal(location.hash, '#/session/nueva-1/automate');
  assert.ok(manual, 'its own «Rellenarla yo»');
});

test('an unknown ?automate= is none: no notice, the chat', async () => {
  await open('#/new/p1?automate=algo');
  assert.equal(box.querySelector('.bt-new-automate'), null);
  await launch('Hola');
  assert.deepEqual(writes(), ['/api/sessions']);
  assert.equal(location.hash, '#/session/nueva-1');
});

// With a project in the address it is shown, not chosen (a chip): the choice happens only here.
test('with no project in the address, choosing one in the box keeps the recipe\'s notice and draft', async () => {
  await open('#/new?automate=recipe');
  const pick = box.querySelector<HTMLButtonElement>('.bt-launch-context button[aria-haspopup="menu"]')!;
  await act(async () => { pick.click(); });
  await act(async () => { [...box.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => text(b).includes('blog'))!.click(); });
  await flush();
  assert.equal(routeQuery.value.get('automate'), 'recipe');
  assert.match(text(box.querySelector('.bt-new-automate')), new RegExp(tr('newSession.automateRecipeLine')));
  await launch();
  assert.equal((server.to('POST /api/sessions')[0]!.body as { cwd: string }).cwd, '/w/blog');
  assert.equal((server.to('POST /api/sessions')[0]!.body as { automate?: string }).automate, 'recipe');
});

test('a folder that needs trust: the draft is made once it is answered, and not if it is not', async () => {
  const view = { folder: '/w/tienda', trusted: false, decided: false, files: [{ path: '.claude/settings.json', hash: 'h1', runs: ['hooks'] }] };
  let calls = 0;
  server.routes['POST /api/sessions'] = () => (++calls === 1 ? failure(409, 'folder-trust', { trust: view }) : { id: 'nueva-1' });
  server.routes['POST /api/folder-trust'] = {};
  await open('#/new/p1?automate=recipe');
  await launch();
  assert.ok(folderTrustAsk.value, 'the trust question');
  assert.deepEqual(writes(), ['/api/sessions'], 'nothing else until it is answered');
  await act(async () => { folderTrustAsk.value!.resolve('without'); });
  await flush();
  assert.deepEqual(writes(), ['/api/sessions', '/api/sessions']);
  assert.equal((server.to('POST /api/sessions')[1]!.body as { automate?: string }).automate, 'recipe', 'the accepted one says what it is for');
  assert.equal(location.hash, '#/session/nueva-1/automate');
  // Cancelled: no session.
  await act(async () => { render(null, box); });
  server.calls.length = 0;
  calls = 0;
  await open('#/new/p1?automate=recipe');
  await launch();
  await act(async () => { folderTrustAsk.value!.resolve(null); });
  await flush();
  assert.deepEqual(writes(), ['/api/sessions']);
  assert.equal(location.hash, '#/new/p1?automate=recipe', 'it stays');
});

test('with Recetas off, ?automate=recipe is none: no recipe notice, no draft', async () => {
  location.hash = '#/new/p1?automate=recipe';
  await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
  appState.value = stateOf({ lang: 'es', modules: { profile: 'office', start: 'office', on: ['routines', 'library'], ask: false } });
  projects.value = [project, other];
  await act(async () => { render(h(NewSessionScreen, {}), box); });
  await flush();
  assert.equal(box.querySelector('.bt-new-automate'), null);
  await launch('Hola');
  assert.deepEqual(writes(), ['/api/sessions']);
  assert.equal(location.hash, '#/session/nueva-1');
});
