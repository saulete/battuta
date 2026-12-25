import { test } from 'node:test';
import assert from 'node:assert/strict';
import { failure, fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { AppState, StartupView } from '../src/shared/api.ts';
import type { ComponentChild } from 'preact';

/**
 * The language selector of the first time's screen: labelled in both languages, the page's language
 * chosen; changing it saves it and switches the whole screen at once, with `<html lang>`, the ways
 * to get an assistant included. A failure says so and changes nothing. Made-up data.
 */
const startup: StartupView = {
  code: 'no-credentials', ready: false, block: true, warnings: [],
  engine: { source: 'path', path: '/bin/claude', version: '2.1.320', reference: '2.1.316', forced: false, needsShell: false },
  auth: { known: true, kind: 'none', method: 'none', provider: null }, claudeAuth: 'account', claudeKey: false,
  provider: null, server: false, secretsEnvOnly: false, terminal: true, limit: null,
};
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'POST /api/first-time': { id: 'space', path: '/h/Battuta/my-space', name: 'Mi Espacio', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 },
  'POST /api/settings/general': null,
});
const { appState } = await import('../web/src/store.ts');
const { makeT } = await import('../src/shared/i18n/t.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
await import('../web/src/main.tsx').catch(() => {});
const { FirstRun } = await import('../web/src/screens/first-run/FirstRun.tsx');

const box = document.createElement('div');
document.body.append(box);
async function show(node: ComponentChild): Promise<void> {
  await act(async () => { render(null, box); });
  await act(async () => { render(node, box); });
  for (let i = 0; i < 3; i++) await act(() => settle(10));
}
async function choose(select: HTMLSelectElement, value: string): Promise<void> {
  await act(async () => { select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })); });
  for (let i = 0; i < 3; i++) await act(() => settle(10));
}
const ask = (over: Partial<AppState> = {}) => stateOf({ lang: 'en', firstTime: { ask: true, parent: '/h/Battuta', parentHasContent: false }, prepare: true, startup, ready: [], blocked: true, ...over });

test('labelled in both languages, the detected one chosen; changing it saves it and switches the whole screen', async () => {
  appState.value = ask();
  await show(h(FirstRun, {}));
  const select = box.querySelector<HTMLSelectElement>('#first-time-language')!;
  assert.ok(select, 'the selector is there');
  const label = box.querySelector(`label[for="first-time-language"]`)!;
  assert.equal(text(label.querySelector('[lang="es"]')), 'Idioma');
  assert.equal(text(label.querySelector('[lang="en"]')), 'Language');
  assert.deepEqual(Array.from(select.options).map((o) => [o.value, o.lang, o.textContent]), [['es', 'es', 'Español'], ['en', 'en', 'English']]);
  assert.equal(select.value, 'en');
  await choose(select, 'es');
  assert.deepEqual(server.to('POST /api/settings/general').map((c) => c.body), [{ language: 'es' }]);
  assert.equal(appState.value?.lang, 'es');
  const es = makeT('es');
  assert.equal(text(box.querySelector('h1')), es('firstRun.title'), 'the screen is in Spanish now');
  assert.equal(text(box.querySelector('.prepare-choice strong')), es('firstRun.key'), 'the ways too, nothing kept translated from before');
  assert.equal(document.documentElement.lang, 'es');
});

test('a failed save says so and leaves the language as it was', async () => {
  appState.value = ask({ lang: 'es' });
  server.routes['POST /api/settings/general'] = failure(500, 'boom');
  await show(h(FirstRun, {}));
  const select = box.querySelector<HTMLSelectElement>('#first-time-language')!;
  assert.equal(select.value, 'es');
  await choose(select, 'en');
  assert.equal(appState.value?.lang, 'es');
  assert.equal(box.querySelector<HTMLSelectElement>('#first-time-language')!.value, 'es');
  server.routes['POST /api/settings/general'] = null;
});

test('in Ajustes, the notice after a change speaks the language just chosen, not the one left', async () => {
  const { LanguagePicker } = await import('../web/src/components/LanguagePicker.tsx');
  const { sayLangRestart } = await import('../web/src/screens/settings-look.tsx');
  const { toast } = await import('../web/src/toast.ts');
  server.routes['POST /api/settings/general'] = null;
  appState.value = stateOf({ lang: 'es' });
  await show(h(LanguagePicker, { id: 'settings-language', onSaved: sayLangRestart }));
  await choose(box.querySelector<HTMLSelectElement>('#settings-language')!, 'en');
  assert.equal(appState.value?.lang, 'en');
  assert.equal(toast.value?.text, makeT('en')('status.langRestart'));
});
