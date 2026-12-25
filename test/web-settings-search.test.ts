import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, nextFrame, settle, text } from './web-dom.ts';
import { settingsRoutes, settingsState } from './support/settings-world.ts';

/**
 * The search of Ajustes in ordinary words: any order, no accents nor capitals, one or many; the description,
 * the values, the page and a few words that mean the same count too; what is named exactly so goes first.
 * The same piece, on the menu, next to the phone's picker and in «Avanzado».
 */

fakeServer(settingsRoutes());
const { appState, route, routeId, routeQuery, t } = await import('../web/src/store.ts');
const { loadModelSettings } = await import('../web/src/models.ts');
const { release } = await import('../web/src/release.ts');
const { catalog } = await import('../web/src/catalog.ts');
const sections = await import('../web/src/screens/settings-sections.ts');
const options = await import('../web/src/screens/settings-options.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Settings } = await import('../web/src/screens/Settings.tsx');

const box = document.createElement('div');
document.body.append(box);

async function world(lang: 'es' | 'en' = 'es', over: object = {}) {
  appState.value = settingsState('everything', { lang, capabilities: { openLocal: true, server: true, close: true }, ...over });
  sections.tracingEnabled.value = true;
  catalog.value = await (await fetch('/api/catalog')).json();
  await loadModelSettings();
}
const quiet = () => act(async () => { await settle(); await nextFrame(); await nextFrame(); });
async function open(id: string, query = ''): Promise<void> {
  await act(async () => { render(null, box); });
  await act(async () => { route.value = 'settings'; routeId.value = id; routeQuery.value = new URLSearchParams(query); });
  await act(async () => { render(h(Settings, {}), box); });
  await quiet();
}
const typeIn = (input: HTMLInputElement, v: string) => act(async () => { input.value = v; input.dispatchEvent(new Event('input', { bubbles: true })); await settle(); });
const hrefs = (root: ParentNode) => [...root.querySelectorAll('a[href^="#/settings/"]')].map((a) => a.getAttribute('href'));

/** What a person types and what has to be there: the section, or the section and the option. */
const ASKED: Record<'es' | 'en', Record<string, string>> = {
  es: {
    'actualizar aplicación': 'modules?modules.appUpdate', app: 'modules?modules.appsTitle', apps: 'modules?modules.appsTitle',
    apagar: 'modules', conectar: 'connectors', 'iniciar sesión': 'providers?settings.entryAccount',
    gmail: 'mail?settingsMail.addAccount', outlook: 'mail?settingsMail.addAccount', 'cuenta de correo': 'mail?settingsMail.addAccount',
    notificaciones: 'notifications', 'modo oscuro': 'appearance?status.theme', oscuro: 'appearance?status.theme',
    aspecto: 'appearance', colores: 'appearance?status.theme', teclado: 'shortcuts', bloquear: 'mailRules?settingsMail.blocked',
    borrar: 'trash', claves: 'providerKeys?settings.providerKey', email: 'mail', límite: 'mailLimits', backup: 'backup',
    'cerrar battuta': 'about?close.button', versión: 'about', carpeta: 'folders',
    // Any order, no accents, capitals, one or many.
    'OSCURO modo': 'appearance?status.theme', 'aplicacion actualizar': 'modules?modules.appUpdate', limites: 'mailLimits', notificacion: 'notifications',
    // Half a word as it is typed; the description; the page together with the option.
    notif: 'notifications', opentelemetry: 'tracing', 'correo contraseña': 'mail?settingsMail.password',
  },
  en: {
    'update app': 'modules?modules.appUpdate', 'turn off': 'modules', 'dark mode': 'appearance?status.theme', delete: 'trash',
    'sign in': 'providers?settings.entryAccount', notifications: 'notifications', keyboard: 'shortcuts', shortcuts: 'shortcuts', backup: 'backup',
    'mode DARK': 'appearance?status.theme', notification: 'notifications', 'close battuta': 'about?close.button', 'mail account': 'mail?settingsMail.addAccount',
  },
};
const place = (x: { section: string; id: string }) => (x.id === x.section ? x.section : `${x.section}?${x.id}`);

for (const lang of ['es', 'en'] as const) {
  test(`${lang}: ordinary words find their option, near the top`, async () => {
    await world(lang);
    const lost = Object.entries(ASKED[lang]).flatMap(([query, want]) => {
      const at = options.searchOptions(query).map(place).indexOf(want);
      return at >= 0 && at < 6 ? [] : [`${query}: ${want} is ${at < 0 ? 'not there' : `the ${at + 1}th`}`];
    });
    assert.deepEqual(lost, []);
  });
}

test('what is named exactly so goes first, then what starts so, then the rest', async () => {
  await world('es');
  for (const x of ['Papelera', 'Tema', 'Servidor', 'Módulos y aplicaciones', 'Etiquetas del correo', 'Actualizar desde su carpeta']) {
    assert.equal(options.searchOptions(x)[0]!.name, x);
    assert.equal(options.searchOptions(x.toUpperCase())[0]!.name, x);
  }
  assert.equal(options.searchOptions('  ').length, 0);
  assert.equal(options.searchOptions('xyzzy').length, 0);
  assert.equal(options.searchOptions('modo xyzzy').length, 0, 'every word has to be there');
});

test('a page brings its sections by its name, not each one of their options', async () => {
  await world('es');
  assert.deepEqual(options.searchOptions('general').filter((x) => x.id !== x.section).map((x) => x.name), []);
  assert.ok(options.searchOptions('general').some((x) => x.section === 'appearance'));
});

test('it offers only what leads to a control: nothing always on, and no block that is not there', async () => {
  await world('es');
  release.value = null;
  const ids = () => options.settingsOptions().map((x) => x.id);
  assert.ok(!ids().includes('modules.name.sessions'), 'a module with no switch');
  assert.ok(ids().includes('modules.name.mail'));
  assert.ok(!ids().includes('release.title'));
  release.value = { mode: 'container', enabled: true } as never;
  assert.ok(ids().includes('release.title'));
  release.value = null;
  await world('es', { capabilities: { openLocal: true, server: true, close: false } });
  assert.ok(!ids().includes('close.button'), 'Battuta cannot be closed from here');
});

test('the menu has the search on top: what it finds takes the place of the entries, and Escape brings them back', async () => {
  await world('es');
  await open('appearance');
  const nav = box.querySelector<HTMLElement>('.st-nav')!;
  const input = nav.querySelector<HTMLInputElement>('input[type="search"]')!;
  assert.ok(input, 'the search is on the menu');
  const entries = () => [...nav.querySelectorAll('button.nav-item')].length;
  const before = entries();
  assert.ok(before > 6);
  await typeIn(input, 'modo oscuro');
  assert.equal(hrefs(nav)[0], '#/settings/appearance?option=status.theme');
  assert.equal(entries(), 0);
  assert.match(text(nav), /Tema/);
  assert.match(text(nav), /General › Apariencia e idioma/);
  await typeIn(input, 'nada de esto existe');
  assert.match(text(nav), /No hay ninguna opción/);
  let closed = false;
  const outer = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) closed = true; };
  window.addEventListener('keydown', outer);
  const escape = () => act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await settle(); });
  await typeIn(input, 'oscuro');
  await escape();
  assert.equal(input.value, '');
  assert.equal(closed, false, 'the first Escape only clears what was typed');
  assert.equal(entries(), before);
  window.removeEventListener('keydown', outer);
});

test('«Avanzado» keeps its search: going into a result and back finds it as it was, with the keyboard on that row', async () => {
  await world('es');
  await open('advanced');
  const body = () => box.querySelector<HTMLElement>('.st-body')!;
  await typeIn(body().querySelector<HTMLInputElement>('input[type="search"]')!, 'atajos');
  const row = body().querySelector<HTMLAnchorElement>('a[href="#/settings/shortcuts"]')!;
  row.focus();
  await act(async () => { row.addEventListener('click', (e) => e.preventDefault(), { once: true }); row.click(); routeId.value = 'shortcuts'; });
  await quiet();
  assert.notEqual(document.activeElement, document.body, 'the page that opens takes the keyboard');
  assert.equal(text(document.activeElement), t.value('shortcuts.title'));
  await act(async () => { routeId.value = 'advanced'; });
  await quiet();
  assert.equal(body().querySelector<HTMLInputElement>('input[type="search"]')!.value, 'atajos');
  assert.equal(document.activeElement!.getAttribute('href'), '#/settings/shortcuts');
  // From a section by its theme, the same.
  await typeIn(body().querySelector<HTMLInputElement>('input[type="search"]')!, '');
  body().querySelector<HTMLAnchorElement>('a[href="#/settings/network"]')!.focus();
  await act(async () => { routeId.value = 'network'; });
  await quiet();
  await act(async () => { routeId.value = 'advanced'; });
  await quiet();
  assert.equal(document.activeElement!.getAttribute('href'), '#/settings/network');
});

test('leaving Ajustes forgets what was searched', async () => {
  await world('es');
  await open('appearance');
  await typeIn(box.querySelector<HTMLInputElement>('.st-nav input[type="search"]')!, 'oscuro');
  await open('appearance');
  assert.equal(box.querySelector<HTMLInputElement>('.st-nav input[type="search"]')!.value, '');
});
