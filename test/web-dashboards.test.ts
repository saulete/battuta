import './web-dom.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, EMPTY_STATE_ROUTES, settle, stateOf, text, button } from './web-dom.ts';
import type { DashboardItem, DeliverableRow, ProjectView } from '../src/shared/api.ts';

const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, route, routeId, routeQuery, t } = await import('../web/src/store.ts');
const { projects } = await import('../web/src/sessions.ts');
const { deliverablesTick } = await import('../web/src/deliverables.ts');
await import('../web/src/apps/index.ts');
const { DashboardsScreen } = await import('../web/src/apps/dashboards/DashboardsScreen.tsx');
const { ProjectDashboards } = await import('../web/src/apps/dashboards/ProjectDashboards.tsx');
const { PageView } = await import('../web/src/components/PageView.tsx');
const { AppProjectParts } = await import('../web/src/app-kit/ProjectParts.tsx');
const { toast } = await import('../web/src/toast.ts');
const { confirmState } = await import('../web/src/confirm.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');

const shop: ProjectView = { id: 'p1', path: '/w/tienda', name: 'tienda', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 };
const cash: ProjectView = { id: 'p2', path: '/w/caja', name: 'caja', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 };
const row = (id: string, projectPath: string, over: Partial<DeliverableRow> = {}): DeliverableRow => ({
  id, marked: true, path: `${projectPath}/${id}.page.json`, rel: `${id}.page.json`, kind: 'file', at: 1, caption: null, origin: 'session', sessionId: 's1', sessionName: 'S',
  handedOut: null, routineId: null, routineName: null, projectPath, exists: true, kept: true, notKept: null, state: null,
  open: { kind: 'deliverable', id, path: `${projectPath}/${id}.page.json` }, ...over,
});
const item = (id: string, project: ProjectView, title: string, over: Partial<DashboardItem> = {}): DashboardItem => ({
  row: row(id, project.path), title, file: 'datos/ventas.xlsx', sheet: null, readAt: new Date(Date.now() - 2 * 3600_000).toISOString(), sourceFound: true, ...over,
});
const page = (template: string) => ({ battuta_page: 1, recipe: { template, title: 'Ventas', tabs: [] }, data: {} });

const box = document.createElement('div');
document.body.append(box);
async function draw(list: DashboardItem[] | 'fail', at: { id?: string | null; project?: string | null } = {}) {
  await act(async () => { render(null, box); });
  appState.value = stateOf({ lang: 'es' });
  projects.value = [shop, cash];
  server.routes['GET /api/dashboards'] = list === 'fail' ? new Response('{}', { status: 500 }) : { dashboards: list };
  route.value = 'dashboards';
  routeId.value = at.id ?? null;
  routeQuery.value = new URLSearchParams(at.project ? { project: at.project } : {});
  await act(async () => { render(h(DashboardsScreen, {}), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
const rows = () => [...box.querySelectorAll('.bt-dash-list li')].map((li) => text(li));
const titles = () => [...box.querySelectorAll('.bt-dash-list li .ds-row-title')].map((x) => text(x));
const tr = () => t.value;

test('empty: what a panel is in a sentence, and «Nuevo panel»', async () => {
  await draw([]);
  assert.match(text(box), new RegExp(tr()('dashboards.empty.body').slice(0, 30)));
  assert.match(text(box.querySelector('.ds-empty-pane')), new RegExp(tr()('dashboards.empty.title')));
  assert.ok(box.querySelector('.ds-empty-pane .ds-btn'), 'the way to make one where it is said');
  await act(async () => { button(box, tr()('dashboards.new.button')).click(); });
  assert.ok(document.querySelector('.bt-dash-new'), 'the dialog opens');
  render(null, box);
});

test('every panel of the person, of every project: title, project and sheet, when it was read, a sheet gone said', async () => {
  await draw([
    item('a', shop, 'Ventas por mes'),
    item('b', cash, 'Caja diaria', { file: 'caja.csv', sourceFound: false }),
    item('c', shop, 'Hecho a mano', { file: null, readAt: null, sourceFound: null }),
  ]);
  const r = rows();
  assert.equal(r.length, 3);
  assert.match(r[0]!, /Ventas por mes.*tienda · ventas\.xlsx.*Al día hace/);
  assert.match(r[1]!, /Caja diaria.*caja · caja\.csv.*No se encuentra la hoja/);
  assert.doesNotMatch(r[1]!, /Al día/, 'a sheet gone is not «up to date»');
  assert.match(r[2]!, /Hecho a mano.*tienda/);
  for (const li of box.querySelectorAll('.bt-dash-list li')) {
    assert.ok(li.querySelector('.ds-row--wrap'), 'the title takes up to two lines');
    assert.equal(li.querySelector('.ds-row-head')!.children.length, 1, 'nothing beside the title takes its room');
    assert.equal(li.querySelector('.ds-row-side'), null, 'its data goes below, never at its right');
  }
  assert.match(text(box.querySelector('.ds-empty-pane')), new RegExp(tr()('dashboards.empty.pick')));
  render(null, box);
});

test('the project filter lives in the address; one with no panels says so and offers all again', async () => {
  await draw([item('a', shop, 'Ventas'), item('b', cash, 'Caja')], { project: 'p2' });
  assert.deepEqual(titles(), ['Caja']);
  assert.equal(text(box.querySelector('.ds-chip-label')), 'caja', 'the chosen project as a chip');
  await draw([item('a', shop, 'Ventas')], { project: 'p2' });
  assert.match(text(box.querySelector('[role="status"]')), new RegExp(tr()('dashboards.empty.filtered')));
  render(null, box);
});

test('a panel opens beside the list in the same box as Entregables; the address follows a newer version; a gone one is said', async () => {
  server.routes['GET /api/panel/deliverable/*'] = new Response(JSON.stringify(page('panel')));
  server.routes['POST /api/deliverables/page-refresh'] = { state: 'fresh' };
  const v2 = item('a2', shop, 'Ventas');
  v2.row.versions = [row('a1', shop.path)];
  await draw([v2], { id: 'a1' });
  assert.equal(routeId.value, 'a2', 'the address names the newest');
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  assert.ok(box.querySelector('.bt-dash-detail .bt-page-view'), 'the PageView of Entregables');
  assert.equal(box.querySelector('.bt-page-bar--app'), null, 'no «also in Paneles» inside Paneles');
  assert.match(text(box.querySelector('.bt-dash-detail')), /Ventas.*tienda.*ventas\.xlsx/);
  await draw([v2], { id: 'nada' });
  assert.match(text(box), new RegExp(tr()('dashboards.gone')));
  render(null, box);
});

test('read again when Entregables hears of a change: a panel a session just made appears by itself', async () => {
  await draw([]);
  const asked = server.to('GET /api/dashboards').length;
  server.routes['GET /api/dashboards'] = { dashboards: [item('a', shop, 'Nuevo')] };
  await act(async () => { deliverablesTick.value++; });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  assert.ok(server.to('GET /api/dashboards').length > asked);
  assert.deepEqual(titles(), ['Nuevo']);
  render(null, box);
});

test('a page opened anywhere else says it is in Paneles too, by its template, with the way there', async () => {
  appState.value = stateOf({ lang: 'es' });
  for (const [template, shown] of [['panel', true], ['otra', false]] as const) {
    server.routes['GET /api/panel/deliverable/*'] = new Response(JSON.stringify(page(template)));
    server.routes['POST /api/deliverables/page-refresh'] = { state: 'fresh' };
    const r = row('x', shop.path);
    await act(async () => { render(h(PageView, { row: r, open: r.open!, newest: true }), box); });
    for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
    assert.equal(!!box.querySelector('.bt-page-bar--app'), shown, template);
    if (shown) {
      assert.match(text(box.querySelector('.bt-page-bar--app')), new RegExp(tr()('pages.view.inApp', { name: 'Paneles' })));
      await act(async () => { button(box, tr()('pages.view.openInApp', { name: 'Paneles' })).click(); });
      assert.equal(location.hash, '#/dashboards/x');
    }
    render(null, box);
  }
});

test('a project\'s summary lists its own panels by their sheet, with the way to all of them', async () => {
  appState.value = stateOf({ lang: 'es' });
  projects.value = [shop, cash];
  server.routes['GET /api/dashboards'] = { dashboards: [item('a', shop, 'Ventas'), item('b', cash, 'Caja')] };
  // Drawn on the summary as an app's part (web/src/app-kit/ProjectParts.tsx), folded as the core's sheets.
  await act(async () => { render(h(AppProjectParts, { project: shop }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  assert.match(text(box), new RegExp(tr()('dashboards.projectSheet')));
  assert.match(text(box), /Ventas.*ventas\.xlsx/);
  await act(async () => { render(null, box); });
  await act(async () => { render(h(ProjectDashboards, { project: shop, fold: { open: true, onToggle: () => {} } }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  assert.match(text(box), /Ventas.*ventas\.xlsx/);
  assert.doesNotMatch(text(box), /Caja/);
  assert.doesNotMatch(text(box), /tienda · /, 'the project is not said again on its own page');
  await act(async () => { button(box, tr()('dashboards.projectSeeAll')).click(); });
  assert.equal(location.hash, '#/dashboards?project=p1');
  server.routes['GET /api/dashboards'] = { dashboards: [] };
  await act(async () => { render(null, box); });
  await act(async () => { render(h(ProjectDashboards, { project: shop, fold: { open: true, onToggle: () => {} } }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  assert.equal(box.querySelector('.ds-sheet'), null, 'with none there is no card');
  assert.ok(button(box, tr()('dashboards.new.button')), 'only the way to make the first');
  render(null, box);
});

test('Paneles on a project\'s summary, folded through the apps\' parts: saved for that project in ui.json, as the core\'s sheets', async () => {
  appState.value = stateOf({ lang: 'es' });
  projects.value = [shop, cash];
  server.routes['GET /api/dashboards'] = { dashboards: [item('a', shop, 'Ventas')] };
  server.routes['POST /api/ui'] = undefined;
  const saves = server.to('POST /api/ui').length;
  await act(async () => { render(h(AppProjectParts, { project: shop }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  const fold = () => box.querySelector<HTMLButtonElement>('.ds-sheet-fold')!;
  assert.equal(fold().getAttribute('aria-expanded'), 'true');
  await act(async () => { fold().click(); });
  assert.deepEqual(appState.value?.ui.projectFolds?.[shop.id], ['dashboards'], 'folded for this project');
  assert.equal(appState.value?.ui.projectFolds?.[cash.id], undefined, 'and only for it');
  assert.deepEqual(server.to('POST /api/ui').slice(saves).map((c) => c.body), [{ projectFolds: { [shop.id]: ['dashboards'] } }]);
  assert.equal(fold().getAttribute('aria-expanded'), 'false');
  // Drawn again (another visit): still folded, from the preferences.
  await act(async () => { render(null, box); });
  await act(async () => { render(h(AppProjectParts, { project: shop }), box); });
  assert.equal(fold().getAttribute('aria-expanded'), 'false');
  await act(async () => { fold().click(); });
  assert.equal(appState.value?.ui.projectFolds?.[shop.id], undefined, 'unfolded: forgotten');
  render(null, box);
});

test('«Nuevo panel» asks for a source in plain words: a file of the project, a connected service, a web or API, or «Aún no lo sé»', async () => {
  const { NewDashboardDialog } = await import('../web/src/apps/dashboards/NewDashboardDialog.tsx');
  appState.value = stateOf({ lang: 'es' });
  projects.value = [shop, cash];
  server.routes['GET /api/dashboards/sheets'] = { sheets: ['caja.csv', 'datos/ventas.xlsx'] };
  server.routes['POST /api/dashboards/new'] = { id: 'nueva' };
  server.routes['GET /api/sessions/nueva'] = new Response('{}', { status: 404 });
  const pick = async (sel: HTMLSelectElement, value: string) => { await act(async () => { sel.value = value; sel.dispatchEvent(new Event('change', { bubbles: true })); }); };
  const send = async () => { await act(async () => { button(document.body, tr()('dashboards.new.start')).click(); }); for (let i = 0; i < 4; i++) await act(async () => { await settle(); }); };
  const open = async () => {
    await act(async () => { render(h(NewDashboardDialog, { projectPath: shop.path, onClose: () => {} }), box); });
    for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
    return [...document.querySelectorAll<HTMLSelectElement>('.bt-dash-new select')];
  };
  let selects = await open();
  assert.equal(selects.length, 2, 'project and source; no sheet list until a sheet is the source');
  assert.equal(selects[0]!.value, shop.path, 'the project on screen');
  assert.deepEqual([...selects[1]!.options].map((o) => o.textContent), ['Aún no lo sé', 'Un fichero del proyecto', 'Un servicio conectado (tus conectores)', 'Una web o API']);
  await send();
  assert.deepEqual(server.to('POST /api/dashboards/new').at(-1)!.body, { project: shop.path }, 'no source said');
  await act(async () => { render(null, box); });
  selects = await open();
  await pick(selects[1]!, 'sheet');
  selects = [...document.querySelectorAll<HTMLSelectElement>('.bt-dash-new select')];
  assert.equal(selects.length, 3);
  assert.deepEqual([...selects[2]!.options].map((o) => o.value), ['', 'caja.csv', 'datos/ventas.xlsx']);
  await pick(selects[2]!, 'datos/ventas.xlsx');
  await send();
  assert.deepEqual(server.to('POST /api/dashboards/new').at(-1)!.body, { project: shop.path, source: { kind: 'sheet', file: 'datos/ventas.xlsx' } });
  // A connected service: the person's connectors on in that project, by the name they gave them.
  server.routes['GET /api/connectors'] = { catalog: [], enclosure: { available: false }, connectors: [
    { name: 'analytics', label: 'Google Analytics', onInProject: true, tools: [] },
    { name: 'correo', onInProject: false, tools: [] },
    { name: 'erp', onInProject: true, tools: [] },
  ] };
  await act(async () => { render(null, box); });
  selects = await open();
  await pick(selects[1]!, 'connector');
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  selects = [...document.querySelectorAll<HTMLSelectElement>('.bt-dash-new select')];
  assert.deepEqual([...selects[2]!.options].map((o) => o.textContent), ['Aún no sé cuál', 'Google Analytics', 'erp'], 'only the ones on in this project');
  assert.equal(server.to('GET /api/connectors').at(-1)!.query.get('project'), shop.path);
  await pick(selects[2]!, 'analytics');
  await send();
  assert.deepEqual(server.to('POST /api/dashboards/new').at(-1)!.body, { project: shop.path, source: { kind: 'connector', connector: 'analytics', name: 'Google Analytics' } });
  // A web or API: the service by its name, if the person knows it; the session explains the rest.
  await act(async () => { render(null, box); });
  selects = await open();
  await pick(selects[1]!, 'web');
  const service = document.querySelector<HTMLInputElement>('.bt-dash-new input[name="service"]')!;
  assert.ok(service, 'which service, optionally');
  assert.match(text(document.querySelector('.bt-dash-new')), /paso a paso/);
  await act(async () => { service.value = 'Holded'; service.dispatchEvent(new Event('input', { bubbles: true })); });
  await send();
  assert.deepEqual(server.to('POST /api/dashboards/new').at(-1)!.body, { project: shop.path, source: { kind: 'web', service: 'Holded' } });
  // Without Conectores, no connected service to offer.
  appState.value = stateOf({ lang: 'es', modules: { on: ['dashboards', 'pages', 'deliverables'] } as never });
  await act(async () => { render(null, box); });
  selects = await open();
  assert.deepEqual([...selects[1]!.options].map((o) => o.value), ['', 'sheet', 'web']);
  await act(async () => { render(null, box); });
});

test('«Cambiar este panel» in the panel\'s bar asks what to change, optionally, and opens the session', async () => {
  server.routes['GET /api/panel/deliverable/*'] = new Response(JSON.stringify(page('panel')));
  server.routes['POST /api/deliverables/page-refresh'] = { state: 'fresh' };
  server.routes['POST /api/dashboards/change'] = { id: 'cambio' };
  server.routes['GET /api/sessions/cambio'] = new Response('{}', { status: 404 });
  await draw([item('a', shop, 'Ventas')], { id: 'a' });
  const change = box.querySelector<HTMLButtonElement>(`button[aria-label="${tr()('dashboards.change.button')}"]`);
  assert.ok(change, 'in the bar, beside the download');
  await act(async () => { change!.click(); });
  assert.match(text(document.querySelector('.bt-dash-change')), /tienda.*«Ventas»/);
  const input = document.querySelector<HTMLInputElement>('.bt-dash-change input')!;
  await act(async () => { input.value = 'la gráfica en líneas'; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => { button(document.body, tr()('dashboards.new.start')).click(); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  assert.deepEqual(server.to('POST /api/dashboards/change').at(-1)!.body, { id: 'a', want: 'la gráfica en líneas' });
  assert.equal(location.hash, '#/session/cambio');
  render(null, box);
});

/** «Borrar el panel» pressed in `root`, then the question it asks, answered. */
async function removeFrom(root: ParentNode) {
  await act(async () => { button(root, tr()('dashboards.remove.button')).click(); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  const ask = confirmState.value;
  assert.ok(ask, 'it asks first');
  return ask;
}
const yes = async (ask: NonNullable<typeof confirmState.value>) => {
  confirmState.value = null;
  await act(async () => { await ask.onYes(); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
};

test('«Borrar el panel» in a row\'s «···»: asked once, with its name and the trash, then to the trash with «Deshacer»', async () => {
  server.routes['GET /api/dashboards/routines'] = { routines: [] };
  server.routes['POST /api/dashboards/remove'] = { trashIds: ['t1'] };
  server.routes['POST /api/trash/t1/restore'] = { id: null };
  toast.value = null;
  await draw([item('a', shop, 'Ventas'), item('b', cash, 'Caja')]);
  const li = box.querySelectorAll('.bt-dash-list li')[1]!;
  assert.ok(li.querySelector(`[aria-label="${tr()('dashboards.rowMore', { title: 'Caja' })}"]`), 'its own «···», named by its panel');
  const ask = await removeFrom(li);
  assert.equal(ask.title, tr()('dashboards.remove.title', { title: 'Caja' }));
  assert.equal(ask.body, tr()('dashboards.remove.body'));
  assert.match(ask.body, /papelera.*recuperarlo/);
  assert.equal(ask.danger, true);
  assert.equal(server.to('POST /api/dashboards/remove').length, 0, 'nothing goes before the yes');
  const tick = deliverablesTick.value;
  await yes(ask);
  assert.deepEqual(server.to('POST /api/dashboards/remove').at(-1)!.body, { id: 'b' });
  assert.ok(deliverablesTick.value > tick, 'Paneles and Entregables read again');
  const shown = toast.peek();
  assert.equal(shown?.text, tr()('dashboards.remove.done', { title: 'Caja' }));
  await act(async () => { await shown!.undo!(); });
  assert.equal(server.to('POST /api/trash/t1/restore').length, 1, '«Deshacer» restores its trash entry');
  toast.value = null;
  render(null, box);
});

test('«Borrar el panel» in the open panel\'s «···»: once gone, back to the list; cancelled, nothing is sent', async () => {
  server.routes['GET /api/panel/deliverable/*'] = new Response(JSON.stringify(page('panel')));
  server.routes['POST /api/deliverables/page-refresh'] = { state: 'fresh' };
  server.routes['GET /api/dashboards/routines'] = { routines: [] };
  server.routes['POST /api/dashboards/remove'] = { trashIds: ['t2'] };
  await draw([item('a', shop, 'Ventas')], { id: 'a' });
  const detail = box.querySelector('.bt-dash-detail')!;
  const sent = server.to('POST /api/dashboards/remove').length;
  const no = await removeFrom(detail);
  confirmState.value = null;
  no.onNo?.();
  assert.equal(server.to('POST /api/dashboards/remove').length, sent);
  await yes(await removeFrom(detail));
  assert.deepEqual(server.to('POST /api/dashboards/remove').at(-1)!.body, { id: 'a' });
  assert.equal(routeId.value, null, 'back to the list');
  toast.value = null;
  render(null, box);
});

test('a routine that brings the panel up to date by name is named in the question: it will not find it', async () => {
  server.routes['POST /api/dashboards/remove'] = { trashIds: ['t3'] };
  await draw([item('a', shop, 'Ventas')]);
  const li = box.querySelector('.bt-dash-list li')!;
  server.routes['GET /api/dashboards/routines'] = { routines: ['Ventas al día'] };
  let ask = await removeFrom(li);
  assert.equal(server.to('GET /api/dashboards/routines').at(-1)!.query.get('id'), 'a');
  assert.equal(ask.body, `${tr()('dashboards.remove.body')} ${tr()('dashboards.remove.routine', { names: '«Ventas al día»' })}`);
  confirmState.value = null;
  server.routes['GET /api/dashboards/routines'] = { routines: ['Ventas al día', 'Cierre'] };
  ask = await removeFrom(li);
  assert.match(ask.body, /Las rutinas «Ventas al día» y «Cierre» dejarán de encontrarlo/);
  confirmState.value = null;
  render(null, box);
});
