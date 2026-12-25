import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { MODULES } from '../src/shared/modules.ts';

/**
 * Ajustes on screen: the menu has few entries, each one a page with its sections one after another, and
 * «Avanzado» holds the rest, each a page of its own with the way back. A section's address opens it wherever
 * it is.
 */
/** Something to apply: the badge on Acerca de's menu entry. */
const UPDATE_VIEW = {
  enabled: true, refusal: null, detail: null, branch: 'main', switchTo: null, head: null, running: null,
  target: { sha: 'abc1234', subject: 'Un cambio', at: 0, behind: 2, commits: [], unapplied: 0, unappliedCommits: [], install: false, build: false, restart: false },
  checkedAt: null, checking: false, phase: 'idle', step: null, waitingFor: [], last: null, log: null, undos: 0, gaveUp: false, saved: [],
};
fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/settings/general': { language: 'es', theme: 'light', cloneDir: '/w/Projects', dataDir: '/w/data', autostart: false },
  'POST /api/ui': undefined,
  'GET /api/release': { mode: null, enabled: false },
  'GET /api/self-update': UPDATE_VIEW,
  'GET /api/demo-project': { offer: 'answered', state: 'none', path: '/w/demo', projectId: null, sessions: 0, working: 0, routines: 0 },
  'GET /api/folder-trust/list': { folders: [], repos: [], review: [] },
});

const { appState, route, routeId, t } = await import('../web/src/store.ts');
const { selfUpdate } = await import('../web/src/self-update.ts');
const { NARROW_QUERY } = await import('../web/src/design/layout.ts');
const sections = await import('../web/src/screens/settings-sections.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Settings } = await import('../web/src/screens/Settings.tsx');

const tr = () => t.value;
const allModules = MODULES.map((m) => m.id);
const box = document.createElement('div');
document.body.append(box);
const withState = (modules = allModules, serverOn = true) => {
  appState.value = stateOf({
    lang: 'es',
    capabilities: { openLocal: true, server: serverOn },
    modules: { profile: 'custom', start: 'development', on: modules, ask: false },
  });
};

async function showSettings(section?: string) {
  await act(async () => {
    route.value = 'settings';
    routeId.value = section ?? null;
  });
  await act(async () => { render(null, box); });
  await act(async () => { render(h(Settings, {}), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
const blocks = (): string[] => [...box.querySelectorAll<HTMLElement>('[data-block]')].map((b) => b.dataset.block!);
const title = (): string => text(box.querySelector('.ds-page-title'));
const menu = (): string[] => [...box.querySelectorAll<HTMLElement>('.st-nav .nav-item')].map((b) => text(b));

afterEach(async () => {
  await act(async () => { render(null, box); });
  selfUpdate.value = null;
});

test('every section address opens it: on its page with the others, or on its own inside «Avanzado»', async () => {
  withState();
  for (const section of sections.SECTIONS) {
    await showSettings(section.id);
    const inner = section.page === 'advanced';
    assert.equal(box.querySelectorAll('h1').length, 1, `${section.id}: one h1`);
    assert.deepEqual(blocks(), inner ? [section.id] : sections.pageSections(section.page).map((s) => s.id), `${section.id}: what its page has`);
    assert.equal(title(), tr()(inner ? section.label : sections.PAGES.find((p) => p.id === section.page)!.label), `${section.id}: the title`);
    const back = box.querySelector<HTMLAnchorElement>('.ds-page-back');
    assert.equal(back?.getAttribute('href') ?? null, inner && section.id !== 'advanced' ? '#/settings/advanced' : null, `${section.id}: the way back to «Avanzado»`);
    assert.equal(text(box.querySelector('.st-nav [aria-current="page"] .label')), tr()(sections.PAGES.find((p) => p.id === section.page)!.label), `${section.id}: its entry in the menu`);
    // Each block of a page of several says what it is.
    if (!inner) for (const s of sections.pageSections(section.page)) if (!s.ownTitle) assert.equal(text(box.querySelector(`#st-${s.id}-title`)), tr()(s.label));
  }
});

test('the menu: six entries, Servidor where there is one, «Avanzado», and Acerca de and Estado at the foot', async () => {
  withState();
  await showSettings();
  assert.equal(title(), tr()('settings.pages.assistant'), 'with no section, the assistant');
  assert.deepEqual(menu(), ['Asistente', 'Correo', 'Conectores', 'General', 'Permisos', 'Datos', 'Servidor', 'Avanzado', 'Acerca de', 'Estado']);
  withState(allModules, false);
  await showSettings();
  assert.deepEqual(menu(), ['Asistente', 'Correo', 'Conectores', 'General', 'Permisos', 'Datos', 'Avanzado', 'Acerca de', 'Estado']);
  await act(async () => { [...box.querySelectorAll<HTMLElement>('.st-nav .nav-item')].find((b) => text(b) === 'Datos')!.click(); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  assert.equal(location.hash, '#/settings/backup', 'an entry opens on its first section');
});

test('the old address of Apariencia lands on General; a section that is off, on «Avanzado» or the entry', async () => {
  withState();
  await showSettings('general');
  assert.equal(title(), tr()('settings.pages.general'));
  withState(allModules.filter((m) => m !== 'connectors'), false);
  await showSettings('connectors');
  assert.equal(title(), tr()('settings.pages.assistant'), 'its page is gone from the menu');
  withState(allModules.filter((m) => m !== 'history'), false);
  await showSettings('history');
  assert.equal(title(), tr()('settings.advanced'), 'where its place would be');
  assert.equal(box.querySelector('a[href="#/settings/history"]'), null, 'and it is not offered');
});

test('Oficina: «Avanzado» has Historial; Trazas only when it is on; Limpieza is not there', async () => {
  // The office profile's own modules, as Módulos would have them.
  withState(MODULES.filter((m) => !m.hidden && (m.category === 'core' || m.profiles.office)).map((m) => m.id), false);
  sections.tracingEnabled.value = false;
  await showSettings('advanced');
  const has = (id: string) => !!box.querySelector(`a[href="#/settings/${id}"]`);
  assert.deepEqual(['history', 'tracing', 'cleanup', 'modules'].map(has), [true, false, false, true]);
  sections.tracingEnabled.value = true;
  await showSettings('advanced');
  assert.ok(has('tracing'));
});

test('Oficina: turning Trazas off from its own section keeps the section until another one opens', async () => {
  const modules = MODULES.filter((m) => !m.hidden && (m.category === 'core' || m.profiles.office)).map((m) => m.id);
  withState(modules, false);
  let view = { administers: true, on: true, url: 'https://trazas.example/v1/traces', text: false, headers: [], last: null, secretsReadOnly: false };
  const server = fakeServer({
    ...EMPTY_STATE_ROUTES,
    'GET /api/settings/general': { language: 'es', theme: 'light', cloneDir: '/w/Projects', dataDir: '/w/data', autostart: false },
    'POST /api/ui': undefined,
    'GET /api/release': { mode: null, enabled: false },
    'GET /api/self-update': UPDATE_VIEW,
    'GET /api/settings/tracing': () => view,
    'POST /api/settings/tracing': (c: { body: unknown }) => { view = { ...view, ...(c.body as object) }; return view; },
  });
  sections.tracingEnabled.value = false;
  await showSettings('tracing');
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  assert.equal(title(), tr()('settings.tracing'), 'on, Trazas opens');
  const toggle = box.querySelector<HTMLElement>('[aria-labelledby="tracing-on"]')!;
  await act(async () => { toggle.click(); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  assert.deepEqual(server.to('POST /api/settings/tracing').map((c) => c.body), [{ on: false }]);
  assert.equal(sections.tracingEnabled.value, false, 'it is off');
  assert.equal(title(), tr()('settings.tracing'), 'the section turned off stays while it is open');
  await showSettings('advanced');
  assert.equal(box.querySelector('a[href="#/settings/tracing"]'), null, 'off, it leaves once another section opens');
});

test('Acerca de keeps its update badge on its menu entry', async () => {
  withState();
  selfUpdate.value = UPDATE_VIEW as never;
  await showSettings('about');
  const about = [...box.querySelectorAll<HTMLElement>('.st-nav .nav-item')].find((b) => text(b).startsWith(tr()('settings.about')));
  assert.ok(about, 'Acerca de is in the menu');
  assert.ok(about.querySelector('.ds-badge'), 'the badge is on its entry');
});

test('on a phone the picker has the same entries as the menu', async () => {
  withState();
  const before = globalThis.matchMedia;
  globalThis.matchMedia = ((query: string) => ({ matches: query === NARROW_QUERY, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof matchMedia;
  try {
    await showSettings('appearance');
    const select = box.querySelector<HTMLSelectElement>('#st-mobile-section');
    assert.ok(select, 'the phone has its picker');
    assert.deepEqual([...select.options].map((o) => o.textContent), ['Asistente', 'Correo', 'Conectores', 'General', 'Permisos', 'Datos', 'Servidor', 'Avanzado', 'Acerca de', 'Estado'], 'the same entries as the menu');
    assert.equal(select.value, 'general', 'the picker names the chosen page');

    select.value = 'data';
    await act(async () => { select.dispatchEvent(new Event('change', { bubbles: true })); });
    assert.equal(location.hash, '#/settings/backup', 'a page opens on its first section');
  } finally {
    globalThis.matchMedia = before;
  }
});

test('General: developer tools turn on the three modules of development and no other; off, it says what goes', async () => {
  const office = MODULES.filter((m) => !m.hidden && (m.category === 'core' || m.profiles.office)).map((m) => m.id);
  withState(office, false);
  let on = [...office];
  const view = () => ({ profile: 'custom', start: 'office', on, ask: false });
  const server = fakeServer({
    ...EMPTY_STATE_ROUTES,
    'GET /api/settings/general': { language: 'es', theme: 'light', cloneDir: '/w/Projects', dataDir: '/w/data', autostart: false },
    'POST /api/ui': undefined,
    'POST /api/modules': (c: { body: unknown }) => { const b = c.body as { id: string; on: boolean }; on = b.on ? [...on, b.id] : on.filter((x) => x !== b.id); return { view: view(), carried: [] }; },
  });
  await showSettings('devTools');
  const toggle = () => box.querySelector<HTMLElement>('[aria-labelledby="dev-tools"]')!;
  assert.equal(toggle().getAttribute('aria-checked'), 'false', 'Oficina has none on');
  await act(async () => { toggle().click(); });
  for (let i = 0; i < 6; i++) await act(async () => { await settle(); });
  assert.deepEqual(server.to('POST /api/modules').map((c) => c.body), [{ id: 'vcs', on: true }, { id: 'worktrees', on: true }, { id: 'terminal', on: true }]);
  assert.equal(toggle().getAttribute('aria-checked'), 'true');
  assert.deepEqual(office.filter((m) => !on.includes(m)), [], 'every other module as it was');
  await act(async () => { toggle().click(); });
  const { confirmState } = await import('../web/src/confirm.ts');
  assert.match(confirmState.value!.body, /Terminal/);
  assert.match(confirmState.value!.body, /Se cierran las terminales/);
  await act(async () => { await confirmState.value!.onYes(); });
  for (let i = 0; i < 6; i++) await act(async () => { await settle(); });
  assert.deepEqual([...on].sort(), [...office].sort(), 'back as it was');
});

test('Escape with something open in a section closes that, never Ajustes', async () => {
  withState();
  await showSettings('appearance');
  const overlay = document.createElement('div');
  overlay.className = 'ds-popover';
  document.body.append(overlay);
  try {
    const at = location.hash;
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    assert.equal(location.hash, at, 'Ajustes keeps the page while the overlay is open');
  } finally {
    overlay.remove();
  }
});
