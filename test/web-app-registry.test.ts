import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { MODULES } from '../src/shared/modules.ts';
import type { AppsView, ProjectView, SessionSummary } from '../src/shared/api.ts';

/**
 * The page's apps (docs/spec.md, «Aplicaciones»): an app that only the registry knows reaches every
 * plug point (its screen, the rail with its number, «Más», the palette, Te toca with its
 * sheet, its sessions' panel, strip, box and place name, its server's event, the load at start),
 * leaves with its module or when the server says it failed, and its projects stay out of the core's
 * lists. Estado and Módulos say what the server knows of the apps. Drawn in jsdom, made-up data.
 */
mock.timers.enable({ apis: ['setInterval'] });
fakeServer(EMPTY_STATE_ROUTES);
const { appState, signedIn, t, route, routeId, tab } = await import('../web/src/store.ts');
const { registerApp, pageApp } = await import('../web/src/app-kit/list.ts');
const { appShown, appTurnRows } = await import('../web/src/app-kit/shown.ts');
const { appEvent, appOfSession, loadApps, useAppComposer } = await import('../web/src/app-kit/plugs.ts');
const { SessionPane } = await import('../web/src/screens/SessionPane.tsx');
const { MobileBar } = await import('../web/src/shell/MobileBar.tsx');
const { Palette, paletteOpen } = await import('../web/src/components/Palette.tsx');
const { AppProjectParts } = await import('../web/src/app-kit/ProjectParts.tsx');
const { sessions, projects, placeName } = await import('../web/src/sessions.ts');
const { turnModel } = await import('../web/src/turn-blocks.ts');
const { sessionWorkTabs } = await import('../web/src/screens/SessionPane.tsx');
const { appsLines } = await import('../web/src/screens/status-apps.ts');
const { failingLines } = await import('../web/src/status-lines.ts');
const { ModulesApps } = await import('../web/src/screens/ModulesApps.tsx');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { NavRail } = await import('../web/src/shell/NavRail.tsx');
const { Root } = await import('../web/src/app.tsx');
const box = document.createElement('div');
document.body.append(box);

const ID = 'sample';
const seen: unknown[] = [];
let loads = 0;
let waiting = 2;
const mine: ProjectView = { id: 'm1', path: '/w/Muestras/uno', name: 'uno', exists: true, hidden: false, starred: true, worktrees: [], transcripts: 0, lastActivity: Date.now(), app: ID };
const plain: ProjectView = { id: 'p1', path: '/w/tienda', name: 'tienda', exists: true, hidden: false, starred: true, worktrees: [], transcripts: 0, lastActivity: Date.now() };

registerApp({
  id: ID,
  icon: 'dashboards',
  name: () => 'Muestras',
  screen: () => h('main', { class: 'sample-screen' }, 'La pantalla de Muestras'),
  rail: {
    count: () => waiting,
    label: () => `Muestras · ${waiting}`,
    // What an app made for contract 8 or 9 still hands: places of its own under its row, now ignored.
    ...{ subs: () => h('p', { class: 'sample-subs' }, 'Portada') },
  },
  load: () => { loads++; },
  onEvent: (data) => { seen.push(data); },
  turnRows: () => [{ key: 'sample-1', at: 1, projectPath: mine.path, title: 'Una muestra espera', subtitle: 'Para decidir', sheet: () => h('p', { class: 'sample-sheet' }, 'La hoja') }],
  placeName: (p) => `Muestra · ${p.name}`,
  session: {
    panel: { label: () => 'Muestra', icon: 'search', view: () => h('div', { class: 'sample-panel' }), opensBeside: true },
    banner: () => h('div', { class: 'sample-banner' }),
    useComposer: (s) => (s?.projectPath === mine.path ? { placeholder: (name) => `Pide a ${name} una muestra` } : null),
  },
  projectPart: ({ project, fold }) => h('section', { class: 'sample-part' }, `${project.name} ${fold.open ? 'abierta' : 'plegada'}`, h('button', { class: 'sample-fold', type: 'button', onClick: fold.onToggle }, 'Plegar')),
});

const allOn = MODULES.map((m) => m.id);
const ready: AppsView = { installed: [{ id: ID, names: { es: 'Muestras', en: 'Samples' }, descriptions: { es: 'Muestras de prueba', en: 'Test samples' }, state: 'ready', problem: null }], refused: [], missing: [], record: null };
function state(o: { on?: boolean; apps?: AppsView; lang?: 'es' | 'en' } = {}) {
  appState.value = stateOf({ lang: o.lang ?? 'es', apps: o.apps ?? ready, modules: { profile: 'office', start: 'office', on: [...allOn, ...(o.on === false ? [] : [ID])], ask: false } as never });
}
const tr = () => t.value;

test('an app joins the page once, by an id of its own', () => {
  assert.throws(() => registerApp({ id: ID, icon: 'search', name: () => 'x', screen: () => null }), /already on the page/);
  assert.throws(() => registerApp({ id: 'No', icon: 'search', name: () => 'x', screen: () => null }), /not an app id/);
  assert.equal(pageApp(ID)?.name(), 'Muestras');
});

test('the door an installed app imports (@battuta/app-kit/web): its names are the contract\'s', async () => {
  const door = await import('../web/src/app-kit/index.ts');
  assert.deepEqual(Object.keys(door).sort(), [
    'ActionMenu', 'ApiError', 'BannerBar', 'Button', 'ChartFrame', 'Checkbox', 'DesignIcon', 'Dialog', 'EmptyNotice', 'EmptyPane', 'Field', 'IconButton', 'Input',
    'ListRow', 'ModelMenu', 'ModelText', 'NARROW_QUERY', 'Page', 'PageTabs', 'PaperSheet', 'PopoverMenu', 'RailSub', 'SegmentedControl', 'Select', 'Sheet',
    'StatusBadge', 'Switch', 'TextArea', 'TypeLabel', 'ago', 'appText', 'assistantName', 'assistantsOfModel', 'go', 'isOn', 'knownAssistants', 'launchSession', 'longDate',
    'modelText', 'now', 'openLaunchBox', 'openSession', 'pageTitle', 'personLang', 'post', 'printDocument', 'providerName', 'readyAssistants', 'registerApp',
    'request', 'routeId', 'routeQuery', 'routeRest', 'saveAs', 'saveResponse', 'sessionDefault', 'sessionHeader', 'showToast', 'showToastActions', 'useMedia',
    'validateRecipe',
  ]);
  assert.equal(door.RailSub({ label: 'Portada', active: true, onClick: () => {} }), null, 'an app made for contract 9 builds and opens; its submenu is not drawn');
  state();
  assert.equal(door.appText('rail.apps'), tr()('rail.apps'), 'its texts in the person\'s language');
  assert.equal(door.personLang(), 'es');
  assert.equal(door.modelText('claude/opus'), 'Claude · Opus', 'as the rest of the page names it');
  // Who runs a session, and where its words go, as the launch box says it.
  assert.deepEqual(door.readyAssistants(), appState.value?.ready ?? []);
  assert.deepEqual(door.knownAssistants(), ['claude-code', 'opencode']);
  assert.equal(door.assistantName('claude-code'), 'Claude Code');
  assert.equal(door.assistantName('otro'), 'otro');
  assert.equal(door.providerName('claude'), 'Anthropic');
  assert.equal(door.providerName('sin-tarjeta'), 'sin-tarjeta');
  assert.deepEqual(door.assistantsOfModel('claude/opus'), ['claude-code']);
  assert.deepEqual(door.sessionDefault('claude-code'), { model: null, provider: 'claude' }, 'its account\'s default, served by Anthropic');
});

test('the door of the box an installed app\'s template views import (@battuta/app-kit/page): its names are the contract\'s', async () => {
  const door = await import('../web/src/page-engine/kit.ts');
  assert.deepEqual(Object.keys(door).sort(), [
    // `PeriodSelection` and `ChartSeries` are types, so not among the module's names.
    'BannerBar', 'BarTable', 'ChartFrame', 'ChartGrid', 'ColumnChart', 'ColumnSearch', 'DesignIcon', 'EmptyNotice', 'Indicator', 'IndicatorRow', 'LineChart',
    'NetworkChart', 'PageTabs', 'PeriodChart', 'Problems', 'SegmentedControl', 'StatusBadge', 'TimelineChart', 'networkTable', 'nthColor', 'pageText',
    'periodTable', 'timelineTable', 'warningsAt',
  ]);
  assert.equal(door.pageText({ tr: (k) => `«${k}»` }, 'example.pages.note'), '«example.pages.note»', 'its own words, by the box\'s lookup');
});

test('it shows with its module on and the server not saying it failed', () => {
  state();
  assert.ok(appShown(ID));
  state({ on: false });
  assert.equal(appShown(ID), undefined, 'module off');
  state({ apps: { ...ready, installed: [{ ...ready.installed[0]!, state: 'failed', problem: 'boom' }] } });
  assert.equal(appShown(ID), undefined, 'failed on the server');
  state();
});

test('the rail: under «Aplicaciones» with its number; an app that still hands places under its row (contract 9) is one row all the same; off, it leaves', async () => {
  state();
  projects.value = [plain, mine];
  sessions.value = [];
  route.value = 'your-turn'; routeId.value = null;
  await act(async () => { render(h(NavRail, { collapsed: false, onToggle: () => {} }), box); });
  const appButton = () => [...box.querySelectorAll<HTMLButtonElement>('.bt-rail-apps > .bt-rail-item')].find((b) => text(b.querySelector('.bt-rail-item-label')) === 'Muestras');
  assert.equal(box.querySelector('.bt-rail-apps')!.getAttribute('aria-label'), tr()('rail.apps'));
  assert.equal(appButton()!.getAttribute('aria-label'), 'Muestras · 2');
  assert.equal(text(appButton()!.querySelector('.bt-rail-count')), '2');
  // Its projects are its own: not among the rail's projects.
  assert.ok(![...box.querySelectorAll('.bt-rail-projects .bt-rail-item-label')].some((x) => text(x) === 'uno'));
  await act(async () => { appButton()!.click(); });
  await act(async () => { await settle(); });
  assert.equal(route.value, ID);
  assert.equal(location.hash, `#/${ID}`);
  await act(async () => { await settle(); });
  assert.equal(appButton()!.getAttribute('aria-current'), 'page');
  assert.equal(text(appButton()!.querySelector('.bt-rail-count')), '2', 'its number stays on its own screen');
  assert.equal(appButton()!.getAttribute('aria-expanded'), null);
  assert.equal(box.querySelector('.sample-subs'), null, 'its places are not drawn');
  state({ on: false });
  await act(async () => { await settle(); });
  assert.equal(appButton(), undefined, 'off: it leaves the rail');
  render(null, box);
  state();
});

test('its screen at #/<id>; with its module off it says so; an address of an app the page lacks goes to Te toca', async () => {
  state();
  signedIn.value = 'yes';
  location.hash = `#/${ID}`;
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await act(async () => { render(h(Root, {}), box); });
  await act(async () => { await settle(); });
  assert.ok(box.querySelector('.sample-screen'), 'its screen');
  state({ on: false });
  await act(async () => { await settle(); });
  assert.equal(box.querySelector('.sample-screen'), null);
  assert.match(text(box.querySelector('.module-off')), /Muestras/);
  state();
  location.hash = '#/otra-app';
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await act(async () => { await settle(); });
  assert.equal(route.value, 'your-turn');
  render(null, box);
  // The old name of a session's app panel: only on a session's address.
  for (const [hash, want] of [['#/session/s1/case', 'app'], ['#/project/p1/case', 'chat']] as const) {
    location.hash = hash;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    assert.equal(tab.value, want, hash);
  }
});

test('Te toca: its rows, of its projects only, wait for a decision and count one', () => {
  state();
  assert.deepEqual(appTurnRows(() => true).map((r) => r.key), ['sample-1']);
  assert.deepEqual(appTurnRows((p) => p === plain.path), [], 'Te toca of another project');
  const model = turnModel({ cards: [], expired: { has: () => false }, scriptRuns: [], recipeRuns: [], sessionProposals: [], turnProposals: [], caps: [], scheduled: [], repoTrust: [], ide: [], flowCards: [], tasks: [], taskProposals: [], appRows: appTurnRows(() => true), shown: [] });
  assert.equal(model.count.waiting, 1);
  assert.equal(model.waiting[0]!.kind, 'app');
  state({ on: false });
  assert.deepEqual(appTurnRows(() => true), [], 'off: none');
  state();
});

test('its sessions: its panel first and beside the chat, its strip, its box, its place name; another session, none', () => {
  state();
  projects.value = [plain, mine];
  const inApp = summaryOf({ id: 's1', projectPath: mine.path, cwd: mine.path });
  const other = summaryOf({ id: 's2', projectPath: plain.path, cwd: plain.path });
  const tabs = (s: typeof inApp) => sessionWorkTabs(s, { gitRepo: false, gitChanged: 0, delivCount: 0, hasHistory: false });
  assert.equal(tabs(inApp)[0]?.id, 'app');
  assert.equal(tabs(inApp)[0]?.label, 'Muestra');
  assert.ok(!tabs(other).some((x) => x.id === 'app'));
  assert.equal(appOfSession(inApp)?.id, ID);
  assert.equal(appOfSession(other), undefined);
  assert.equal(placeName(mine), 'Muestra · uno');
  assert.equal(placeName(plain), 'tienda');
  state({ on: false });
  assert.equal(placeName(mine), 'uno', 'off: a plain folder');
  assert.ok(!tabs(inApp).some((x) => x.id === 'app'));
  state();
});

const pane = (s: SessionSummary) => h(SessionPane, { sessionId: s.id, activeWork: null, workTabs: [], splitNarrow: false, onSelectWork: () => {}, onOpenSession: () => {} });
const composed: (string | null)[] = [];
const BoxProbe = ({ s }: { s: SessionSummary }) => { composed.push(useAppComposer(s)?.placeholder?.('Ana') ?? null); return null; };

test('its strip above its sessions\' chat, its box, its row in «Más» and in the palette', async () => {
  state();
  projects.value = [plain, mine];
  const inApp = summaryOf({ id: 's1', projectPath: mine.path, cwd: mine.path });
  const other = summaryOf({ id: 's2', projectPath: plain.path, cwd: plain.path });
  sessions.value = [inApp, other];
  for (const [s, want] of [[inApp, true], [other, false]] as const) {
    await act(async () => { render(pane(s), box); });
    await act(async () => { await settle(); });
    assert.equal(!!box.querySelector('.sample-banner'), want, `the strip in ${s.id}`);
    render(null, box);
  }
  composed.length = 0;
  await act(async () => { render(h(BoxProbe, { s: inApp }), box); });
  await act(async () => { render(h(BoxProbe, { s: other }), box); });
  render(null, box);
  assert.deepEqual(composed, ['Pide a Ana una muestra', null], 'its box, in its sessions only');

  route.value = 'your-turn';
  await act(async () => { render(h(MobileBar, { onOpenGuide: () => {} }), box); });
  const more = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b).includes('Más'))!;
  await act(async () => { more.click(); });
  const row = [...box.querySelectorAll<HTMLButtonElement>('[role="dialog"][aria-label="Más"] button')].find((b) => text(b) === 'Muestras');
  assert.ok(row, 'its row in «Más»');
  location.hash = '#/your-turn';
  await act(async () => { row.click(); });
  assert.equal(location.hash, `#/${ID}`);
  render(null, box);

  route.value = 'your-turn';
  await act(async () => { render(h(Palette, {}), box); });
  await act(async () => { paletteOpen.value = true; });
  const goApp = tr()('palette.goApp', { name: 'Muestras' });
  const found = [...box.querySelectorAll<HTMLElement>('.palette-row')].find((r) => text(r).includes(goApp));
  assert.ok(found, 'its row in the palette');
  location.hash = '#/your-turn';
  await act(async () => { found.click(); });
  assert.equal(location.hash, `#/${ID}`);
  await act(async () => { paletteOpen.value = false; });
  render(null, box);
  sessions.value = [];
});

test('an app that throws while the page draws takes down only its own part', async () => {
  const BROKEN = 'averiada';
  const boom = (): never => { throw new Error('boom'); };
  const errors = mock.method(console, 'error', () => {});
  registerApp({
    id: BROKEN, icon: 'search', name: boom, screen: () => null,
    rail: { count: boom, label: boom },
    turnRows: boom, placeName: boom, projectPart: boom,
    session: { panel: { label: boom, icon: 'search', view: boom, opensBeside: true }, banner: boom, useComposer: boom },
  });
  try {
    appState.value = stateOf({ lang: 'es', apps: ready, modules: { profile: 'office', start: 'office', on: [...allOn, ID, BROKEN], ask: false } as never });
    const broken: ProjectView = { ...mine, id: 'b1', path: '/w/Averias/una', name: 'una', app: BROKEN };
    projects.value = [plain, mine, broken];
    const inBroken = summaryOf({ id: 's3', projectPath: broken.path, cwd: broken.path });
    sessions.value = [inBroken];

    // Te toca keeps the other app's rows; the lists name its project by the folder's name.
    assert.deepEqual(appTurnRows(() => true).map((r) => r.key), ['sample-1']);
    assert.equal(placeName(broken), 'una');
    assert.equal(placeName(mine), 'Muestra · uno');
    // Its sessions: the tab under its id, the box of the other apps.
    assert.equal(sessionWorkTabs(inBroken, { gitRepo: false, gitChanged: 0, delivCount: 0, hasHistory: false })[0]?.label, BROKEN);
    composed.length = 0;
    await act(async () => { render(h(BoxProbe, { s: summaryOf({ id: 's1', projectPath: mine.path, cwd: mine.path }) }), box); });
    render(null, box);
    assert.deepEqual(composed, ['Pide a Ana una muestra']);
    // On a project's summary: the other app's part stays.
    await act(async () => { render(h(AppProjectParts, { project: plain }), box); });
    assert.equal(box.querySelectorAll('.sample-part').length, 1);
    render(null, box);
    // Its strip draws nothing; the session stays.
    await act(async () => { render(pane(inBroken), box); });
    await act(async () => { await settle(); });
    assert.equal(box.querySelector('.bt-session-pane')?.getAttribute('aria-label'), inBroken.name, 'the session is drawn');
    render(null, box);

    // The rail: the other app with its number, this one by its id; on its screen its places draw nothing.
    route.value = BROKEN;
    await act(async () => { render(h(NavRail, { collapsed: false, onToggle: () => {} }), box); });
    const labels = [...box.querySelectorAll('.bt-rail-apps > .bt-rail-item .bt-rail-item-label')].map(text);
    assert.deepEqual(labels.filter((l) => l === 'Muestras' || l === BROKEN), ['Muestras', BROKEN]);
    render(null, box);
    // The palette: its row by its id.
    route.value = 'your-turn';
    await act(async () => { render(h(Palette, {}), box); });
    await act(async () => { paletteOpen.value = true; });
    assert.ok([...box.querySelectorAll('.palette-row')].some((r) => text(r).includes(tr()('palette.goApp', { name: BROKEN }))));
    await act(async () => { paletteOpen.value = false; });
    render(null, box);
    assert.ok(errors.mock.calls.some((c) => String(c.arguments[0]).startsWith(`app ${BROKEN}`)), 'said in the log, by its id');
  } finally {
    errors.mock.restore();
    sessions.value = [];
    state();
  }
});

test('a box whose app\'s text or part throws keeps Battuta\'s text and draws nothing above it', async () => {
  const CAJA = 'caja-rota';
  const where = '/w/Cajas/una';
  const boom = (): never => { throw new Error('boom'); };
  const Breaks = (): never => boom();
  let context: (fill: (text: string) => void) => ReturnType<typeof h> = boom;
  registerApp({
    id: CAJA, icon: 'search', name: () => 'Cajas', screen: () => null,
    session: { useComposer: (s) => (s?.projectPath === where ? { placeholder: boom, context: (fill) => context(fill) } : null) },
  });
  const errors = mock.method(console, 'error', () => {});
  const placeholders: (string | null)[] = [];
  const Probe = () => {
    const own = useAppComposer(summaryOf({ id: 's9', projectPath: where, cwd: where }));
    placeholders.push(own ? own.placeholder?.('Ana') ?? null : 'no box of its');
    return h('div', { class: 'probe' }, own?.context?.(() => {}) ?? null);
  };
  try {
    await act(async () => { render(h(Probe, {}), box); });
    assert.deepEqual(placeholders, [null], 'its text throws: the box keeps its own');
    assert.equal(box.querySelector('.probe')?.innerHTML, '', 'its part throws when asked: nothing above the box');
    context = () => h(Breaks, {});
    await act(async () => { render(h(Probe, { key: 2 }), box); });
    await act(async () => { await settle(); });
    assert.equal(box.querySelector('.probe')?.innerHTML, '', 'its part throws while drawn: nothing above the box');
    assert.ok(['placeholder', 'context'].every((what) => errors.mock.calls.some((c) => String(c.arguments[0]) === `app ${CAJA} (${what}):`)), 'said in the log, by its id');
  } finally {
    render(null, box);
    errors.mock.restore();
  }
});

test('its part on a project\'s summary: it folds (for the visit, an app the preferences do not know); off, it leaves', async () => {
  state();
  projects.value = [plain, mine];
  await act(async () => { render(h(AppProjectParts, { project: plain }), box); });
  assert.equal(text(box.querySelector('.sample-part')).replace('Plegar', ''), 'tienda abierta');
  await act(async () => { box.querySelector<HTMLButtonElement>('.sample-fold')!.click(); });
  assert.equal(text(box.querySelector('.sample-part')).replace('Plegar', ''), 'tienda plegada');
  state({ on: false });
  await act(async () => { await settle(); });
  assert.equal(box.querySelector('.sample-part'), null, 'off: no part');
  render(null, box);
  state();
});

test('its server\'s event goes to it alone; the load at start reaches it', () => {
  assert.equal(appEvent(`app.${ID}`, { n: 1 }), true);
  assert.equal(appEvent('app.otra', { n: 2 }), true, 'an app event, of no app here');
  assert.equal(appEvent('tasks', {}), false, 'a core event');
  assert.deepEqual(seen, [{ n: 1 }]);
  const before = loads;
  loadApps();
  assert.equal(loads, before + 1);
});

test('Estado: the apps that run, and each one that asks for whoever administers Battuta', () => {
  const view: AppsView = {
    installed: [ready.installed[0]!, { id: 'rota', names: { es: 'Rota', en: 'Broken' }, descriptions: { es: '', en: '' }, state: 'failed', problem: 'its createApp threw' }],
    refused: [{ folder: '/opt/apps/x', problem: 'it has no readable battuta-app.json' }],
    missing: ['vieja'],
    record: 'Unexpected token',
  };
  const lines = appsLines(view, 'es', tr());
  assert.deepEqual(lines.map((l) => [l.key, l.tone]), [['apps', 'ok'], ['app-rota', 'warn'], ['app-refused-/opt/apps/x', 'warn'], ['app-missing-vieja', 'warn'], ['apps-record', 'warn']]);
  assert.equal(lines[0]!.detail, 'Muestras');
  assert.equal(lines[1]!.tech, 'its createApp threw', 'the server\'s words go in the technical detail');
  assert.equal(lines[3]!.detail, tr()('status.appMissing'));
  assert.equal(failingLines(stateOf({ lang: 'es', checks: [], apps: view })).length, 4, 'each one counts as a warning');
  assert.deepEqual(appsLines(undefined, 'es', tr()), [], 'an older server says nothing');
  assert.equal(failingLines(stateOf({ lang: 'es', checks: [], apps: { installed: ready.installed, refused: [], missing: [], record: null } })).length, 0);
});

test('Módulos: each app with its switch, one that did not load, and one with data here not installed', async () => {
  state({ apps: { ...ready, installed: [...ready.installed, { id: 'rota', names: { es: 'Rota', en: 'Broken' }, descriptions: { es: 'Se rompe', en: 'Breaks' }, state: 'failed', problem: 'x' }], missing: ['vieja'] } });
  const flips: [string, boolean][] = [];
  await act(async () => { render(h(ModulesApps, { busy: false, flip: (id: string, on: boolean) => flips.push([id, on]) }), box); });
  const rows = [...box.querySelectorAll('.md-row')];
  assert.deepEqual(rows.map((r) => text(r.querySelector('.md-name'))), ['Muestras', 'Rota', 'vieja']);
  assert.ok(rows[0]!.querySelector('[role="switch"], input[type="checkbox"]'), 'a switch');
  assert.match(text(rows[1]), new RegExp(tr()('modules.appFailedBadge')));
  assert.match(text(rows[2]), new RegExp(tr()('modules.appMissingBadge')));
  await act(async () => { (rows[0]!.querySelector('[role="switch"], input[type="checkbox"]') as HTMLElement).click(); });
  assert.deepEqual(flips, [[ID, false]]);
  render(null, box);
  state();
});
