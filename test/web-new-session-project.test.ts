import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView, SessionSummary } from '../src/shared/api.ts';

/**
 * Nueva sesión comes with a project already chosen, in sight and one click from another: the one the
 * person comes from, or the last one they started a session in, or Mi Espacio. The button says where
 * it is going to work, so nobody starts in the wrong folder by pressing Enter.
 */
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/projects/*': { busyBy: null, existing: [], git: false },
  'POST /api/sessions': { id: 'nueva' },
  'GET /api/sessions/nueva': () => ({ summary: summaryOf({ id: 'nueva' }), items: [], seq: 0 }),
});
const { appState, routeId, t } = await import('../web/src/store.ts');
const { projects, projectsLoaded, sessions, sessionsLoaded } = await import('../web/src/sessions.ts');
const { openNewSession } = await import('../web/src/new-session.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { NewSessionScreen } = await import('../web/src/screens/NewSessionScreen.tsx');
const { NavRail } = await import('../web/src/shell/NavRail.tsx');
const box = document.createElement('div');
document.body.append(box);

const project = (id: string, x: Partial<ProjectView> = {}): ProjectView => ({ id, path: `/w/${id}`, name: id, exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0, ...x });
const ses = (id: string, p: string, createdAt: number, x: Partial<SessionSummary> = {}) => summaryOf({ id, projectPath: `/w/${p}`, cwd: `/w/${p}`, createdAt, ...x });
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); };
const go = async (hash: string) => {
  location.hash = hash;
  await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
};
async function open(hash: string, o: { projects?: ProjectView[]; sessions?: SessionSummary[]; loaded?: boolean; lang?: 'es' | 'en' } = {}) {
  appState.value = stateOf({ lang: o.lang ?? 'es' });
  projects.value = o.projects ?? [project('personal', { space: true }), project('informes'), project('tienda')];
  sessions.value = o.sessions ?? [];
  projectsLoaded.value = o.loaded ?? true;
  sessionsLoaded.value = o.loaded ?? true;
  await go(hash);
  await act(async () => { render(h(NewSessionScreen, {}), box); });
  await flush();
}
const chosen = () => text(box.querySelector('.bt-launch-project'));
const create = () => box.querySelector<HTMLButtonElement>('.bt-create-btn')!;
const type = async (words: string) => {
  const ta = box.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { ta.value = words; ta.dispatchEvent(new Event('input', { bubbles: true })); });
  await flush();
};
const started = () => server.to('POST /api/sessions').map((c) => (c.body as { cwd: string }).cwd);
afterEach(async () => { await act(async () => { render(null, box); }); location.hash = ''; routeId.value = null; server.calls.length = 0; });

test('the last project a session was started in: write and Enter, with its name in the button', async () => {
  await open('#/new', { sessions: [ses('a', 'tienda', 10), ses('b', 'informes', 20)] });
  assert.equal(chosen(), 'informes');
  assert.equal(text(create()), 'Empezar en informes');
  assert.doesNotMatch(text(box), /Elige un proyecto para empezar/);
  await type('Resume los contratos');
  const ta = box.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
  await flush();
  assert.deepEqual(started(), ['/w/informes']);
});

test('what the person did not start does not count: a routine\'s run, a helper, a session of an app, a hidden or missing project', async () => {
  await open('#/new', {
    projects: [project('personal', { space: true }), project('informes'), project('tienda'), project('app', { app: 'x' } as never), project('oculto', { hidden: true }), project('perdido', { exists: false })],
    sessions: [
      ses('mia', 'informes', 10), ses('rutina', 'tienda', 50, { origin: 'routine' }), ses('ayudante', 'tienda', 60, { parentId: 'mia' }),
      ses('de-la-app', 'app', 70), ses('en-oculto', 'oculto', 80), ses('en-perdido', 'perdido', 90),
    ],
  });
  assert.equal(chosen(), 'informes');
});

test('nothing started yet: Mi Espacio; without it, the first project; with none, it asks for one', async () => {
  await open('#/new');
  assert.equal(chosen(), 'personal');
  await open('#/new', { projects: [project('informes'), project('tienda')] });
  assert.equal(chosen(), 'informes');
  await open('#/new', { projects: [] });
  assert.equal(chosen(), t.value('launch.chooseProject'));
  assert.equal(text(create()), 'Empezar');
});

test('changing it is one click and keeps what was written', async () => {
  await open('#/new', { sessions: [ses('b', 'informes', 20)] });
  await type('Mira las ventas');
  await act(async () => { box.querySelector<HTMLButtonElement>('.bt-launch-project')!.click(); });
  await act(async () => { [...box.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => text(b).startsWith('tienda'))!.click(); });
  await flush();
  assert.equal(text(create()), 'Empezar en tienda');
  assert.equal(box.querySelector('textarea')!.value, 'Mira las ventas');
  await act(async () => { create().click(); });
  await flush();
  assert.deepEqual(started(), ['/w/tienda']);
});

test('coming from a project, that one, not the last used; and it can be changed too', async () => {
  await open('#/new/tienda', { sessions: [ses('b', 'informes', 20)] });
  assert.equal(chosen(), 'tienda');
  await type('Algo');
  await act(async () => { box.querySelector<HTMLButtonElement>('.bt-launch-project')!.click(); });
  await act(async () => { [...box.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => text(b).startsWith('informes'))!.click(); });
  await flush();
  assert.equal(text(create()), 'Empezar en informes');
  assert.equal(box.querySelector('textarea')!.value, 'Algo', 'what was written stays');
});

test('the lists not here yet: nothing is chosen before knowing; once chosen, news from another tab do not move it', async () => {
  await open('#/new', { sessions: [], loaded: false });
  assert.equal(chosen(), t.value('launch.chooseProject'), 'not Mi Espacio now and another in a second');
  await act(async () => { sessions.value = [ses('b', 'informes', 20)]; projectsLoaded.value = true; sessionsLoaded.value = true; });
  await flush();
  assert.equal(chosen(), 'informes');
  await act(async () => { sessions.value = [ses('c', 'tienda', 30), ...sessions.value]; });
  await flush();
  assert.equal(chosen(), 'informes', 'the folder never changes under the hands of who writes');
});

test('«Nueva sesión» of the rail takes the project in front: its page, one of its sessions, or Te toca filtered by it', async () => {
  await open('#/new', { sessions: [ses('s1', 'tienda', 10), ses('b', 'informes', 20)] });
  await act(async () => { render(h(NavRail, { collapsed: false, onToggle: () => {} }), box); });
  const press = async (from: string) => {
    await go(from);
    await flush();
    await act(async () => { box.querySelector<HTMLButtonElement>('.bt-rail-new')!.click(); });
    return location.hash;
  };
  assert.equal(await press('#/project/tienda'), '#/new/tienda');
  assert.equal(await press('#/session/s1'), '#/new/tienda');
  assert.equal(await press('#/your-turn?project=tienda'), '#/new/tienda');
  assert.equal(await press('#/your-turn'), '#/new');
  assert.equal(await press('#/project/gone'), '#/new', 'a project no longer there chooses nothing');
  projects.value = [...projects.value, project('app', { app: 'x' } as never)];
  await go('#/project/app');
  openNewSession();
  assert.equal(location.hash, '#/new', 'an app starts its own sessions');
});

test('in English', async () => {
  await open('#/new', { sessions: [ses('b', 'informes', 20)], lang: 'en' });
  assert.equal(text(create()), 'Start in informes');
});
