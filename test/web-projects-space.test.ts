import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { failure, fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView } from '../src/shared/api.ts';

/**
 * Mi Espacio in the lists: always first in Proyectos and in the rail,
 * with a quiet house at its name, without a star and without falling into «Sin actividad reciente».
 * Still a normal project: renamed and deleted like the rest; once it is gone, its card comes back.
 * A favourite project carries a small star in the rail, only as a sign. Made-up projects only.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t, route, routeId } = await import('../web/src/store.ts');
const { projects, sessions, externalLive } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Projects } = await import('../web/src/screens/Projects.tsx');
const { NavRail } = await import('../web/src/shell/NavRail.tsx');

const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
async function show(node: Parameters<typeof render>[0]): Promise<void> {
  await act(async () => { render(null, box); });
  await act(async () => { render(node, box); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
}
/** The rail's project rows (the door to all projects sits outside this list). */
const projectRows = () => [...box.querySelectorAll<HTMLButtonElement>('.bt-rail-projects button.bt-rail-item')]
  .filter((b) => b.querySelector('.bt-rail-item-label'));
/** The first path of the row's icon, to tell the house from the folder and the star. */
const iconOf = (row: Element) => row.querySelector('svg path')?.getAttribute('d') ?? '';
const HOME_PATH = 'M4 11.5L12 5l8 6.5';
const FOLDER_PATH = 'M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z';
const STAR_PATH = 'M12 3.5l2.6 5.3 5.9.9-4.25 4.1 1 5.8L12 16.9l-5.25 2.7 1-5.8L3.5 9.7l5.9-.9z';

const view = (over: Partial<ProjectView> & { id: string }): ProjectView =>
  ({ path: `/w/${over.id}`, name: over.id, exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0, ...over });
const spaceNow = () => view({ id: 's1', path: '/h/Battuta/mi-espacio', name: 'Mi Espacio', space: true });
const week = () => Date.now();

test('Proyectos: Mi Espacio has its own card first, quiet or not, with its mark and its own actions', async () => {
  // Deliberately not the order the server sends: the page must not undo it.
  const busy = view({ id: 'p1', name: 'tienda', transcripts: 3, lastActivity: week() });
  const quiet = view({ id: 'p2', name: 'blog' });
  appState.value = stateOf({ lang: 'es', firstTime: { ask: false, parent: '/h/Battuta', parentHasContent: false } });
  projects.value = [busy, spaceNow(), quiet];
  route.value = 'projects';
  routeId.value = '';
  await show(h(Projects, {}));

  const rows = [...box.querySelectorAll('.pcard')];
  assert.equal(text(rows[0]?.querySelector('.pcard-name')), 'Mi Espacio', 'first, above a project with activity');
  assert.ok(box.querySelector('.space-row .pcard'), 'in its own row, not in «Sin actividad reciente»');
  const house = box.querySelector('.space-row .space-mark');
  assert.equal(house?.tagName.toLowerCase(), 'svg', 'its quiet mark is a house icon, not a chip');
  assert.equal(house?.getAttribute('aria-label'), tr('projects.spaceMark'), 'called «Tu espacio»');
  assert.equal(text(house), tr('projects.spaceMark'), 'and so is its tooltip');
  assert.deepEqual([...box.querySelectorAll('.quiet-row .name')].map((x) => text(x)), ['blog'], 'the quiet group is the others');
  assert.deepEqual([...box.querySelectorAll('.mini-section .pgrid .pcard-name')].map((x) => text(x)), ['tienda'], 'the active group is the others');

  // Still a normal project: renamed, and removed or deleted from its «⋯».
  const name = 'Mi Espacio';
  assert.ok(box.querySelector(`.space-row [aria-label="${tr('projects.renameOf', { name })}"]`), 'rename');
  assert.ok(box.querySelector(`.space-row [aria-label="${tr('projects.moreOf', { name })}"]`), 'its «⋯»');
  assert.equal(box.querySelector('.space-row .star'), null, 'no star: it is always first and cannot be moved');
});

test('Rail: Mi Espacio is first and stays even when it is quiet, with its house', async () => {
  const busy = view({ id: 'p1', name: 'tienda', transcripts: 3, lastActivity: week() });
  appState.value = stateOf({ lang: 'es', firstTime: { ask: false, parent: '/h/Battuta', parentHasContent: false } });
  projects.value = [busy, spaceNow(), view({ id: 'p2', name: 'blog' })];
  sessions.value = [];
  externalLive.value = [];
  await show(h(NavRail, { collapsed: false, onToggle: () => {} }));

  // The rail is pure: one row per project, Mi Espacio first even when it is quiet.
  const rows = projectRows();
  assert.deepEqual(rows.map((r) => text(r.querySelector('.bt-rail-item-label'))), ['Mi Espacio', 'tienda'], 'first, and the quiet one is only there because it is Mi Espacio');
  assert.equal(iconOf(rows[0]!), HOME_PATH, 'a house, not a folder and not a chip');
  assert.equal(rows[1]!.querySelector('.ds-project-avatar')?.textContent?.trim(), 'ti', 'the rest carry their two letters in a square');
  assert.equal(rows[0]!.querySelector('.star, .star-mark'), null, 'not a star either');
});

test('Rail: a favourite carries a small star, never Mi Espacio', async () => {
  // Mi Espacio is starred here on purpose: the rail still does not show it, it is always first.
  const space = view({ id: 's1', path: '/h/Battuta/mi-espacio', name: 'Mi Espacio', space: true, starred: true });
  appState.value = stateOf({ lang: 'es', firstTime: { ask: false, parent: '/h/Battuta', parentHasContent: false } });
  projects.value = [view({ id: 'p1', name: 'tienda', transcripts: 3, lastActivity: week(), starred: true }), space, view({ id: 'p2', name: 'blog', starred: true })];
  sessions.value = [];
  externalLive.value = [];
  await show(h(NavRail, { collapsed: false, onToggle: () => {} }));

  const rows = projectRows();
  assert.deepEqual(rows.map((r) => text(r.querySelector('.bt-rail-item-label'))), ['Mi Espacio', 'tienda', 'blog'], 'first, then the favourites');
  assert.equal(iconOf(rows[0]!), HOME_PATH, 'Mi Espacio keeps its house');
  assert.notEqual(iconOf(rows[0]!), STAR_PATH, 'Mi Espacio never carries a star');
  for (const row of rows.slice(1)) {
    assert.equal(iconOf(row), STAR_PATH, 'a small star, as the icon of the row');
    assert.equal(row.querySelectorAll('button').length, 0, 'a sign, not an action: the star lives in the card');
  }
});

test('a deleted Mi Espacio falls out of the lists and its card comes back in Proyectos', async () => {
  appState.value = stateOf({ lang: 'es', firstTime: { ask: false, parent: '/h/Battuta', parentHasContent: false } });
  projects.value = [{ ...spaceNow(), hidden: true, exists: false, deleted: { to: 'system-trash', trashId: null } }];
  await show(h(Projects, {}));
  assert.equal(box.querySelector('.space-row'), null, 'nothing left in the list');
  assert.ok(box.querySelector('.space-card'), 'the card of Mi Espacio is offered again');
});

test('a Mi Espacio removed from Battuta comes back from its card, with its own name, never as a second one', async () => {
  appState.value = stateOf({ lang: 'es', firstTime: { ask: false, parent: '/h/Battuta', parentHasContent: false } });
  projects.value = [{ ...spaceNow(), name: 'Trabajo', hidden: true }];
  route.value = 'projects';
  routeId.value = '';
  const before = server.routes['POST /api/projects/s1'];
  server.routes['POST /api/projects/s1'] = () => undefined;
  try {
    await show(h(Projects, {}));
    const card = box.querySelector('.space-card') as HTMLElement;
    assert.ok(card, 'the card is offered');
    assert.equal(text(card.querySelector('.pcard-name')), 'Trabajo', 'its own name, not the default «Mi Espacio»');
    assert.equal(text(card.querySelector('.ds-badge')), tr('projects.bringBack'), '«Devolver», not «Crear»');
    await act(async () => { card.click(); });
    await settle();
    assert.deepEqual(server.to('POST /api/projects/s1').map((c) => c.body), [{ hidden: false }], 'the one that was removed comes back');
    assert.equal(server.to('POST /api/first-time').length, 0, 'and nothing new is made');
  } finally {
    if (before === undefined) delete server.routes['POST /api/projects/s1'];
    else server.routes['POST /api/projects/s1'] = before;
  }
});

test('two clicks on «Devolver» make one request and one landing', async () => {
  const { later } = await import('./web-dom.ts');
  server.calls.length = 0;
  appState.value = stateOf({ lang: 'es', firstTime: { ask: false, parent: '/h/Battuta', parentHasContent: false } });
  projects.value = [{ ...spaceNow(), hidden: true }];
  const before = server.routes['POST /api/projects/s1'];
  const slow = later<unknown>();
  server.routes['POST /api/projects/s1'] = () => slow.promise;
  try {
    await show(h(Projects, {}));
    const card = box.querySelector('.space-card') as HTMLElement;
    await act(async () => { card.click(); });
    await settle();
    await act(async () => { card.click(); });
    await settle();
    assert.equal(server.to('POST /api/projects/s1').length, 1, 'the second click is ignored while the first is on its way');
    await act(async () => { slow.resolve(undefined); });
    await settle();
  } finally {
    if (before === undefined) delete server.routes['POST /api/projects/s1'];
    else server.routes['POST /api/projects/s1'] = before;
  }
});

test('the first time\'s screen offers «Devolver» with the removed space, not a second one', async () => {
  const { FirstRun } = await import('../web/src/screens/first-run/FirstRun.tsx');
  server.calls.length = 0;
  appState.value = stateOf({ lang: 'es', firstTime: { ask: true, parent: '/h/Battuta', parentHasContent: false }, startup: { code: 'ready-account', ready: true, block: false, warnings: [], engine: { source: 'path', path: '/bin/claude', version: '2.1.320', reference: '2.1.316', forced: false, needsShell: false }, auth: { known: true, kind: 'account', method: 'oauth', provider: null }, claudeAuth: 'account', claudeKey: false, provider: null, server: false, secretsEnvOnly: false, terminal: true, limit: null }, ready: ['claude-code'], blocked: false });
  projects.value = [];
  const before = server.routes['POST /api/projects/s1'];
  const beforeFirst = server.routes['POST /api/first-time'];
  server.routes['POST /api/first-time'] = (c: { body: { action: string } }) => (c.body.action === 'start'
    ? failure(409, 'space-removed', { project: { ...spaceNow(), name: 'Trabajo', hidden: true } })
    : { firstTime: { ask: false, parent: '/h/Battuta', parentHasContent: false } });
  server.routes['POST /api/projects/s1'] = () => undefined;
  try {
    await show(h(FirstRun, {}));
    await settle();
    const card = box.querySelector('.space-card') as HTMLElement;
    assert.ok(card, 'the screen shows the card instead of making another one');
    assert.equal(text(card.querySelector('.pcard-name')), 'Trabajo', 'with the name it had');
    await act(async () => { card.click(); });
    await settle();
    assert.deepEqual(server.to('POST /api/projects/s1').map((c) => c.body), [{ hidden: false }], 'brings the one back');
    assert.deepEqual(server.to('POST /api/first-time').map((c) => c.body), [{ action: 'start' }], 'never a second one; «Empezar» still to press');
    assert.equal(box.querySelector('.space-card'), null, 'the card goes once it is back');
  } finally {
    if (before === undefined) delete server.routes['POST /api/projects/s1'];
    else server.routes['POST /api/projects/s1'] = before;
    if (beforeFirst === undefined) delete server.routes['POST /api/first-time'];
    else server.routes['POST /api/first-time'] = beforeFirst;
  }
});

test('a «Devolver» that fails says so', async () => {
  const { toast } = await import('../web/src/toast.ts');
  const { bringBack } = await import('../web/src/components/ProjectActions.tsx');
  const before = server.routes['POST /api/projects/s1'];
  server.routes['POST /api/projects/s1'] = () => failure(500, 'boom');
  const shown = () => toast.value;
  toast.value = null;
  try {
    await act(async () => { await bringBack(spaceNow()); });
    assert.equal(shown()?.text, tr('projects.bringBackFailed', { name: 'Mi Espacio' }));
  } finally {
    toast.value = null;
    if (before === undefined) delete server.routes['POST /api/projects/s1'];
    else server.routes['POST /api/projects/s1'] = before;
  }
});

test('a reload that fails after «Devolver» is not taken for a bring-back that failed', async () => {
  const { toast } = await import('../web/src/toast.ts');
  const { projectEntries } = await import('../web/src/components/ProjectActions.tsx');
  const beforePost = server.routes['POST /api/projects/s1'];
  const beforeList = server.routes['GET /api/projects'];
  server.routes['POST /api/projects/s1'] = () => undefined;
  server.routes['GET /api/projects'] = () => failure(500, 'boom');
  server.calls.length = 0;
  const shown = () => toast.value;
  toast.value = null;
  try {
    const entry = projectEntries({ ...spaceNow(), hidden: true }).find((e) => e.label === tr('projects.bringBack'))!;
    await act(async () => { entry.run!(); });
    await settle();
    assert.equal(server.to('POST /api/projects/s1').length, 1, 'the server brought it back');
    assert.equal(shown(), null, 'and the failed reload says nothing about the bring-back');
  } finally {
    toast.value = null;
    if (beforePost === undefined) delete server.routes['POST /api/projects/s1'];
    else server.routes['POST /api/projects/s1'] = beforePost;
    if (beforeList === undefined) delete server.routes['GET /api/projects'];
    else server.routes['GET /api/projects'] = beforeList;
  }
});
