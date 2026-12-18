import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { until } from './until.ts';
import type { ProjectView } from '../src/shared/api.ts';
import type { UsageView } from '../src/shared/usage.ts';

/**
 * Uso and Entregables keep their project in the address too (`?project=<id>`, one convention with
 * Rutinas, Biblioteca and Recetas): a link carries it, a reload keeps it even when the
 * list of projects arrives after the page, and «todos» takes the piece out. Made-up data only.
 */
mock.timers.enable({ apis: ['setInterval'] });
// The tab opens on a link with the project in it, as the project's panel leaves it.
location.hash = '#/usage?project=p1';
const view = (over: Partial<UsageView> = {}): UsageView => ({
  range: 'week', from: 0,
  totals: { costUsd: 1, tokens: 1000, turns: 2, unpriced: 0, plan: 0, untokened: 0 },
  series: [], byProject: [{ key: '/w/tienda', costUsd: 1, tokens: 1000, turns: 2, unpriced: 0, plan: 0, untokened: 0 }], bySession: [], byProvider: [], byAssistant: [], choices: [], bySubagent: [], limits: [],
  outside: { tokens: 0, sessions: 0 }, ...over,
});
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/usage': view(),
  'GET /api/deliverables': { delivered: [], suggested: [], projects: ['/w/tienda', '/w/blog'] },
  'GET /api/library': { layers: [], proposals: [], bridge: { state: 'ok', claude: { version: '2.0.0', min: '1.0.0', tooOld: false, usingBundled: false } } },
  'GET /api/recipes': { recipes: [], proposals: [], bridge: { state: 'ok', claude: { version: '2.0.0', min: '1.0.0', tooOld: false, usingBundled: false } } },
  'GET /api/panel/project/p1/git/status': { writable: true, branch: 'main', upstream: null, ahead: 0, behind: 0, files: [] },
});
const { appState, t, routeQuery } = await import('../web/src/store.ts');
const { projects, sessions } = await import('../web/src/sessions.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { cloudView } = await import('../web/src/usage.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Usage } = await import('../web/src/screens/Usage.tsx');
const { DeliverablesScreen } = await import('../web/src/screens/DeliverablesScreen.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;

const box = document.createElement('div');
document.body.append(box);
const project = (id: string, path: string, name: string): ProjectView => ({ id, path, name, exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: Date.now() });
const p1 = project('p1', '/w/tienda', 'tienda');
const p2 = project('p2', '/w/blog', 'blog');
const delivered = (path: string) => ({
  id: 'd1', marked: true, path: `${path}/informe.md`, rel: 'informe.md', kind: 'file' as const, at: Date.now(), caption: null,
  origin: 'session' as const, sessionId: null, sessionName: null, handedOut: null, routineId: null, routineName: null, open: null,
  projectPath: path, exists: true,
});

async function flush() { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); }
async function navigated() { await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); }); await flush(); }
/**
 * Until Entregables was read with these projects (it reads a moment after a change, several events
 * coming together): the condition itself, not a time.
 */
async function untilAsked(paths: string[], what: string) {
  await until(async () => {
    await flush();
    const q = server.to('GET /api/deliverables').at(-1)?.query;
    return !!q && q.getAll('project').join(' ') === paths.join(' ');
  }, what);
}
async function at(hash: string) { location.hash = hash; await navigated(); }
async function show(screen: 'usage' | 'deliverables', ps = [p1, p2]) {
  projects.value = ps;
  await act(async () => { render(null, box); });
  await act(async () => { render(h(screen === 'usage' ? Usage : DeliverablesScreen, {}), box); });
  await flush();
}
const select = () => box.querySelector<HTMLSelectElement>(`select[aria-label="${tr('usage.projectLabel')}"]`);
afterEach(async () => {
  await act(async () => { render(null, box); });
  location.hash = '';
  routeQuery.value = new URLSearchParams();
  projects.value = [];
  sessions.value = [];
  cloudView.value = { routines: [], at: null, error: null, busy: false, incomplete: false };
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [] };
  server.calls.length = 0;
});

test('a link with the project opens Uso filtered, and the selector says so by id', async () => {
  assert.equal(routeQuery.value.get('project'), 'p1', 'the address read at load keeps its project');
  await show('usage');
  assert.equal(server.to('GET /api/usage').at(-1)?.query.get('project'), '/w/tienda', 'that project’s turns');
  assert.equal(select()?.value, 'p1', 'the selector says which project, by its id');
  assert.deepEqual([...select()!.querySelectorAll('option')].map((o) => o.value).sort(), ['', 'p1', 'p2']);
});

test('Uso: «todos» takes the project out of the address, and «atrás» brings it back', async () => {
  await show('usage');
  const pick = async (value: string) => {
    const s = select()!;
    await act(async () => { s.value = value; s.dispatchEvent(new Event('change')); });
    await navigated();
  };
  await pick('');
  assert.equal(location.hash, '#/usage', 'no project: the plain Uso');
  assert.equal(server.to('GET /api/usage').at(-1)?.query.get('project'), null);
  await pick('p2');
  assert.equal(location.hash, '#/usage?project=p2');
  assert.equal(server.to('GET /api/usage').at(-1)?.query.get('project'), '/w/blog');
  // The browser's back: it puts the previous address back and tells the page.
  await at('#/usage');
  assert.equal(select()!.value, '', 'no project again');
  assert.equal(server.to('GET /api/usage').at(-1)?.query.get('project'), null);
});

/** Entregables' «Filtros» popover, open, and its project boxes by name. */
async function filters() {
  if (!box.querySelector('.ds-filter-pop')) await act(async () => { box.querySelector<HTMLButtonElement>('.ds-filter-trigger')!.click(); });
  await flush();
  return [...box.querySelectorAll<HTMLInputElement>('.ds-filter-pop input[type="checkbox"]')].map((i) => ({ name: text(i.closest('label')), box: i }));
}
const checked = async () => (await filters()).filter((x) => x.box.checked).map((x) => x.name);

test('picks several projects with checkboxes and keeps them in the address', async () => {
  await at('#/deliverables?project=p1');
  await show('deliverables');
  await untilAsked(['/w/tienda'], 'that project’s tray');
  assert.deepEqual((await filters()).map((x) => x.name), ['tienda', 'blog'], 'only projects with deliverables, as the server lists them');
  assert.deepEqual(await checked(), ['tienda']);
  await act(async () => { (await filters()).find((x) => x.name === 'blog')!.box.click(); });
  await navigated();
  assert.equal(location.hash, '#/deliverables?project=p1&project=p2', 'ids in the address, one per project');
  await untilAsked(['/w/tienda', '/w/blog'], 'both paths to the server');
  // A reload with that address: the same filters.
  await act(async () => { render(null, box); });
  server.calls.length = 0;
  await at('#/deliverables?project=p1&project=p2');
  await show('deliverables');
  await untilAsked(['/w/tienda', '/w/blog'], 'both paths again after the reload');
  assert.deepEqual(await checked(), ['tienda', 'blog']);
  // Unticking one leaves the other.
  await act(async () => { (await filters()).find((x) => x.name === 'tienda')!.box.click(); });
  await navigated();
  assert.equal(location.hash, '#/deliverables?project=p2');
  await untilAsked(['/w/blog'], 'only blog');
});

test('Entregables: a project id that no longer exists is dropped, the others still filter', async () => {
  await at('#/deliverables?project=gone&project=p1');
  await show('deliverables');
  await untilAsked(['/w/tienda'], 'the known project only');
  assert.deepEqual([...box.querySelectorAll('.ds-chip-label')].map((c) => text(c)), ['tienda']);
  // Only unknown ones: nothing to filter by.
  await act(async () => { render(null, box); });
  server.calls.length = 0;
  await at('#/deliverables?project=gone');
  await show('deliverables');
  await untilAsked([], 'every project');
  assert.equal(box.querySelector('.ds-chip'), null);
});

test('the projects arrive after the page opened: Uso filters when they do', async () => {
  // A reload: the address is read before the list of projects, which arrives a moment later.
  await at('#/usage?project=p1');
  await show('usage', []);
  assert.equal(server.to('GET /api/usage').at(-1)?.query.get('project'), null, 'nothing to filter by yet');
  await act(async () => { projects.value = [p1, p2]; });
  await flush();
  assert.equal(server.to('GET /api/usage').at(-1)?.query.get('project'), '/w/tienda', 'and it filters once the project is known');
  assert.equal(select()?.value, 'p1');
});

test('the projects arrive after the page opened: Entregables filters when they do', async () => {
  await at('#/deliverables?project=p1');
  await show('deliverables', []);
  await untilAsked([], 'nothing to filter by yet');
  await act(async () => { projects.value = [p1, p2]; });
  await untilAsked(['/w/tienda'], 'and it filters once the project is known');
});
