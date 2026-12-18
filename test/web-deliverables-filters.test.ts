import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { until } from './until.ts';
import type { DeliverableRow, ProjectView } from '../src/shared/api.ts';

/**
 * Entregables' one line of filters (spec 6.2): origin tabs, a «Filtros (n)» popover with the type
 * and the projects (a search box beyond 8), and removable chips only while a filter is on, the
 * projects in one chip that groups beyond two. Made-up data only.
 */
mock.timers.enable({ apis: ['setInterval'] });
let places: string[] = [];
const row = (projectPath: string): DeliverableRow => ({
  id: `d-${projectPath}`, marked: true, path: `${projectPath}/informe.md`, rel: 'informe.md', kind: 'file', at: Date.now(), caption: null,
  origin: 'session', sessionId: null, sessionName: null, handedOut: null, routineId: null, routineName: null, projectPath,
  exists: true, kept: false, notKept: null, state: null, open: null,
});
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/deliverables': () => ({ delivered: places.slice(0, 1).map(row), deliveredTotal: Math.min(1, places.length), suggested: [], projects: places, supersededTotal: 0 }),
});
const { appState, t, routeQuery } = await import('../web/src/store.ts');
const { projects, projectsLoaded } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { DeliverablesScreen } = await import('../web/src/screens/DeliverablesScreen.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;

const box = document.createElement('div');
document.body.append(box);
const project = (id: string, name: string): ProjectView => ({ id, path: `/w/${id}`, name, exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: Date.now() });
const four = [project('acme', 'Acme'), project('beta', 'Beta'), project('gamma', 'Gamma'), project('delta', 'Delta')];

async function flush() { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); }
async function navigated() { await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); }); await flush(); }
/** Until the list was read with what the filters say (Entregables reads again a moment after a change). */
async function untilAsked(ok: (q: URLSearchParams) => boolean, what: string) {
  await until(async () => {
    await flush();
    const q = server.to('GET /api/deliverables').at(-1)?.query;
    return !!q && ok(q);
  }, what);
}
const asked = (q: URLSearchParams) => q.getAll('project').join(' ');
async function show(hash: string, ps: ProjectView[]) {
  location.hash = hash;
  await navigated();
  projects.value = ps;
  places = ps.map((p) => p.path);
  await act(async () => { render(null, box); });
  await act(async () => { render(h(DeliverablesScreen, {}), box); });
  await until(async () => { await flush(); return !!box.querySelector('.ds-filter-trigger'); }, 'the filters drawn');
}
const trigger = () => box.querySelector<HTMLButtonElement>('.ds-filter-trigger')!;
const dialog = () => box.querySelector<HTMLElement>(`[role="dialog"][aria-label="${tr('deliverables.filters')}"]`);
const chips = () => [...box.querySelectorAll('.ds-chip')].map((c) => text(c.querySelector('.ds-chip-label')));
const lastQuery = () => server.to('GET /api/deliverables').at(-1)!.query;
async function openFilters() { await act(async () => { trigger().click(); }); await flush(); assert.ok(dialog(), 'the popover is open'); }
const choice = (label: string) => [...(dialog()?.querySelectorAll<HTMLInputElement>('input') ?? [])].find((i) => text(i.closest('label')) === label)!;
async function pick(label: string) { await act(async () => { choice(label).click(); }); await navigated(); }

afterEach(async () => {
  await act(async () => { render(null, box); });
  location.hash = '';
  routeQuery.value = new URLSearchParams();
  projects.value = [];
  places = [];
  server.calls.length = 0;
});

test('a filter keeps the document that is open in the address', async () => {
  await show('#/deliverables', four.slice(0, 2));
  const first = box.querySelector<HTMLButtonElement>('.ds-md-list .ds-row');
  assert.ok(first, 'a row');
  await act(async () => { first.click(); });
  await flush();
  const doc = routeQuery.value.get('doc');
  assert.ok(doc, 'the document is in the address');
  const tabs = box.querySelector(`[role="tablist"][aria-label="${tr('deliverables.filterLabel')}"]`)!;
  await act(async () => { [...tabs.querySelectorAll<HTMLButtonElement>('[role="tab"]')][1]!.click(); });
  await navigated();
  assert.equal(routeQuery.value.get('doc'), doc, 'the filter does not close it');
});

test('an unknown project in the address goes, and the open document stays', async () => {
  projectsLoaded.value = true;
  const doc = row(four[0]!.path).id;
  await show(`#/deliverables?project=no-such&doc=${encodeURIComponent(doc)}`, four);
  await until(async () => { await flush(); return routeQuery.value.get('project') === null; }, 'the unknown project gone');
  assert.equal(routeQuery.value.get('doc'), doc, 'the document stays');
});

test('origin tabs, a Filtros button with its count and removable chips', async () => {
  await show('#/deliverables', four.slice(0, 2));
  const tabs = box.querySelector(`[role="tablist"][aria-label="${tr('deliverables.filterLabel')}"]`);
  assert.deepEqual([...tabs!.querySelectorAll('[role="tab"]')].map((b) => text(b)), ['Todos', 'Sesiones', 'Rutinas']);
  assert.equal(tabs!.querySelector('[aria-selected="true"]')?.textContent, 'Todos');
  assert.equal(text(trigger()), 'Filtros', 'no count with no filter');
  assert.equal(box.querySelector('.ds-col-chips'), null, 'no chips with no filter');
  assert.equal(box.querySelector('select'), null, 'the old project selector is gone');

  await act(async () => { [...tabs!.querySelectorAll<HTMLButtonElement>('[role="tab"]')][2]!.click(); });
  await navigated();
  assert.equal(location.hash, '#/deliverables?origin=routine', 'the origin is kept in the address');
  await untilAsked((q) => q.get('origin') === 'routine', 'the routines asked for');

  // From the keyboard: the button has the focus when it opens.
  trigger().focus();
  await openFilters();
  assert.equal(trigger().getAttribute('aria-expanded'), 'true');
  await pick('Documentos');
  await untilAsked((q) => q.get('kind') === 'document', 'the documents asked for');
  assert.equal(text(trigger()), 'Filtros (1)');
  assert.ok(dialog(), 'the popover stays open while choosing');
  await pick('Acme');
  await untilAsked((q) => asked(q) === '/w/acme', 'Acme asked for');
  assert.equal(lastQuery().get('kind'), 'document', 'with the type still on');
  assert.equal(location.hash, '#/deliverables?project=acme&kind=document&origin=routine');
  assert.equal(text(trigger()), 'Filtros (2)');
  assert.deepEqual(chips(), ['Documentos', 'Acme']);

  // Esc closes it and the focus goes back to the button.
  assert.ok(dialog()!.contains(document.activeElement), 'the focus is inside while it is open');
  await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  await flush();
  assert.equal(dialog(), null);
  // The focus goes back once the page has drawn the closing (a timer of the focus trap), not in it.
  await until(async () => { await flush(); return document.activeElement === trigger(); }, 'the focus back on the button');

  // A chip's × takes that filter away.
  await act(async () => { box.querySelector<HTMLButtonElement>(`button[aria-label="${tr('deliverables.chipRemove', { name: 'Documentos' })}"]`)!.click(); });
  await navigated();
  await untilAsked((q) => q.get('kind') === null, 'every type asked for');
  assert.equal(asked(lastQuery()), '/w/acme');
  assert.deepEqual(chips(), ['Acme']);
  assert.equal(text(trigger()), 'Filtros (1)');

  // «Quitar filtros» in the popover takes them all, the origin tab stays.
  await openFilters();
  await act(async () => { [...dialog()!.querySelectorAll('button')].find((b) => text(b) === tr('deliverables.filtersClear'))!.click(); });
  await navigated();
  assert.equal(location.hash, '#/deliverables?origin=routine');
  await untilAsked((q) => asked(q) === '' && q.get('origin') === 'routine', 'every project asked for, still routines');
  assert.equal(box.querySelector('.ds-col-chips'), null);
});

test('chips group beyond two projects', async () => {
  await show('#/deliverables?project=acme&project=beta', four);
  assert.deepEqual(chips(), ['Acme, Beta']);
  await show('#/deliverables?project=acme&project=beta&project=gamma&project=delta', four);
  assert.deepEqual(chips(), ['Acme, Beta +2']);
  assert.equal(text(trigger()), 'Filtros (1)', 'the projects are one filter');
  await untilAsked((q) => asked(q) === '/w/acme /w/beta /w/gamma /w/delta', 'the four projects asked for');
  // Its × takes every project away.
  await act(async () => { box.querySelector<HTMLButtonElement>('.ds-chip button')!.click(); });
  await navigated();
  assert.equal(location.hash, '#/deliverables');
  await untilAsked((q) => asked(q) === '', 'every project asked for');
});

test('a link with more projects than the server takes sends only the first 50, and no more can be ticked', async () => {
  const { DELIVERABLES_PROJECTS_MAX } = await import('../src/shared/api.ts');
  assert.equal(DELIVERABLES_PROJECTS_MAX, 50);
  const many = Array.from({ length: 51 }, (_, n) => project(`p${n}`, `Proyecto ${n}`));
  await show(`#/deliverables?${many.map((p) => `project=${p.id}`).join('&')}`, many);
  await untilAsked((q) => q.getAll('project').length > 0, 'the projects asked for');
  assert.deepEqual(lastQuery().getAll('project'), many.slice(0, 50).map((p) => p.path), 'the first 50 of the address');
  assert.ok(server.to('GET /api/deliverables').every((c) => c.query.getAll('project').length <= 50), 'never more: no 400');
  await openFilters();
  const last = choice('Proyecto 50');
  assert.equal(last.checked, false);
  assert.equal(last.disabled, true, 'the 51st cannot be ticked');
  assert.equal(choice('Proyecto 0').disabled, false, 'a ticked one can be unticked');
  assert.match(text(dialog()), new RegExp(tr('deliverables.projectCap', { n: 50 })));
});

test('tuning the filters is one step for «atrás», not one per click', async () => {
  await show('#/deliverables', four);
  const steps = history.length;
  await openFilters();
  await pick('Documentos');
  await pick('Acme');
  await pick('Beta');
  assert.equal(location.hash, '#/deliverables?project=acme&project=beta&kind=document');
  await untilAsked((q) => asked(q) === '/w/acme /w/beta', 'both asked for');
  assert.equal(history.length, steps, 'the address was replaced, not pushed');
});

test('a project id the list does not know leaves the address once the projects are known', async () => {
  const { projectsLoaded } = await import('../web/src/sessions.ts');
  projectsLoaded.value = false;
  try {
    await show('#/deliverables?project=acme&project=ghost', four);
    assert.equal(location.hash, '#/deliverables?project=acme&project=ghost', 'not yet known: kept');
    assert.deepEqual(chips(), ['Acme'], 'and it filters nothing');
    const steps = history.length;
    await act(async () => { projectsLoaded.value = true; });
    await flush();
    assert.equal(location.hash, '#/deliverables?project=acme', 'the unknown one is gone');
    assert.equal(history.length, steps, 'replaced, not a new step');
    await untilAsked((q) => asked(q) === '/w/acme', 'Acme asked for');
  } finally {
    projectsLoaded.value = false;
  }
});

test('more than 8 projects show a search box', async () => {
  const many = Array.from({ length: 30 }, (_, n) => project(`p${n}`, `Proyecto ${n}`));
  await show('#/deliverables', many);
  await openFilters();
  const search = dialog()!.querySelector<HTMLInputElement>(`input[type="search"][aria-label="${tr('deliverables.projectSearch')}"]`);
  assert.ok(search, 'a search box among 30 projects');
  const boxes = () => [...dialog()!.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].map((i) => text(i.closest('label')));
  assert.equal(boxes().length, 30);
  await act(async () => { search!.value = 'proyecto 2'; search!.dispatchEvent(new Event('input', { bubbles: true })); });
  await flush();
  assert.deepEqual(boxes(), ['Proyecto 2', ...Array.from({ length: 10 }, (_, n) => `Proyecto 2${n}`)]);
  await act(async () => { search!.value = 'nada así'; search!.dispatchEvent(new Event('input', { bubbles: true })); });
  await flush();
  assert.equal(boxes().length, 0);
  assert.match(text(dialog()), new RegExp(tr('deliverables.projectNone')));
  await act(async () => { render(null, box); });
  // Accents and case do not count: «diseno» finds «Diseño», and so do «DISEÑO» and «grafico».
  await show('#/deliverables', [...many.slice(0, 9), project('dis', 'Diseño gráfico')]);
  await openFilters();
  const find = dialog()!.querySelector<HTMLInputElement>('input[type="search"]')!;
  for (const words of ['diseno', 'DISEÑO', 'grafico']) {
    await act(async () => { find.value = words; find.dispatchEvent(new Event('input', { bubbles: true })); });
    await flush();
    assert.deepEqual(boxes(), ['Diseño gráfico'], words);
  }
  // Eight or fewer: no search box.
  await act(async () => { render(null, box); });
  await show('#/deliverables', many.slice(0, 8));
  await openFilters();
  assert.equal(dialog()!.querySelector('input[type="search"]'), null);
});

test('a filter keeps the origin the section was opened from', async () => {
  await show('#/deliverables?from=inbox', four.slice(0, 2));
  const first = box.querySelector<HTMLButtonElement>('.ds-md-list .ds-row');
  await act(async () => { first!.click(); });
  await flush();
  assert.match(location.hash, /from=inbox/);
  await openFilters();
  await pick('Beta');
  assert.match(location.hash, /from=inbox/);
});

test('no Nuevos filter', async () => {
  await show('#/deliverables', four);
  await openFilters();
  const head = box.querySelector('.bt-deliv-screen .ds-col-head')!;
  const labels = [...head.querySelectorAll('button, label, [role="tab"]')].map((el) => text(el));
  assert.ok(labels.length > 0);
  assert.ok(!labels.some((l) => /^Nuevos/.test(l)), `no «Nuevos» among ${labels.join(' · ')}`);
  // The type is one choice among three.
  assert.deepEqual([...dialog()!.querySelectorAll<HTMLInputElement>('input[type="radio"]')].map((i) => text(i.closest('label'))), ['Todo', 'Documentos', 'Imágenes']);
});
