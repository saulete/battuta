import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView, RoutineView } from '../src/shared/api.ts';

/**
 * The project filter of Rutinas lives in the address: `#/routines?project=<id>` for the
 * list of one project, and `#/routines/<row>?project=<id>` with a routine chosen. A link carries it,
 * «atrás» goes back, clearing it leaves the plain Rutinas, and a row the filter leaves out is said,
 * never swapped for another. Made-up data only.
 */
mock.timers.enable({ apis: ['setInterval'] });
// The tab opens on a link with the project in it, as the project's panel leaves it.
location.hash = '#/routines?project=p1';
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/deliverables': { delivered: [], suggested: [], projects: [] },
  'GET /api/library': { layers: [], proposals: [], bridge: { state: 'ok', claude: { version: '2.0.0', min: '1.0.0', tooOld: false, usingBundled: false } } },
  'GET /api/recipes': { recipes: [], proposals: [], bridge: { state: 'ok', claude: { version: '2.0.0', min: '1.0.0', tooOld: false, usingBundled: false } } },
  'GET /api/panel/project/p1/git/status': { writable: true, branch: 'main', upstream: null, ahead: 0, behind: 0, files: [] },
});
const { appState, t, routeId, routeQuery } = await import('../web/src/store.ts');
const { projects, sessions } = await import('../web/src/sessions.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { cloudView } = await import('../web/src/usage.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Routines, RoutinesScreen } = await import('../web/src/screens/routines/index.ts');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;

const box = document.createElement('div');
document.body.append(box);
const project = (id: string, path: string, name: string): ProjectView => ({ id, path, name, exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: Date.now() });
const routine = (over: Partial<RoutineView> = {}): RoutineView => ({
  id: 'r1', name: 'resumen', projectPath: '/w', kind: 'ai', schedule: '0 9 * * *', missed: 'once', notify: 'problems',
  paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [], ...over,
});
const p1 = project('p1', '/w/tienda', 'tienda');
const p2 = project('p2', '/w/blog', 'blog');
const p3 = project('p3', '/w/vacia', 'vacia');
/** Two routines, one of each project, both due today: the list says whose they are by their names. */
const view = (now: number) => ({
  routines: [
    routine({ id: 'a', name: 'pedidos-del-dia', projectPath: '/w/tienda', next: now + 3_600_000 }),
    routine({ id: 'b', name: 'resumen-semanal', projectPath: '/w/blog', next: now + 3_600_000 }),
  ],
  scheduled: [], proposals: [], attention: [],
});
async function flush() { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); }
/** The browser tells the page the address changed: what it does after a reload, «atrás» or a click. */
async function navigated() { await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); }); await flush(); }
/** The tab opens on `hash`, as after a reload of a link. */
async function at(hash: string) { location.hash = hash; await navigated(); }
async function open(hash = '#/routines?project=p1', ps = [p1, p2, p3]) {
  projects.value = ps;
  const v = view(Date.now());
  server.routes['GET /api/routines'] = v;
  routinesView.value = v;
  await at(hash);
  await act(async () => { render(null, box); });
  await act(async () => { render(h(Routines, {}), box); });
  await flush();
}
const rows = () => [...box.querySelectorAll<HTMLButtonElement>('.rt-item')];
const row = (name: string) => rows().find((b) => text(b).includes(name))!;
/** The project filter, in «Filtros» (opened first); null when it is not offered. */
async function projectChoice(): Promise<HTMLFieldSetElement | null> {
  if (!box.querySelector('.rt-project-choice')) {
    const trigger = box.querySelector<HTMLButtonElement>('.ds-filter-trigger');
    if (!trigger) return null;
    await act(async () => { trigger.click(); });
    await flush();
  }
  return box.querySelector<HTMLFieldSetElement>('.rt-project-choice');
}
/** The project the filter says is chosen, by its id ('' for all of them). */
const chosenProject = async () => (await projectChoice())?.querySelector<HTMLInputElement>('input:checked')?.value;
async function pickProject(value: string) {
  const input = (await projectChoice())!.querySelector<HTMLInputElement>(`input[value="${value}"]`)!;
  await act(async () => { input.click(); });
  await navigated();
}
const detail = () => box.querySelector('.ds-md-detail');
afterEach(async () => {
  await act(async () => { render(null, box); });
  location.hash = '';
  routeQuery.value = new URLSearchParams();
  routeId.value = null;
  projects.value = [];
  sessions.value = [];
  cloudView.value = { routines: [], at: null, error: null, busy: false, incomplete: false };
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [] };
  server.calls.length = 0;
});

test('a link with the project opens Rutinas filtered, and the selector says so by id', async () => {
  assert.equal(routeQuery.value.get('project'), 'p1', 'the address read at load keeps its project');
  await open();
  const page = text(box);
  assert.match(page, /pedidos-del-dia/, 'its own');
  assert.doesNotMatch(page, /resumen-semanal/, 'the other project’s stays out');
  assert.equal(await chosenProject(), 'p1', 'the chosen project, by its id');
  assert.deepEqual([...(await projectChoice())!.querySelectorAll('input')].map((o) => o.value).sort(), ['', 'p1', 'p2'], 'the options carry ids, as the address does');
  assert.match(text(box.querySelector('.ds-col-chips')), /tienda/, 'and a chip says which one');
});

test('the selector rewrites the address and «todos» takes that piece out of it', async () => {
  await open();
  await pickProject('p2');
  assert.equal(location.hash, '#/routines?project=p2', 'the chosen project, by its id');
  assert.match(text(box.querySelector('.ds-md-list')), /resumen-semanal/, 'and the list follows the address');
  assert.doesNotMatch(text(box.querySelector('.ds-md-list')), /pedidos-del-dia/);

  await pickProject('');
  assert.equal(location.hash, '#/routines', 'no project: the plain list');
  const page = text(box);
  assert.match(page, /pedidos-del-dia/);
  assert.match(page, /resumen-semanal/);
});

test('«atrás» puts the address back and the list follows it', async () => {
  await open('#/routines');
  const historyBefore = history.length;
  assert.equal(text(box).includes('resumen-semanal'), true, 'every project’s, to begin with');
  await pickProject('p2');
  assert.equal(location.hash, '#/routines?project=p2', 'a new entry in the history');
  assert.equal(history.length, historyBefore + 1);
  assert.doesNotMatch(text(box.querySelector('.ds-md-list')), /pedidos-del-dia/, 'filtered');
  // The browser's back: it puts the previous address back and tells the page.
  await at('#/routines');
  assert.equal(await chosenProject(), '', 'no project again');
  assert.match(text(box), /pedidos-del-dia/, 'the previous list, as it was');
  assert.match(text(box), /resumen-semanal/);
});

test('the projects arrive after the page opened: filtering starts when they do, and a row keeps the address', async () => {
  // A reload: the address is read before the list of projects, which arrives a moment later.
  const v = view(Date.now());
  server.routes['GET /api/routines'] = v;
  routinesView.value = v;
  await at('#/routines?project=p1');
  await act(async () => { render(h(Routines, {}), box); });
  await flush();
  assert.match(text(box), /resumen-semanal/, 'nothing to filter by yet');
  assert.equal(await projectChoice(), null, 'nor a selector that could not name the projects');
  // A row clicked before the projects arrive does not drop the project: the address keeps what it says.
  await act(async () => { row('resumen-semanal').click(); });
  await navigated();
  assert.equal(location.hash, '#/routines/r-b?project=p1', 'the project, still there');
  await act(async () => { projects.value = [p1, p2, p3]; });
  await flush();
  assert.match(text(box), /pedidos-del-dia/, 'its own: the address is filtering now');
  assert.doesNotMatch(text(box), /resumen-semanal/, 'the other project’s stays out');
  assert.match(text(detail()), new RegExp(tr('routines.notInProject', { name: 'tienda' })), 'and the chosen row, which is not of it, is said');
});

test('a chosen routine keeps the project: both are in the address', async () => {
  await open();
  await act(async () => { row('pedidos-del-dia').click(); });
  await navigated();
  assert.equal(location.hash, '#/routines/r-a?project=p1', 'the routine and its project, both');
  assert.equal(routeId.value, 'r-a', 'the routine');
  assert.equal(routeQuery.value.get('project'), 'p1', 'and the project, after the page read the address again');
  assert.match(text(box.querySelector('.ac-canvas') ?? box), /pedidos-del-dia/, 'the chosen one is open');
  // «Todos los proyectos» from the selector: the row that is still listed keeps its place.
  await pickProject('');
  assert.equal(location.hash, '#/routines/r-a', 'the row, kept');
  assert.match(text(box.querySelector('.ac-canvas') ?? box), /pedidos-del-dia/, 'still open');
});

test('a row the filter leaves out is said, not swapped for another', async () => {
  await open('#/routines/r-b?project=p1');
  const side = detail()!;
  assert.match(text(side), new RegExp(tr('routines.notInProject', { name: 'tienda' })), 'said as it is');
  assert.doesNotMatch(text(side), /Cada día a las 09:00 · blog/, 'the other one is not drawn as if chosen');
  await act(async () => { [...side.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Todos los proyectos')!.click(); });
  await navigated();
  assert.equal(location.hash, '#/routines/r-b', 'the row keeps its place');
  assert.match(text(box), /resumen-semanal/, 'and it opens now');
});

test('the empty list’s «Todos los proyectos» keeps the row, as the selector does', async () => {
  await open('#/routines/r-a?project=p3');
  assert.match(text(box), new RegExp(tr('routines.noneInProject', { name: 'vacia' })), 'the project has none');
  await act(async () => { [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Todos los proyectos')!.click(); });
  await navigated();
  assert.equal(location.hash, '#/routines/r-a', 'the chosen row, kept');
  assert.match(text(box.querySelector('.ac-canvas') ?? box), /pedidos-del-dia/);
});

test('the calendar is a view of everything: a chosen project keeps it to the list', async () => {
  await open('#/routines/calendar?project=p1');
  assert.equal(box.querySelector('.cal'), null, 'no calendar while a project is chosen');
  const more = [...box.querySelectorAll('.ds-col-actions [role="menuitem"]')].map((x) => text(x));
  assert.ok(!more.includes(tr('routines.seeCalendar')), `and «Ver el calendario» is not offered: ${more.join(' | ')}`);
  assert.match(text(box), /pedidos-del-dia/);
  assert.doesNotMatch(text(box), /resumen-semanal/);
});

test('the old address of «Pedir un cambio» goes to the routine\'s detail (piece 3)', async () => {
  projects.value = [p1];
  const v = view(Date.now());
  server.routes['GET /api/routines'] = v;
  routinesView.value = v;
  location.hash = '#/routines/r-a/change';
  await navigated();
  await act(async () => { render(null, box); });
  await act(async () => { render(h(RoutinesScreen, {}), box); });
  await flush();
  assert.equal(location.hash, '#/routines/r-a', 'its detail, where «Pedir un cambio» is');
  assert.equal(box.querySelector('form.rn-steps'), null, 'never the old change screen');
});
