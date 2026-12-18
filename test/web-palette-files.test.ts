import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * «Abrir rápido»: ⌘P (Ctrl+P outside the Mac) opens the palette on the files of the
 * folder on screen; with nothing typed, the files open in its tabs; picking one opens it in a tab of
 * Ficheros. Elsewhere ⌘P is left to the browser. Made-up files, a fake server.
 */
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, openFile, route, routeId, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Palette, paletteOpen, paletteMode } = await import('../web/src/components/Palette.tsx');
const { saveTabs, tabsScope } = await import('../web/src/lib/file-tabs.ts');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;

const box = document.createElement('div');
document.body.append(box);
const rows = () => [...box.querySelectorAll('.palette-row')];
const input = () => box.querySelector('.palette-input') as HTMLInputElement;
/** ⌘P on the Mac, Ctrl+P elsewhere (jsdom is not a Mac). */
async function ctrl(key: string): Promise<boolean> {
  const e = new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true });
  await act(async () => { window.dispatchEvent(e); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  return e.defaultPrevented;
}
async function typeIn(q: string) {
  await act(async () => { input().value = q; input().dispatchEvent(new Event('input', { bubbles: true })); });
  await new Promise((r) => setTimeout(r, 200));
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}

test('⌘P in a session: its files, the open tabs first, and the one picked opens in a tab', async () => {
  route.value = 'session';
  routeId.value = 's1';
  saveTabs(tabsScope('session', 's1'), { paths: ['src/app.ts', 'docs/plan.md'], active: 'src/app.ts' });
  server.routes['GET /api/panel/session/s1/fs/find'] = (c: { query: URLSearchParams }) => (c.query.get('q') === 'util' ? ['lib/util.py', 'src/deep/folder/util.ts'] : []);
  await act(async () => { render(h(Palette, {}), box); });
  assert.equal(await ctrl('p'), true, 'the browser does not print');
  assert.equal(paletteOpen.value, true);
  assert.equal(paletteMode.value, 'files');
  assert.equal(input().placeholder, tr('palette.filesPlaceholder'));
  assert.equal(box.querySelector('.palette')!.getAttribute('aria-label'), tr('palette.filesLabel'));
  // Nothing typed: the files open in its tabs.
  assert.equal(text(box.querySelector('.palette-group')), tr('palette.openFiles'));
  assert.deepEqual(rows().map((r) => text(r.querySelector('.palette-label'))), ['app.ts', 'plan.md']);
  // Typed: the folder's files by name, and nothing else of the palette (no actions, no conversations).
  await typeIn('util');
  assert.deepEqual(server.to('GET /api/panel/session/s1/fs/find').map((c) => c.query.get('q')), ['util']);
  assert.deepEqual(rows().map((r) => text(r.querySelector('.palette-label'))), ['util.py', 'util.ts']);
  assert.equal(text(rows()[1]!.querySelector('.palette-sub')), 'src/deep/folder/', 'its folder below');
  assert.equal(server.to('GET /api/search').length, 0, 'the conversations are not searched');
  await act(async () => { (rows()[0] as HTMLElement).click(); });
  assert.deepEqual(openFile.value, { path: 'lib/util.py', to: 'session:s1' });
  assert.equal(location.hash, '#/session/s1/files');
  assert.equal(paletteOpen.value, false);
  assert.equal(paletteMode.value, 'all', 'the next ⌘K is the whole palette');
  // Nothing found says so.
  await ctrl('p');
  await typeIn('zzz');
  assert.equal(text(box.querySelector('.palette-empty')), tr('palette.filesNone'));
  // ⌘P again closes it; ⌘K opens the whole palette.
  await ctrl('p');
  assert.equal(paletteOpen.value, false);
  await ctrl('k');
  assert.equal(paletteMode.value, 'all');
  assert.equal(input().placeholder, tr('palette.placeholder'));
  await ctrl('k');
  await act(async () => { render(null, box); });
});

test('⌘P where there is no Ficheros is the browser\'s', async () => {
  route.value = 'your-turn';
  routeId.value = null;
  await act(async () => { render(h(Palette, {}), box); });
  assert.equal(await ctrl('p'), false);
  assert.equal(paletteOpen.value, false);
  await act(async () => { render(null, box); });
});
