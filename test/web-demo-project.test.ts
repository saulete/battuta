import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { button, fakeServer, failure, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { AppState, DemoProjectView } from '../src/shared/api.ts';
import type { ModulesView } from '../src/shared/modules.ts';
import type { ComponentChild } from 'preact';

/**
 * The demo project on the page: the question after the profile, whatever the profile,
 * with focus and Escape; the same card in Recetas and Ajustes in its three states, also with Recetas
 * off in Ajustes; and its confirmation with what is in it. Made-up data.
 */
const view = (over: Partial<DemoProjectView> = {}): DemoProjectView => ({ offer: 'answered', state: 'none', path: '/h/Battuta/demo-project', projectId: null, sessions: 0, working: 0, routines: 0, ...over });
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/demo-project': view(),
  'POST /api/demo-project/answer': { ask: false },
  'POST /api/demo-project': (c: { body: { action: string } }) => (c.body.action === 'create' ? { project: { id: 'pd', path: '/h/Battuta/demo-project', name: 'Proyecto demo' } } : { trashId: 'file-1-1' }),
  'GET /api/recipes': { recipes: [], proposals: [], bridge: { state: 'ok', claude: { version: '2.0.0', min: '1.0.0', tooOld: false, usingBundled: false } } },
});
const { appState, t, route, routeId } = await import('../web/src/store.ts');
const { demoOfferShown, demoView } = await import('../web/src/demo-project.ts');
const { confirmState } = await import('../web/src/confirm.ts');
const { toast } = await import('../web/src/toast.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { App } = await import('../web/src/app.tsx');
const { Settings } = await import('../web/src/screens/Settings.tsx');
const { DemoProjectCard } = await import('../web/src/components/DemoProjectCard.tsx');

const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
async function show(node: ComponentChild): Promise<void> {
  await act(async () => { render(null, box); });
  await act(async () => { render(node, box); });
  await act(() => settle(20));
}
async function click(el: Element): Promise<void> {
  await act(async () => { (el as HTMLElement).click(); });
  await act(() => settle(20));
}
const modules = (profile: string, ask: boolean, on: string[] = ['recipes', 'library', 'routines']): ModulesView => ({ profile: profile as ModulesView['profile'], start: profile as ModulesView['start'], on, ask });
const state = (over: Partial<AppState> = {}) => stateOf({ lang: 'es', firstTime: { ask: false, parent: '/h/Battuta', parentHasContent: false }, modules: modules('office', false), demoProject: { ask: true }, ...over });

afterEach(async () => {
  await act(async () => { render(null, box); });
  confirmState.value = null;
  toast.value = null;
  demoView.value = null;
  server.routes['GET /api/demo-project'] = view();
  server.calls.length = 0;
});

test('the question waits for the profile, then shows with any profile, a new one too; never once answered', () => {
  for (const profile of ['office', 'development', 'research-made-up']) {
    assert.equal(demoOfferShown(state({ modules: modules(profile, true) })), false, `${profile}: not before the profile`);
    assert.equal(demoOfferShown(state({ modules: modules(profile, false) })), true, `${profile}: right after it`);
    assert.equal(demoOfferShown(state({ modules: modules(profile, false), demoProject: { ask: false } })), false, `${profile}: answered`);
  }
  assert.equal(demoOfferShown(state({ firstTime: { ask: true, parent: '/h', parentHasContent: false } })), false, 'not before the guide');
  assert.equal(demoOfferShown(state({ demoProject: undefined })), false, 'a server from before never asks');
});

test('the question on the page: after the profile, «Crear» focused; Escape is «Ahora no» and it does not come back', async () => {
  await act(async () => { location.hash = ''; });
  appState.value = state({ modules: modules('office', true) });
  await show(h(App, {}));
  assert.ok(box.querySelector('.first-options'), 'the profile first');
  assert.equal(box.querySelector('#demo-offer-title'), null);
  await act(async () => { appState.value = { ...appState.value!, modules: modules('office', false) }; });
  await act(() => settle(20));
  const dialog = box.querySelector('[role="dialog"]')!;
  assert.equal(text(dialog.querySelector('h1')), tr('projects.demo.askTitle'));
  assert.equal(dialog.getAttribute('aria-labelledby'), 'demo-offer-title');
  assert.equal(document.activeElement, button(dialog, tr('projects.demo.askCreate')));
  await act(async () => { dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  await act(() => settle(20));
  assert.equal(server.to('POST /api/demo-project/answer').length, 1);
  assert.equal(server.to('POST /api/demo-project').length, 0, 'nothing is made');
  assert.equal(box.querySelector('#demo-offer-title'), null);
  // A change of profile later does not bring it back.
  await act(async () => { appState.value = { ...appState.value!, modules: modules('development', false) }; });
  await act(() => settle(20));
  assert.equal(box.querySelector('#demo-offer-title'), null);
});

test('the question\'s «Crear» makes it and opens it', async () => {
  await act(async () => { location.hash = ''; });
  appState.value = state();
  await show(h(App, {}));
  await click(button(box, tr('projects.demo.askCreate')));
  assert.deepEqual(server.to('POST /api/demo-project').map((c) => c.body), [{ action: 'create' }]);
  assert.equal(appState.value!.demoProject?.ask, false);
  assert.equal(location.hash, '#/project/pd');
});

test('the question\'s «Crear» failing for a moment keeps the question and says why; a folder that is not ours answers it', async () => {
  await act(async () => { location.hash = ''; });
  appState.value = state();
  const before = server.routes['POST /api/demo-project'];
  try {
    server.routes['POST /api/demo-project'] = () => failure(500, 'create-failed');
    await show(h(App, {}));
    await click(button(box, tr('projects.demo.askCreate')));
    assert.equal(server.to('POST /api/demo-project/answer').length, 0, 'not answered');
    assert.equal(appState.value!.demoProject?.ask, true);
    const dialog = box.querySelector('[role="dialog"]')!;
    assert.ok(dialog, 'the question stays');
    assert.equal(text(dialog.querySelector('[role="alert"]')), tr('projects.demo.failed'));
    assert.equal(toast.value, null, 'said once, in the question: no toast as well');
    server.routes['POST /api/demo-project'] = () => failure(409, 'foreign');
    await click(button(dialog, tr('projects.demo.askCreate')));
    assert.equal(server.to('POST /api/demo-project/answer').length, 1, 'answered: the card says what to do');
    assert.equal(box.querySelector('#demo-offer-title'), null);
  } finally { server.routes['POST /api/demo-project'] = before; }
});

test('the card in its three states: «Crear»; «Abrir», «Dejar como nuevo» and «Borrarlo»; a folder that is not ours says what to do', async () => {
  appState.value = state({ demoProject: { ask: false } });
  await show(h(DemoProjectCard, { place: 'recipes' }));
  let card = box.querySelector('section.demo-card')!;
  assert.equal(card.getAttribute('aria-labelledby'), 'demo-card-recipes-title');
  assert.deepEqual([...card.querySelectorAll('button')].map((b) => text(b)), [tr('projects.demo.create')]);
  await click(button(card, tr('projects.demo.create')));
  assert.deepEqual(server.to('POST /api/demo-project').at(-1)?.body, { action: 'create' });

  server.routes['GET /api/demo-project'] = view({ state: 'there', projectId: 'pd', sessions: 2, routines: 1 });
  await show(h(DemoProjectCard, { place: 'recipes' }));
  card = box.querySelector('section.demo-card')!;
  assert.deepEqual([...card.querySelectorAll('button')].map((b) => text(b)), [tr('projects.demo.open'), tr('projects.demo.reset'), tr('projects.demo.remove')]);
  // «Borrarlo» asks first, with what is in it, and is done with «Deshacer».
  await click(button(card, tr('projects.demo.remove')));
  const asked = confirmState.value!;
  assert.equal(asked.title, tr('projects.demo.removeTitle'));
  assert.match(asked.body, /Sesiones abiertas en este proyecto: 2\. Rutinas: 1\./);
  assert.match(asked.body, new RegExp(tr('projects.demo.routinesStay')));
  assert.equal(server.to('POST /api/demo-project').filter((c) => (c.body as { action: string }).action === 'remove').length, 0, 'not before the yes');
  await act(async () => { await asked.onYes(); });
  assert.deepEqual(server.to('POST /api/demo-project').at(-1)?.body, { action: 'remove', confirm: true });
  assert.ok(toast.value?.undo, 'with «Deshacer»');
  await act(async () => { await toast.value!.undo!(); });
  assert.deepEqual(server.to('POST /api/demo-project').at(-1)?.body, { action: 'undo', of: 'remove', trashId: 'file-1-1', confirm: true });

  server.routes['GET /api/demo-project'] = view({ state: 'foreign' });
  await show(h(DemoProjectCard, { place: 'recipes' }));
  card = box.querySelector('section.demo-card')!;
  assert.equal(card.querySelectorAll('button').length, 0);
  assert.equal(text(card.querySelector('.error')), tr('projects.demo.foreign'));
});

test('a demo that cannot be recognised (its file is broken): said, with no button', async () => {
  appState.value = state({ demoProject: { ask: false } });
  server.routes['GET /api/demo-project'] = view({ state: 'unknown' });
  await show(h(DemoProjectCard, { place: 'recipes' }));
  const card = box.querySelector('section.demo-card')!;
  assert.equal(card.querySelectorAll('button').length, 0);
  assert.equal(text(card.querySelector('[role="status"]')), tr('projects.demo.unknown'));
});

test('a session working in it: the reset is refused and said', async () => {
  appState.value = state({ demoProject: { ask: false } });
  server.routes['GET /api/demo-project'] = view({ state: 'there', projectId: 'pd', sessions: 1, working: 1 });
  const before = server.routes['POST /api/demo-project'];
  server.routes['POST /api/demo-project'] = failure(409, 'session-working');
  try {
    await show(h(DemoProjectCard, { place: 'settings' }));
    await click(button(box, tr('projects.demo.reset')));
    await act(async () => { await confirmState.value!.onYes(); });
    assert.equal(toast.value?.text, tr('projects.demo.working'));
  } finally { server.routes['POST /api/demo-project'] = before; }
});

test('Ajustes has it with Recetas off too, as «Crear el proyecto de ejemplo» while there is none', async () => {
  appState.value = state({ demoProject: { ask: false }, modules: modules('development', false, ['routines']) });
  await act(async () => { route.value = 'settings'; routeId.value = 'demo'; });
  await show(h(Settings, {}));
  const tabs = [...box.querySelectorAll('.ds-page-tabs [role="tab"]')].map((b) => text(b));
  assert.ok(tabs.includes(tr('settings.demo')), tabs.join(', '));
  const card = box.querySelector('section.demo-card')!;
  assert.equal(text(card.querySelector('h2')), tr('settings.demoCreate'));
  assert.ok(button(card, tr('projects.demo.create')));
});
