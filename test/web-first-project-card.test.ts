import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { button, fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { until } from './until.ts';
import { MODULES } from '../src/shared/modules.ts';
import type { AppState, DemoProjectView, ProjectView } from '../src/shared/api.ts';

/**
 * «Crea tu primer proyecto» in Proyectos: it takes the empty notice's place while the person has no
 * project of their own, hides with a search, and disappears as soon as one arrives. Its two buttons
 * open the add box in New and Folder; the demo's own action only shows while the example is free.
 * Made-up projects and demo only.
 */
const demo = (over: Partial<DemoProjectView> = {}): DemoProjectView => ({
  offer: 'answered', state: 'none', path: '/h/Battuta/demo-project', projectId: null,
  sessions: 0, working: 0, routines: 0, ...over,
});
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'GET /api/demo-project': demo() });
const { appState, t, route, routeId, routeQuery } = await import('../web/src/store.ts');
const { projects, projectsLoaded } = await import('../web/src/sessions.ts');
const { demoView } = await import('../web/src/demo-project.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Projects } = await import('../web/src/screens/Projects.tsx');
const tr = t.value;

const built = MODULES.map((m) => m.id);
const view = (over: Partial<ProjectView> & { id: string }): ProjectView => ({
  path: `/w/${over.id}`, name: over.id, exists: true, hidden: false, starred: false,
  worktrees: [], transcripts: 0, lastActivity: 0, ...over,
});
const space = () => view({ id: 's1', path: '/h/Battuta/my-space', name: 'Mi Espacio', space: true });
const example = () => view({ id: 'd1', path: '/h/Battuta/demo-project', name: 'Proyecto demo', demo: true });
const settings = (over: Partial<AppState> = {}): AppState => stateOf({
  lang: 'es',
  firstTime: { ask: false, parent: '/h/Battuta', parentHasContent: false },
  modules: { profile: 'development', start: 'development', on: built, ask: false },
  ...over,
});

const box = document.createElement('div');
document.body.append(box);
const card = () => box.querySelector('.first-project-card');
const labels = () => [...(card()?.querySelectorAll('button') ?? [])].map((b) => text(b));

beforeEach(async () => {
  await act(async () => { render(null, box); });
  demoView.value = null;
  server.calls.length = 0;
});

async function show(list: ProjectView[], over: {
  demo?: DemoProjectView;
  app?: Partial<AppState>;
  q?: string;
} = {}): Promise<void> {
  await act(async () => { render(null, box); });
  server.routes['GET /api/demo-project'] = over.demo ?? demo();
  appState.value = settings(over.app);
  projects.value = list;
  projectsLoaded.value = true;
  route.value = 'projects';
  routeId.value = null;
  routeQuery.value = new URLSearchParams();
  history.replaceState(null, '', '#/projects');
  await act(async () => { render(h(Projects, {}), box); });
  await act(() => settle(30));
  if (over.q !== undefined) {
    const search = box.querySelector<HTMLInputElement>('.projects-search-slot input')!;
    await act(async () => {
      search.value = over.q!;
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(() => settle(10));
  }
}

test('only Mi Space: the card shows the three advantages and the three actions', async () => {
  await show([space()]);
  assert.ok(card(), 'the card is there beside Mi Espacio');
  assert.ok(box.querySelector('.space-row.with-first > .pcard'), 'in the same row as Mi Espacio');
  assert.equal(text(card()!.querySelector('.ds-sheet-title')), tr('projects.first.title'));
  assert.equal(text(card()!.querySelector('.ds-meta')), tr('projects.first.lead'));
  assert.deepEqual(
    [...card()!.querySelectorAll('.first-project-item strong')].map(text),
    [`${tr('projects.first.together')}.`, `${tr('projects.first.knows')}.`, `${tr('projects.first.apart')}.`],
  );
  assert.deepEqual(labels(), [tr('projects.first.create'), tr('projects.first.useFolder'), tr('projects.first.tryDemo')]);
  assert.equal(box.querySelector('.ds-empty-notice'), null, 'no empty notice under the card');
});

test('nothing, without Mi Space: the offer and the card share one row and take the empty notice place', async () => {
  await show([]);
  assert.ok(card(), 'the card, with no projects at all');
  assert.equal(box.querySelector('.ds-empty-notice'), null, 'the empty notice is not also there');
  const row = box.querySelector('.first-project-row');
  assert.ok(row, 'the first-project row');
  assert.deepEqual([...row.children].map((el) => el.className), ['panel pcard space-card', 'ds-sheet first-project-card'], 'the Space offer and the card sit together');
  assert.deepEqual(labels(), [tr('projects.first.create'), tr('projects.first.useFolder'), tr('projects.first.tryDemo')]);
});

test('without Mi Space and without the Space offer, the first-project card is alone and takes the whole row', async () => {
  await show([], { app: { firstTime: { ask: true, parent: '/h/Battuta', parentHasContent: false } } });
  const row = box.querySelector('.first-project-row');
  assert.ok(row);
  assert.equal(row.children.length, 1);
  assert.ok(row.querySelector(':scope > .first-project-card:only-child'), 'alone in the row');
  const css = readFileSync(new URL('../web/src/screens/projects/first-project-card.css', import.meta.url), 'utf8');
  assert.match(css, /\.first-project-row\s*>\s*\.first-project-card:only-child\s*\{[\s\S]*?grid-column:\s*1\s*\/\s*-1/);
});

test('without Mi Space but with another project, the Space offer still shows on its own', async () => {
  await show([view({ id: 'p1', name: 'tienda', lastActivity: Date.now() })]);
  assert.equal(card(), null, 'there is already a project of the person\'s own');
  assert.ok(box.querySelector('.pcard.space-card'), 'Mi Espacio is still offered');
  assert.equal(box.querySelector('.first-project-row'), null);
});

test('Mi Space and the demo: the card stays, without the demo button', async () => {
  await show([space(), example()], { demo: demo({ state: 'there', projectId: 'd1' }) });
  assert.ok(card(), 'the card is still there');
  assert.deepEqual(labels(), [tr('projects.first.create'), tr('projects.first.useFolder')], 'the demo already exists');
});

test('any other project: the card goes away by itself', async () => {
  await show([space(), view({ id: 'p1', name: 'tienda', lastActivity: Date.now() })]);
  assert.equal(card(), null);
});

test('it goes as soon as a project arrives, even from another tab', async () => {
  await show([space()]);
  assert.ok(card());
  await act(async () => { projects.value = [space(), view({ id: 'p2', name: 'informes' })]; });
  await act(() => settle(10));
  assert.equal(card(), null, 'the list changed: the card goes without a reload');
});

test('a typed search hides it, even when only Mi Space is left', async () => {
  await show([space()], { q: 'zzz' });
  assert.equal(card(), null, 'it is not a search result');
  assert.ok(box.querySelector('.ds-empty-notice'), 'the search says there is no match');
  const search = box.querySelector<HTMLInputElement>('.projects-search-slot input')!;
  await act(async () => {
    search.value = '';
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(() => settle(10));
  assert.ok(card(), 'clearing the search brings it back');
});

test('with only removed projects, the card still takes the empty notice place beside the restore offer', async () => {
  await show([
    { ...space(), hidden: true },
    view({ id: 'gone', name: 'borrado', hidden: true, exists: false, deleted: { to: 'system-trash', trashId: null } }),
  ]);
  assert.ok(card(), 'nothing visible, but the card');
  assert.equal(box.querySelector('.ds-empty-notice'), null);
  const row = box.querySelector('.first-project-row');
  assert.deepEqual([...row!.children].map((el) => el.className), ['panel pcard space-card', 'ds-sheet first-project-card'], 'the restore offer and the card sit together');
});

test('«Create a project» opens the box in New; «Use a folder» opens it in Folder', async () => {
  await show([space()]);
  await act(async () => { button(box, tr('projects.first.create')).click(); });
  await act(() => settle(20));
  assert.equal(location.hash, '#/projects/add?mode=new');
  routeId.value = 'add';
  routeQuery.value = new URLSearchParams('mode=new');
  await act(async () => { render(h(Projects, {}), box); });
  await act(() => settle(20));
  assert.ok(box.querySelector('.add-dialog'), 'the add box is open');
  assert.ok(
    [...box.querySelectorAll<HTMLInputElement>('.add-dialog input')].some((i) => !!i.labels?.[0] && text(i.labels[0]) === tr('projects.newName')),
    'it starts in New: the name field is there without pressing a tab',
  );

  await show([space()]);
  await act(async () => { button(box, tr('projects.first.useFolder')).click(); });
  await act(() => settle(20));
  assert.equal(location.hash, '#/projects/add?mode=folder');
  routeId.value = 'add';
  routeQuery.value = new URLSearchParams('mode=folder');
  await act(async () => { render(h(Projects, {}), box); });
  await act(() => settle(20));
  assert.ok(
    [...box.querySelectorAll<HTMLInputElement>('.add-dialog input')].some((i) => !!i.labels?.[0] && text(i.labels[0]) === tr('projects.folder')),
    'it starts in Folder: the path field is there',
  );
});

test('keyboard: the three actions are buttons and closing the box returns the focus to the one that opened it', async () => {
  await show([space()]);
  const actions = [...card()!.querySelectorAll('button')];
  assert.equal(actions.length, 3, 'the three actions are buttons');
  for (const action of actions) assert.notEqual(action.tabIndex, -1, 'each one is reached with Tab');

  const create = button(box, tr('projects.first.create'));
  create.focus();
  await act(async () => { create.click(); });
  await act(() => settle(20));
  if (!box.querySelector('.add-dialog')) {
    routeId.value = 'add';
    routeQuery.value = new URLSearchParams('mode=new');
    await act(async () => { render(h(Projects, {}), box); });
    await act(() => settle(20));
  }
  const dialog = box.querySelector('.add-dialog');
  assert.ok(dialog, 'the box is open');
  await act(async () => { dialog!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  await act(() => settle(20));
  if (box.querySelector('.add-dialog')) {
    routeId.value = null;
    routeQuery.value = new URLSearchParams();
    await act(async () => { render(h(Projects, {}), box); });
    await act(() => settle(20));
  }
  await until(() => document.activeElement === button(box, tr('projects.first.create')), 'the focus back on its button', 2000);
});

test('the demo is offered only while it is available, and its action makes it and opens it', async () => {
  await show([space()], { demo: demo({ state: 'foreign' }) });
  assert.deepEqual(labels(), [tr('projects.first.create'), tr('projects.first.useFolder')], 'a demo folder that is not ours: no action');

  server.routes['POST /api/demo-project'] = () => ({ project: { id: 'pd', path: '/h/Battuta/demo-project', name: 'Proyecto demo' } });
  await show([space()]);
  await act(async () => { button(box, tr('projects.first.tryDemo')).click(); });
  await act(() => settle(30));
  assert.deepEqual(server.to('POST /api/demo-project').map((c) => c.body), [{ action: 'create' }]);
  assert.equal(location.hash, '#/project/pd', 'made, it opens it');
});

test('Office: the same ideas in its words, with no git, repository or clone', async () => {
  await show([space()], {
    app: {
      modules: { profile: 'office', start: 'office', on: built.filter((m) => m !== 'vcs' && m !== 'worktrees' && m !== 'terminal'), ask: false },
    },
  });
  const words = text(card());
  assert.equal(text(card()!.querySelector('.ds-meta')), tr('projects.first.leadOffice'));
  assert.match(words, /expediente/);
  assert.match(words, /conversaciones/);
  assert.match(words, /documentos/);
  assert.doesNotMatch(words, /sesiones|ficheros|rutinas|git|repositorio|clonar/i);
  await act(async () => { button(box, tr('projects.first.create')).click(); });
  await act(() => settle(20));
  routeId.value = 'add';
  routeQuery.value = new URLSearchParams('mode=new');
  await act(async () => { render(h(Projects, {}), box); });
  await act(() => settle(20));
  const modes = [...box.querySelectorAll('[role=radio]')].map(text);
  assert.deepEqual(modes, [tr('projects.modeFolder'), tr('projects.modeNew')], 'no Clonar in Oficina');
});

test('Oficina is read as the rest of the interface: no git (`!isOn(\'vcs\')`), not the profile\'s name', async () => {
  await show([space()], {
    app: {
      modules: { profile: 'development', start: 'development', on: built.filter((m) => m !== 'vcs' && m !== 'worktrees' && m !== 'terminal'), ask: false },
    },
  });
  assert.equal(text(card()!.querySelector('.ds-meta')), tr('projects.first.leadOffice'));
});

test('the card\'s spacing and its column come from the scheme tokens, and its demo action has a finger\'s height', () => {
  const css = readFileSync(new URL('../web/src/screens/projects/first-project-card.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /\b(?:8|10|16)px\b/, 'no hand-written gap');
  assert.doesNotMatch(css, /minmax\(220px, 280px\)|line-height:\s*1\.5\b/, 'no hand-written column or line height');
  assert.match(css, /--s-sheet-gap/);
  assert.match(css, /--s-col-gap/);
  assert.match(css, /--s-page-aside/);
  assert.match(css, /--s-lh-ui/);
  assert.match(css, /\.space-card\s+\.mono\s*\{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(css, /@media \(max-width: 899\.98px\) and \(pointer: coarse\)\s*\{[\s\S]*\.first-project-demo\s*\{\s*min-height:\s*var\(--s-control-touch\)/);
});

test('in English, the card and its actions', async () => {
  await show([space()], { app: { lang: 'en' } });
  const en = t.value;
  assert.equal(text(card()!.querySelector('.ds-sheet-title')), en('projects.first.title'));
  assert.deepEqual(labels(), [en('projects.first.create'), en('projects.first.useFolder'), en('projects.first.tryDemo')]);
});
