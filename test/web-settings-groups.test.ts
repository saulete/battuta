import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { MODULES } from '../src/shared/modules.ts';

/**
 * Ajustes' groups: the menu lists the groups, the chosen group's sections are its tabs, and the
 * title is the group's name. A section's own address still opens its tab; a hidden section opens the
 * first visible one of its group, and a hidden group opens Asistentes y proveedores. One visible section, no bar.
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
const tabs = (): HTMLElement[] => [...box.querySelectorAll<HTMLElement>('.ds-page-tabs [role="tab"]')];
const panel = (): HTMLElement | null => box.querySelector('.st-body');

afterEach(async () => {
  await act(async () => { render(null, box); });
  selfUpdate.value = null;
});

test('every section address opens its group with that tab chosen, one h1 and a labelled tabpanel', async () => {
  withState();
  for (const section of sections.SECTIONS) {
    await showSettings(section.id);
    const group = sections.sectionGroup(section.id);
    const groupTabs = sections.groupSections(group);
    assert.equal(text(box.querySelector('.ds-page-title')), tr()(sections.groupLabel(group)), `${section.id}: the title is the group's name`);
    assert.equal(box.querySelectorAll('h1').length, 1, `${section.id}: one h1`);
    if (groupTabs.length > 1) {
      const main = groupTabs.filter((s) => !s.advanced);
      const advanced = groupTabs.filter((s) => s.advanced);
      assert.deepEqual(tabs().map((t) => text(t)), main.map((s) => tr()(s.label)), `${section.id}: its group's tabs`);
      const chosen = section.advanced
        ? box.querySelector<HTMLElement>(`#st-tab-${section.id}[aria-current="page"]`)
        : tabs().find((t) => t.getAttribute('aria-selected') === 'true');
      assert.equal(text(chosen!), tr()(section.label), `${section.id}: its tab is the chosen one`);
      if (advanced.length) assert.ok(box.querySelector('.st-advanced'), `${section.id}: the advanced fold`);
      assert.equal(panel()!.getAttribute('role'), 'tabpanel', `${section.id}: the body is a tabpanel`);
      assert.equal(panel()!.getAttribute('aria-labelledby'), chosen!.id, `${section.id}: the panel is labelled by its tab`);
      assert.equal(chosen!.id, `st-tab-${section.id}`);
      assert.equal(panel()!.id, `st-panel-${section.id}`);
    } else {
      assert.equal(panel()!.getAttribute('role'), null, `${section.id}: a lone section is no tabpanel`);
      assert.equal(tabs().length, 0, `${section.id}: a lone section paints no bar`);
    }
  }
});

test('Ajustes with no section opens IA › Asistentes y proveedores, and Acerca de holds Proyecto de ejemplo', async () => {
  withState();
  await showSettings();
  assert.equal(text(box.querySelector('.ds-page-title')), tr()('settings.groups.ai'));
  assert.deepEqual(tabs().map((t) => text(t)), [tr()('settings.models'), tr()('settings.levels'), tr()('settings.providers')], 'the tabs keep their order');
  assert.equal(text(tabs().find((t) => t.getAttribute('aria-selected') === 'true')!), tr()('settings.providers'));
  await showSettings('about');
  assert.deepEqual(tabs().map((t) => text(t)), [tr()('settings.about'), tr()('firstSteps.name'), tr()('settings.demo')]);
});

test('the old address of Apariencia lands on General › Apariencia, and a hidden section on its group\'s first tab', async () => {
  withState();
  await showSettings('general');
  assert.equal(text(box.querySelector('.ds-page-title')), tr()('settings.groups.general'));
  assert.deepEqual(tabs().map((t) => text(t)), [tr()('settings.appearance'), tr()('settings.notifications'), tr()('shortcuts.title'), tr()('modules.title'), tr()('settings.network')]);
  assert.equal(text(tabs().find((t) => t.getAttribute('aria-selected') === 'true')!), tr()('settings.appearance'), 'the old link still opens Apariencia');

  // Conectores off: its whole group is gone, so the address opens Asistentes y proveedores.
  withState(allModules.filter((m) => m !== 'connectors'), false);
  await showSettings('connectors');
  assert.equal(text(box.querySelector('.ds-page-title')), tr()('settings.groups.ai'), 'a hidden group opens the entry group');
  assert.equal(text(tabs().find((t) => t.getAttribute('aria-selected') === 'true')!), tr()('settings.providers'));

  // Historial off: Datos is still there, and the address opens its first tab.
  withState(allModules.filter((m) => m !== 'history'), false);
  await showSettings('history');
  assert.equal(text(box.querySelector('.ds-page-title')), tr()('settings.groups.data'));
  assert.deepEqual(tabs().map((t) => text(t)), [tr()('settings.trash'), tr()('settings.backup'), tr()('settings.tracing'), tr()('worktree.cleanup')]);
  assert.equal(text(tabs().find((t) => t.getAttribute('aria-selected') === 'true')!), tr()('settings.trash'), 'the hidden one opens the first visible tab');
});

test('Oficina: Datos keeps Papelera, Historial and Copia de seguridad; Trazas only when it is on; Limpieza is not a tab', async () => {
  // The office profile's own modules, as Módulos would have them.
  const modules = MODULES.filter((m) => !m.hidden && (m.category === 'core' || m.profiles.office)).map((m) => m.id);
  withState(modules, false);
  const data = await import('../web/src/screens/settings-sections.ts');
  data.tracingEnabled.value = false;
  await showSettings('trash');
  assert.deepEqual(tabs().map((t) => text(t)), [tr()('settings.trash'), tr()('settings.history'), tr()('settings.backup')]);
  data.tracingEnabled.value = true;
  await showSettings('trash');
  assert.deepEqual(tabs().map((t) => text(t)), [tr()('settings.trash'), tr()('settings.history'), tr()('settings.backup'), tr()('settings.tracing')]);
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
  const chosen = () => text(tabs().find((t) => t.getAttribute('aria-selected') === 'true'));
  assert.equal(chosen(), tr()('settings.tracing'), 'on, Trazas is its tab');
  const toggle = box.querySelector<HTMLElement>('[aria-labelledby="tracing-on"]')!;
  await act(async () => { toggle.click(); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  assert.deepEqual(server.to('POST /api/settings/tracing').map((c) => c.body), [{ on: false }]);
  assert.equal(sections.tracingEnabled.value, false, 'it is off');
  assert.equal(chosen(), tr()('settings.tracing'), 'the section turned off stays while it is open');
  await showSettings('trash');
  assert.ok(!tabs().some((t) => text(t) === tr()('settings.tracing')), 'off, it leaves once another section opens');
});

test('a change of tab replaces the step, and the arrows move along the tabs', async () => {
  withState();
  await showSettings('appearance');
  const first = tabs()[0]!;
  const steps = history.length;
  first.focus();
  await act(async () => {
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  assert.equal(location.hash, '#/settings/notifications', 'the arrow opens the next tab in its own address');
  assert.equal(history.length, steps, 'the tab replaces the step, it does not add one to the history');
  assert.equal(document.activeElement, tabs()[1], 'the focus follows the arrow');
  assert.equal(tabs()[1]!.getAttribute('aria-selected'), 'true');
});

test('Acerca de keeps its update badge on its menu entry', async () => {
  withState();
  selfUpdate.value = UPDATE_VIEW as never;
  await showSettings('about');
  const about = [...box.querySelectorAll<HTMLElement>('.st-nav .nav-item')].find((b) => text(b).startsWith(tr()('settings.about')));
  assert.ok(about, 'Acerca de is in the menu');
  assert.ok(about.querySelector('.ds-badge'), 'the badge is on its entry');
});

test('on a phone the picker chooses a group and the tabs sit under it', async () => {
  withState();
  const before = globalThis.matchMedia;
  globalThis.matchMedia = ((query: string) => ({ matches: query === NARROW_QUERY, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof matchMedia;
  try {
    await showSettings('appearance');
    const select = box.querySelector<HTMLSelectElement>('#st-mobile-section');
    assert.ok(select, 'the phone has its picker');
    assert.deepEqual([...select.options].map((o) => o.textContent), [
      tr()('settings.groups.ai'), tr()('settings.groups.general'), tr()('settings.groups.security'),
      tr()('settings.groups.folders'), tr()('settings.groups.data'), tr()('settingsMail.section'),
      tr()('settings.connectors'), tr()('settings.server'), tr()('settings.about'), tr()('settings.status'),
    ]);
    assert.equal(select.value, 'general', 'the picker names the chosen group');
    assert.equal(box.querySelectorAll('.ds-page-tabs [role="tab"]').length, 5, 'the tabs stay under it');

    select.value = 'data';
    await act(async () => { select.dispatchEvent(new Event('change', { bubbles: true })); });
    assert.equal(location.hash, '#/settings/trash', 'a group opens its first tab');
  } finally {
    globalThis.matchMedia = before;
  }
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
