import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { button, fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView, RoutinesView, RoutineView, RunView } from '../src/shared/api.ts';

/**
 * Automatizar with nothing chosen (`screens/automate-home/`): the box «¿Qué quieres que se haga
 * solo?», the ways for who already knows, the included routines and flows, what runs next and what
 * failed. Its cases: each module off, no assistant ready, nothing to show, one project, paused and
 * cloud routines, the phone (the box in the list, once), the line of each tab. Made-up data.
 */
mock.timers.enable({ apis: ['setInterval'] });
const bridge = { state: 'ok' as const, claude: { version: '2.0.0', min: '1.0.0', tooOld: false, usingBundled: false } };
const FLOW = { id: 'invoices', name: 'facturas-pedidos', time: '08:00', demo: null, enclosure: { hasCode: true, coverage: 'full', needsConfirmation: false } };
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/deliverables': { delivered: [], suggested: [], projects: [] },
  'GET /api/library': { layers: [], proposals: [], bridge },
  'GET /api/recipes': { recipes: [], proposals: [], bridge },
  'GET /api/flows/included': { flows: [FLOW] },
  'GET /api/routines/preview': { valid: true, next: [Date.now() + 864e5] },
  'POST /api/sessions': { id: 'n1', name: 'x', projectPath: '/w/tienda' },
});
let narrow = false;
globalThis.matchMedia = ((q: string) => ({ matches: narrow && q.includes('max-width'), media: q, addEventListener() {}, removeEventListener() {} })) as never;

const { appState, t } = await import('../web/src/store.ts');
const { projects } = await import('../web/src/sessions.ts');
const { routinesView, routinesLoaded } = await import('../web/src/routines.ts');
const { cloudView } = await import('../web/src/usage.ts');
const { includedFlows } = await import('../web/src/included-flows.ts');
const { automateBox, forgetAutomateDrafts } = await import('../web/src/automate-kept.ts');
const { forgetSession } = await import('../web/src/api/http.ts');
const { takeAutomationAsk } = await import('../web/src/automation.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { AutomateScreen } = await import('../web/src/screens/AutomateScreen.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;

const box = document.createElement('div');
document.body.append(box);
const project = (id: string, name: string): ProjectView => ({ id, path: `/w/${name}`, name, exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: 5 });
const run = (over: Partial<RunView>): RunView => ({ id: 'x', routineId: 'r', at: 1, status: 'ok', seen: true, files: [], ...over }) as RunView;
const routine = (over: Partial<RoutineView>): RoutineView => ({
  id: 'r1', name: 'resumen', projectPath: '/w/tienda', kind: 'ai', schedule: '0 9 * * *', missed: 'once', notify: 'files',
  paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [], ...over,
});
const TEMPLATES: NonNullable<RoutinesView['templates']> = [
  { id: 'morning-summary', recipe: 'kit-morning-summary', schedule: '0 8 * * *', time: '08:00' },
  { id: 'weekly-report', recipe: 'kit-weekly-report', schedule: '0 9 * * 1', time: '09:00' },
];
const ALL = ['routines', 'recipes', 'library', 'calendar'];

async function flush() { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); }
async function open(hash = '#/routines', { on = ALL, view = {}, phone = false, ready = ['claude-code'] }: { on?: string[]; view?: Partial<RoutinesView>; phone?: boolean; ready?: string[] } = {}) {
  narrow = phone;
  appState.value = stateOf({ lang: 'es', ready: ready as never, modules: { profile: 'office', start: 'office', on, ask: false } });
  projects.value = [project('p1', 'tienda'), project('p2', 'blog')];
  const full = { routines: [], scheduled: [], proposals: [], attention: [], templates: TEMPLATES, ...view };
  server.routes['GET /api/routines'] = full;
  routinesView.value = full;
  routinesLoaded.value = true;
  await act(async () => { render(null, box); });
  location.hash = hash;
  await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
  await act(async () => { render(h(AutomateScreen, { initialTab: 'routines' }), box); });
  await flush();
}
async function navigated() { await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); }); await flush(); }
async function click(el: HTMLElement) { await act(async () => { el.click(); }); await navigated(); }
const home = () => box.querySelector<HTMLElement>('.ah-home');
const group = (id: string) => box.querySelector<HTMLElement>(`section[aria-labelledby="${id}"]`);
const rows = (id: string) => [...(group(id)?.querySelectorAll<HTMLElement>('.ah-row') ?? [])];
const tabsOf = () => [...box.querySelectorAll<HTMLElement>('.ds-col-views [role="tab"]')];
const tabs = () => [...box.querySelectorAll('.ds-col-views [role="tab"]')].map((x) => text(x));

afterEach(async () => {
  await act(async () => { render(null, box); });
  location.hash = '';
  narrow = false;
  forgetAutomateDrafts();
  cloudView.value = { routines: [], at: null, busy: false, incomplete: false };
  includedFlows.value = [];
  server.calls.length = 0;
});

test('each tab opens on the box and the examples, with its column and the four tabs beside it', async () => {
  for (const hash of ['#/routines', '#/flows', '#/recipes', '#/library']) {
    await open(hash);
    assert.ok(home(), `${hash}: the home`);
    assert.equal(text(home()!.querySelector('h2')), tr('automate.home.ask'));
    assert.equal(tabs().length, 4, `${hash}: the four tabs stay`);
    assert.ok(box.querySelector('.ds-md-list .ds-col-head'), `${hash}: the column stays`);
    assert.equal(rows('ah-examples').length, 3, `${hash}: two routines and one flow`);
    assert.equal(box.querySelectorAll('.bt-composer-wrap').length, 1, 'one box');
  }
});

test('each tab says in one line what it is for and how to make one; without included ones it does not name them', async () => {
  for (const [hash, key] of [['#/routines', 'automate.lead.routines'], ['#/flows', 'automate.lead.flows'], ['#/recipes', 'automate.lead.recipes'], ['#/library', 'automate.lead.skills']] as const) {
    await open(hash);
    assert.equal(text(box.querySelector('.ah-lead')), tr(key));
  }
  await open('#/routines', { on: ['routines', 'library'] });
  assert.equal(text(box.querySelector('.ah-lead')), tr('automate.lead.routinesOwn'));
});

test('who already knows: each kind\'s own «Nueva …» and the form by hand, only the kinds that are on', async () => {
  await open('#/routines?project=p2');
  const known = () => [...box.querySelectorAll<HTMLButtonElement>('.ah-known button')];
  assert.deepEqual(known().map((b) => text(b)), ['Nueva rutina', 'Nuevo flujo', 'Nueva receta', tr('automate.home.byHand')], 'a new skill is yours, never a project\'s');
  await click(known()[3]!);
  assert.equal(location.hash, '#/routines/new?project=p2&tab=edit', 'in the project of the address');
  await open('#/routines');
  assert.deepEqual(known().map((b) => text(b)), ['Nueva rutina', 'Nuevo flujo', 'Nueva receta', 'Nueva skill', tr('automate.home.byHand')]);
  await open('#/routines', { on: ['routines'] });
  assert.deepEqual(known().map((b) => text(b)), ['Nueva rutina', 'Nuevo flujo', tr('automate.home.byHand')]);
});

test('the box asks for no kind: the words as they are, the session on its chat, and its own reason while empty', async () => {
  await open('#/recipes');
  assert.match(text(home()!.querySelector('.ah-ask')), new RegExp(tr('automate.home.empty')));
  assert.ok(!text(home()!).includes(tr('newSession.errorEmpty')), 'nothing about a first message');
  const go = () => home()!.querySelector<HTMLButtonElement>('.ah-ask .ds-btn--primary')!;
  await click(go());
  assert.equal(text(home()!.querySelector('.ah-ask [role="alert"]')), tr('automate.home.empty'), 'pressed with nothing written, the same words');
  const area = home()!.querySelector<HTMLTextAreaElement>('.ah-ask textarea')!;
  await act(async () => { area.value = 'Cada lunes, un resumen'; area.dispatchEvent(new Event('input', { bubbles: true })); });
  await flush();
  await click(go());
  const sent = server.to('POST /api/sessions').map((c) => c.body as { text: string; automate?: string; cwd: string });
  assert.deepEqual(sent.map((b) => [b.text, b.automate, b.cwd]), [['Cada lunes, un resumen', 'any', '/w/tienda']]);
  assert.equal(location.hash, '#/session/n1?from=routines', 'its chat: there is no draft to show yet');
  assert.equal(takeAutomationAsk('n1'), true, 'its first proposal opens «Automatizar»');
});

test('what is written in the box stays while moving, goes to each «Nueva …» and is emptied once sent', async () => {
  const at = async (hash: string) => { location.hash = hash; await navigated(); };
  const area = () => box.querySelector<HTMLTextAreaElement>('.bt-composer-wrap textarea')!;
  const type = async (words: string) => { await act(async () => { area().value = words; area().dispatchEvent(new Event('input', { bubbles: true })); }); await flush(); };
  const words = 'Cada lunes, un resumen de ventas';
  await open('#/routines', { view: { routines: [routine({})] } });
  await type(words);
  await click(tabsOf().find((x) => text(x).startsWith('Flujos'))!);
  assert.equal(area().value, words, 'in Flujos');
  await at('#/routines/r-r1');
  assert.equal(home(), null);
  await at('#/routines');
  assert.equal(area().value, words, 'back from a routine');
  for (const [hash, kind] of [['#/routines/new', 'routine'], ['#/flows/new', 'flow'], ['#/recipes/_new', 'recipe'], ['#/library/_new', 'skill']] as const) {
    await at(hash);
    assert.equal(area().value, words, `${kind}: with it`);
  }
  // Sent from there, with its kind; the box is empty wherever it is opened next.
  await click(box.querySelector<HTMLButtonElement>('.bt-composer-wrap .ds-btn--primary')!);
  assert.deepEqual(server.to('POST /api/sessions').map((c) => { const b = c.body as { text: string; automate?: string }; return [b.text, b.automate]; }), [[words, 'skill']]);
  await at('#/routines');
  assert.equal(area().value, '');
  await type('otra cosa');
  await act(async () => { forgetSession(); });
  assert.deepEqual(automateBox.value, { text: '', files: [] }, 'it goes with the page\'s session');
});

test('the project picked in the box goes with it; a project in the address counts before one picked elsewhere', async () => {
  await open();
  await act(async () => { box.querySelector<HTMLTextAreaElement>('.ah-ask textarea')!.focus(); });
  await flush();
  await act(async () => { box.querySelector<HTMLButtonElement>('.bt-launch-project')!.click(); });
  await flush();
  await act(async () => { [...box.querySelectorAll<HTMLElement>('.bt-composer-wrap [role="menuitem"]')].find((o) => text(o).startsWith('blog'))!.click(); });
  await flush();
  const chosen = () => text(box.querySelector('.bt-launch-project'));
  location.hash = '#/routines/new';
  await navigated();
  assert.equal(chosen(), 'blog');
  location.hash = '#/routines/new?project=p1';
  await navigated();
  assert.equal(chosen(), 'tienda');
});

test('in Skills the box says a skill is made with «Nueva skill», where that is offered', async () => {
  const says = () => text(home()).includes(tr('automate.home.askSkill'));
  await open('#/library');
  assert.ok(says());
  await open('#/library?project=p1');
  assert.ok(!says(), 'a project\'s skills: none is made here');
  await open('#/routines');
  assert.ok(!says());
});

test('a run stopped because worktrees are off: without the developer tools, in everyday words', async () => {
  const failed = { view: { routines: [routine({ runs: [run({ status: 'failed', error: 'module_disabled' })] })] } };
  await open('#/routines', failed);
  assert.ok(text(group('ah-failed')).includes(tr('routines.errWorktreesOffOffice')));
  assert.doesNotMatch(text(group('ah-failed')), /worktree/i);
  await open('#/routines', { ...failed, on: [...ALL, 'terminal'] });
  assert.ok(text(group('ah-failed')).includes(tr('routines.errWorktreesOff')));
});

test('the box says what may be proposed: recipes only while they are on', async () => {
  await open('#/routines');
  assert.match(text(home()), new RegExp(tr('automate.home.askLead').slice(0, 60)));
  await open('#/routines', { on: ['routines'] });
  assert.ok(text(home()).includes(tr('automate.home.askLeadNoRecipes')));
});

test('another project chosen with the text already written: the text stays and goes there', async () => {
  for (const hash of ['#/routines', '#/routines/new']) {
    await open(hash);
    const area = () => box.querySelector<HTMLTextAreaElement>('.bt-composer-wrap textarea')!;
    await act(async () => { area().value = 'Cada lunes, un resumen'; area().dispatchEvent(new Event('input', { bubbles: true })); });
    await flush();
    await act(async () => { box.querySelector<HTMLButtonElement>('.bt-launch-project')!.click(); });
    await flush();
    const other = [...box.querySelectorAll<HTMLElement>('.bt-composer-wrap [role="menuitem"]')].find((o) => text(o).startsWith('blog'));
    await act(async () => { other!.click(); });
    await navigated();
    assert.ok(text(box.querySelector('.bt-launch-project')).includes('blog'), hash);
    assert.equal(area().value, 'Cada lunes, un resumen', `${hash}: nothing typed is lost`);
    server.calls.length = 0;
    await click(box.querySelector<HTMLButtonElement>('.bt-composer-wrap .ds-btn--primary')!);
    assert.deepEqual(server.to('POST /api/sessions').map((c) => (c.body as { cwd: string }).cwd), ['/w/blog'], hash);
  }
});

test('an example opens its own form: a routine\'s beside the list, the flow\'s in Flujos; nothing made', async () => {
  await open();
  await click(rows('ah-examples')[1]!);
  assert.equal(location.hash, '#/routines/tpl-weekly-report');
  assert.ok(box.querySelector('.ds-md-detail form'), 'its form, in the detail');
  assert.equal(home(), null);
  await open();
  await click(rows('ah-examples')[2]!);
  assert.equal(location.hash, '#/flows/use-invoices');
  assert.ok(document.querySelector('[role="dialog"]'), 'the flow\'s form');
  assert.equal(server.calls.filter((c) => c.method === 'POST' && c.path.includes('/use')).length, 0);
});

test('what runs next, nearest first and three at most, flows too; paused ones are left out; the calendar is beside it', async () => {
  const now = Date.now();
  await open('#/recipes', { view: { routines: [
    routine({ id: 'late', name: 'tarde', next: now + 5e6 }), routine({ id: 'soon', name: 'pronto', next: now + 1e6 }),
    routine({ id: 'flow', name: 'facturas', kind: 'flow', next: now + 2e6 }), routine({ id: 'off', name: 'parada', paused: true, next: null, upcoming: now + 1 }),
    routine({ id: 'last', name: 'última', next: now + 9e6 }),
  ] } });
  assert.deepEqual(rows('ah-next').map((r) => text(r.querySelector('.ds-row-title'))), ['pronto', 'facturas', 'tarde']);
  await click(rows('ah-next')[1]!);
  assert.equal(location.hash, '#/flows/r-flow', 'a flow opens in Flujos');
  await open('#/routines', { view: { routines: [routine({ next: now + 1e6 })] } });
  await click(button(group('ah-next')!, tr('routines.seeCalendar')));
  assert.equal(location.hash, '#/routines/calendar');
  await open('#/routines', { on: ['routines', 'recipes'], view: { routines: [routine({ next: now + 1e6 })] } });
  assert.doesNotMatch(text(group('ah-next')), new RegExp(tr('routines.seeCalendar')));
});

test('what failed: only when its last real run failed, with why; not one that ran well after, nor a paused one', async () => {
  const fail = run({ id: 'f', at: 10, status: 'failed', error: 'interrupted' });
  await open('#/routines', { view: { routines: [
    routine({ id: 'a', name: 'rota', runs: [run({ at: 5 }), fail, run({ id: 's', at: 20, status: 'skipped' })] }),
    routine({ id: 'b', name: 'curada', runs: [fail, run({ at: 30 })] }),
    routine({ id: 'c', name: 'parada', paused: true, runs: [fail] }),
  ] } });
  assert.deepEqual(rows('ah-failed').map((r) => text(r.querySelector('.ds-row-title'))), ['rota']);
  assert.ok(text(group('ah-failed')).includes(tr('routines.errInterrupted')));
  await open();
  assert.equal(group('ah-failed'), null, 'none failed: no empty box');
  assert.equal(group('ah-next'), null);
});

test('with a project in the address the home speaks of that project only', async () => {
  const next = Date.now() + 1e6;
  await open('#/routines?project=p2', { view: { routines: [routine({ id: 'a', name: 'de-tienda', next }), routine({ id: 'b', name: 'de-blog', projectPath: '/w/blog', next })] } });
  assert.deepEqual(rows('ah-next').map((r) => text(r.querySelector('.ds-row-title'))), ['de-blog']);
  await click(rows('ah-next')[0]!);
  assert.equal(location.hash, '#/routines/r-b?project=p2');
});

test('modules apart: without Rutinas the other tabs say what to choose, as before; without Recetas only the flow is an example', async () => {
  await open('#/recipes', { on: ['recipes', 'library'] });
  assert.equal(home(), null);
  assert.equal(text(box.querySelector('.ds-empty-pane-title')), tr('automate.empty.recipes'));
  await open('#/routines', { on: ['routines'] });
  assert.deepEqual(rows('ah-examples').map((r) => text(r.querySelector('.ds-row-title'))), [tr('flows.included.invoices.title')]);
});

test('with no assistant ready the box says so and the rest stays', async () => {
  await open('#/routines', { ready: [] });
  assert.equal(box.querySelector('.bt-composer-wrap textarea'), null);
  assert.equal(rows('ah-examples').length, 3);
});

test('a phone: the box is at the top of the list, once, and leaves while searching; the detail has none', async () => {
  await open('#/routines', { phone: true, view: { routines: [routine({ next: Date.now() + 1e6 })] } });
  assert.equal(home(), null);
  assert.equal(box.querySelectorAll('.ds-md-list .ah-phone .bt-composer-wrap').length, 1);
  const search = box.querySelector<HTMLInputElement>('.ds-md-list input[type="search"]')!;
  await act(async () => { search.value = 'res'; search.dispatchEvent(new Event('input', { bubbles: true })); });
  await flush();
  assert.equal(box.querySelector('.ah-phone'), null);
});

test('going back to Rutinas with no row in the address is the home again, never the last routine', async () => {
  await open('#/routines', { view: { routines: [routine({ next: Date.now() + 1e6 })] } });
  await click(box.querySelector<HTMLElement>('.rt-item')!);
  assert.equal(home(), null);
  location.hash = '#/routines';
  await navigated();
  assert.ok(home());
  assert.equal(box.querySelector('.rt-item[aria-current="true"]'), null, 'and no row is marked');
});
