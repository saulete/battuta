import { test } from 'node:test';
import assert from 'node:assert/strict';
import { button, fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { AppState, ProjectView, StartupView } from '../src/shared/api.ts';
import type { ComponentChild } from 'preact';

/**
 * Mi Espacio's card in Proyectos, the profile question (a server's), and the order of what a new
 * install sees before the shell: the first time's screen, the profile on a server, then the landing.
 * The screen itself is in web-first-run.test.ts. Made-up projects only.
 */
const project = (over: Partial<ProjectView>): ProjectView => ({ id: 'p9', path: '/h/Battuta/mi-espacio', name: 'Mi Espacio', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0, ...over });
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'POST /api/first-time': () => ({ ...project({}), firstTime: { ask: true, parent: '/h/Battuta', parentHasContent: false } }),
});
const { appState, t } = await import('../web/src/store.ts');
const { projects } = await import('../web/src/sessions.ts');
const { firstTimeSpace, focusLaunch } = await import('../web/src/first-time.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SpaceOffer } = await import('../web/src/screens/FirstTime.tsx');
const { App } = await import('../web/src/app.tsx');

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

const startup: StartupView = {
  code: 'no-credentials', ready: false, block: true, warnings: [],
  engine: { source: 'path', path: '/bin/claude', version: '2.1.320', reference: '2.1.316', forced: false, needsShell: false },
  auth: { known: true, kind: 'none', method: 'none', provider: null }, claudeAuth: 'account', claudeKey: false,
  provider: null, server: false, secretsEnvOnly: false, terminal: true, limit: null,
};
const ask = (over: Partial<AppState> = {}) => stateOf({ lang: 'es', startup, blocked: true, ready: [], firstTime: { ask: true, parent: '/h/Battuta', parentHasContent: false }, modules: { profile: 'development', start: 'development', on: [], ask: true }, ...over });

test('the card of Proyectos makes my-space at once, the same as the first start; gone once it is there', async () => {
  appState.value = stateOf({ lang: 'es', firstTime: { ask: false, parent: '/h/Battuta', parentHasContent: false } });
  projects.value = [];
  const made: ProjectView[] = [];
  server.calls.length = 0;
  server.routes['POST /api/first-time'] = () => ({ ...project({ id: 'p8', path: '/h/Battuta/my-space' }), firstTime: { ask: false, parent: '/h/Battuta', parentHasContent: false } });
  await show(h(SpaceOffer, { onCreated: (p) => made.push(p) }));
  const card = box.querySelector('.space-card')!;
  assert.ok(text(card).includes(tr('firstTime.spaceName')));
  assert.ok(text(card).includes('/h/Battuta/my-space'));
  await click(card);
  assert.deepEqual(server.to('POST /api/first-time').map((c) => c.body), [{ action: 'start' }]);
  assert.deepEqual(made.map((p) => p.id), ['p8']);
  // Once it is there (also renamed: marked), the card is gone.
  await act(async () => { projects.value = [project({ id: 'p1', path: '/h/Battuta/otra', name: 'Otro', space: true })]; });
  await show(h(SpaceOffer, { onCreated: () => {} }));
  assert.equal(box.querySelector('.space-card'), null);
});

test('a space whose folder was removed outside does not hide the card', async () => {
  appState.value = stateOf({ lang: 'es', firstTime: { ask: false, parent: '/h/Battuta', parentHasContent: false } });
  projects.value = [project({ id: 'm1', path: '/h/Battuta/mi-espacio', hidden: false, space: true, exists: false })];
  await show(h(SpaceOffer, { onCreated: () => {} }));
  assert.ok(box.querySelector('.space-card'));
});

test('in order: the first time\'s screen, then (on a server) the profile, then the project it chose with its box focused', async () => {
  appState.value = ask();
  firstTimeSpace.value = null;
  focusLaunch.value = null;
  await act(async () => { location.hash = ''; });
  await show(h(App, {}));
  assert.ok(box.querySelector('.first-run'), 'the screen first');
  assert.equal(box.querySelector('.first-profile'), null, 'the profile is not on screen yet');

  // Answered: the profile question takes its place, untouched.
  await act(async () => { appState.value = { ...appState.value!, firstTime: { ask: false, parent: '/h/Battuta', parentHasContent: false } }; });
  await act(() => settle(20));
  assert.equal(box.querySelector('.first-run'), null);
  assert.ok(box.querySelector('.first-profile'), 'the profile question comes after');

  // The profile answered: the project opens, with its box focused.
  await act(async () => {
    firstTimeSpace.value = { project: 'p9' };
    appState.value = { ...appState.value!, modules: { ...appState.value!.modules!, ask: false } };
  });
  await act(() => settle(20));
  assert.equal(location.hash, '#/project/p9');
  assert.equal(firstTimeSpace.value, null, 'only once');
  assert.equal(focusLaunch.value, 'p9');
});

test('«Empezar» that started the demo\'s minutes opens their chat; one answered by the server alone says where in its event', async () => {
  appState.value = ask({ modules: { profile: 'office', start: 'office', on: [], ask: false } });
  firstTimeSpace.value = null;
  await act(async () => { location.hash = ''; });
  await show(h(App, {}));
  await act(async () => { firstTimeSpace.value = { project: 'demo', session: 's1' }; appState.value = { ...appState.value!, firstTime: { ask: false, parent: '/h/Battuta', parentHasContent: false } }; });
  await act(() => settle(20));
  assert.match(location.hash, /^#\/session\/s1/);
  // The page did not ask (a reload during the download): the event that answered it says where.
  appState.value = ask({ modules: { profile: 'office', start: 'office', on: [], ask: false } });
  firstTimeSpace.value = null;
  await act(async () => { location.hash = ''; });
  await show(h(App, {}));
  await act(async () => { appState.value = { ...appState.value!, firstTime: { ask: false, parent: '/h/Battuta', parentHasContent: false, land: { land: 'demo', session: 's2' } } }; });
  await act(() => settle(20));
  assert.match(location.hash, /^#\/session\/s2/);
});

test('an install from before still waiting at its start-up step sees the same screen, not the old one', async () => {
  appState.value = ask({ firstTime: { ask: false, parent: '/h/Battuta', parentHasContent: false }, prepare: true, modules: { profile: 'development', start: 'development', on: [], ask: false } });
  await show(h(App, {}));
  assert.ok(box.querySelector('.first-run'));
});

test('a server\'s profile question asks whether developer tools are needed and starts from the matching profile', async () => {
  const { FirstStart } = await import('../web/src/screens/Modules.tsx');
  server.routes['POST /api/modules/profile'] = (c: { body: { profile: 'development' | 'office' } }) => ({ profile: c.body.profile, start: c.body.profile, on: [], ask: false });
  for (const [answer, profile] of [['modules.first.yes', 'development'], ['modules.first.no', 'office']] as const) {
    appState.value = stateOf({ lang: 'es', modules: { profile: 'development', start: 'development', on: [], ask: true } });
    server.calls.length = 0;
    await show(h(FirstStart, {}));
    assert.equal(text(box.querySelector('h1')), '¿Necesitas herramientas de desarrollo?');
    const options = [...box.querySelectorAll<HTMLButtonElement>('.first-profile button')];
    assert.deepEqual(options.map((b) => text(b.querySelector('strong'))), ['Sí, programo', 'No, trabajo con documentos']);
    // Each answer says what it changes; the one read with it by a screen reader, as its description.
    const says = options.map((b) => text(document.getElementById(b.getAttribute('aria-describedby')!)));
    assert.match(says[0]!, /Terminal, git y una copia aparte/);
    assert.match(says[1]!, /documentos, tareas, correo y rutinas/);
    assert.match(text(box), /se cambia después en Ajustes › Avanzado › Módulos y aplicaciones/);
    assert.ok(!/Programar|Oficina|perfil/i.test(text(box)), 'no profile named');
    await click(options[answer === 'modules.first.yes' ? 0 : 1]!);
    assert.deepEqual(server.to('POST /api/modules/profile').map((c) => c.body), [{ profile }], answer);
    assert.equal(appState.value?.modules?.start, profile);
  }
  delete server.routes['POST /api/modules/profile'];
});
