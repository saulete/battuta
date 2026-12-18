import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * The shell's foot, now in the topbar's account menu: theme, language, settings, status, help and
 * «Cerrar Battuta» (only where it can close), each named for the screen reader. The
 * theme is a three-way choice (Claro, Oscuro, Como el sistema) saved as Ajustes › Apariencia saves it;
 * a new version has its own row, only while there is one, besides the mark on the account button.
 * Drawn in jsdom; made-up data.
 */
mock.timers.enable({ apis: ['setInterval'] });
// The server saves the theme and answers 204, as it does (a route of value undefined would be a 404 here).
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'POST /api/settings/general': () => undefined });
const { appState, t } = await import('../web/src/store.ts');
await import('../web/src/apps/index.ts'); // the page's apps, then the ones its build brings, as main.tsx does
await import('../web/src/apps/installed.ts');
const { projects, sessions } = await import('../web/src/sessions.ts');
const { selfUpdate } = await import('../web/src/self-update.ts');
const { toast } = await import('../web/src/toast.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Topbar } = await import('../web/src/shell/Topbar.tsx');
const box = document.createElement('div');
document.body.append(box);
const tr = () => t.value;

async function draw(theme: 'light' | 'dark' | 'system' = 'light') {
  appState.value = stateOf({ lang: 'es', theme, source: 'https://github.com/ejemplo/battuta', capabilities: { openLocal: true, close: true } as never });
  projects.value = [];
  sessions.value = [];
  await act(async () => { render(null, box); });
  await act(async () => { render(h(Topbar, { onOpenGuide: () => {}, onOpenPalette: () => {} }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
const account = () => [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.getAttribute('aria-label') ?? '').startsWith(tr()('shell.accountMenu')))!;
async function openAccount() {
  await act(async () => { account().click(); });
  for (let i = 0; i < 2; i++) await act(async () => { await settle(); });
}
const menu = () => box.querySelector('[role="dialog"][aria-label="Cuenta y preferencias"]')!;
const themeGroup = () => menu().querySelector<HTMLElement>('[role="radiogroup"][aria-label="Tema"]')!;
const themeItems = () => [...themeGroup().querySelectorAll<HTMLButtonElement>('[role="radio"]')];

test('the account menu keeps theme, language, settings, status, help and «Cerrar Battuta», each named', async () => {
  selfUpdate.value = null;
  await draw();
  assert.ok(box.querySelector('.bt-topbar'), 'the topbar is there');
  // What stays in sight: the assistant (as an icon), the search and usage.
  assert.ok([...box.querySelectorAll<HTMLButtonElement>('button')].some((b) => b.getAttribute('aria-label') === tr()('shell.assistant')));
  assert.ok(box.querySelector('.bt-search-trigger'));
  assert.ok([...box.querySelectorAll<HTMLButtonElement>('button')].some((b) => (b.getAttribute('aria-label') ?? '').startsWith(tr()('rail.usage'))));

  await openAccount();
  const m = menu();
  assert.deepEqual(themeItems().map((b) => text(b)), ['Claro', 'Oscuro', 'Como el sistema']);
  assert.deepEqual(themeItems().map((b) => b.getAttribute('aria-checked')), ['true', 'false', 'false'], 'the chosen one is checked');
  const lang = m.querySelector('[role="radiogroup"][aria-label="Idioma"]');
  assert.ok(lang, 'the language, with its name');
  assert.deepEqual([...lang!.querySelectorAll('[role="radio"]')].map((b) => text(b)), ['Español', 'English']);
  assert.equal(m.querySelector('a[href="#/design"]'), null, 'the design scheme lives in Ajustes › Apariencia');
  assert.equal(text(m.querySelector('a[href="#/settings"]')), tr()('rail.settings'));
  assert.equal(text(m.querySelector('a[href="#/status"]')), tr()('settings.status'));
  const help = m.querySelector<HTMLAnchorElement>('a[href$="/docs/guide.md"]')!;
  assert.equal(help.getAttribute('href'), 'https://github.com/ejemplo/battuta/blob/main/docs/guide.md', 'the guide of the repository it comes from');
  assert.equal(help.getAttribute('target'), '_blank');
  assert.equal(text(help), tr()('rail.help'));
  const close = [...m.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === tr()('close.button'))!;
  assert.ok(close, '«Cerrar Battuta», where it can close');
  assert.equal(box.querySelector('.bt-update-row'), null, 'no new version: no row');
});

test('Tema: the three, the chosen one checked; choosing saves what Ajustes › Apariencia saves', async () => {
  await draw('dark');
  await openAccount();
  assert.deepEqual(themeItems().map((b) => b.getAttribute('aria-checked')), ['false', 'true', 'false']);
  server.calls.length = 0;
  await act(async () => { themeItems()[2]!.click(); });
  assert.equal(appState.value!.theme, 'system', 'drawn at once');
  for (let i = 0; i < 2; i++) await act(async () => { await settle(); });
  assert.deepEqual(server.to('POST /api/settings/general').map((c) => c.body), [{ theme: 'system' }]);
  assert.equal(toast.value, null, 'saved: no failure said');
  assert.equal(appState.value!.theme, 'system', 'and kept');
  assert.deepEqual(themeItems().map((b) => b.getAttribute('aria-checked')), ['false', 'false', 'true'], 'the menu now says which one');
  // Esc closes it without choosing another.
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
  await settle();
  assert.equal(menu(), null);
  assert.equal(appState.value!.theme, 'system');
});

test('a new version: its own row in the account menu and the mark on the button', async () => {
  selfUpdate.value = { enabled: true, phase: 'idle', target: { sha: 'abc', behind: 58 } } as never;
  await draw();
  assert.ok(account().querySelector('.ds-topbar-marker'), 'the mark on the account button');
  assert.match(account().getAttribute('aria-label') ?? '', /versión nueva/i, 'said in its name');
  await openAccount();
  const row = menu().querySelector<HTMLAnchorElement>('.bt-update-row')!;
  assert.ok(row, 'its own row');
  assert.equal(row.getAttribute('href'), '#/settings/about');
  assert.equal(text(row.querySelector('span')), tr()('selfUpdate.railHint'), 'no count of changes: one line');
  assert.equal(text(row.querySelector('.ds-badge')), tr()('selfUpdate.navChip'));
  await act(async () => { row.click(); });
  await settle();
  assert.equal(location.hash, '#/settings/about');
  selfUpdate.value = null;
});
