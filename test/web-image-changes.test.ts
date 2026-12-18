import { afterEach, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { button, buttons, failure, fakeServer, later, settle, stateOf, stubModule, text } from './web-dom.ts';
import type { FileOpened } from '../web/src/api.ts';

/**
 * «Cambios» in pictures (web/src/panels/ImageChanges.tsx and its place in Ficheros), drawn
 * in jsdom against a fake server: side by side, overlaid with a slider, a new one, a deleted one, one
 * that did not change, and what the panel asks for.
 */
stubModule('/web/src/lib/editor.ts', 'export function createEditor() { return { setText() {}, goTo() {}, spot: () => ({ anchor: 0, head: 0, top: 0 }), destroy() {} }; } export function createMerge() { return { text: () => "", left: () => 0, now: () => ({}), destroy() {} }; }');
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer();
const { appState, openFile, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ImageChanges } = await import('../web/src/panels/ImageChanges.tsx');
const { FilesPanel } = await import('../web/src/panels/FilesPanel.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;

const png = (tag: string) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new TextEncoder().encode(tag)]);
// jsdom's Blob is not the one Node's URL.createObjectURL takes: a stand-in that names each blob.
let urls = 0;
URL.createObjectURL = () => `blob:http://127.0.0.1/${++urls}`;
let revoked = 0;
URL.revokeObjectURL = () => { revoked++; };
/** A blob as the page gets one from the server. */
const blobOf = (bytes: Uint8Array) => new Response(bytes as Uint8Array<ArrayBuffer>, { headers: { 'content-type': 'image/png' } }).blob();
const picture = (bytes: Uint8Array) => new Response(bytes as Uint8Array<ArrayBuffer>, { status: 200, headers: { 'content-type': 'image/png' } });

const box = document.createElement('div');
document.body.append(box);
async function flush() { for (let i = 0; i < 4; i++) await act(async () => { await settle(); }); }
afterEach(async () => { await act(async () => { render(null, box); }); openFile.value = null; server.calls.length = 0; });

async function draw(props: Parameters<typeof ImageChanges>[0]) {
  await act(async () => { render(h(ImageChanges, props), box); });
  await flush();
}
const imgs = () => Array.from(box.querySelectorAll('img'));
/** The browser has drawn a picture of that size. */
async function loaded(img: HTMLImageElement, w: number, hgt: number) {
  Object.defineProperty(img, 'naturalWidth', { value: w, configurable: true });
  Object.defineProperty(img, 'naturalHeight', { value: hgt, configurable: true });
  await act(async () => { img.dispatchEvent(new Event('load')); });
}

test('changed: before and now side by side, each with its size and dimensions; overlaid, a slider that moves the line', async () => {
  const before = await blobOf(png('before'));
  const after = await blobOf(png('after, bigger'));
  await draw({ name: 'chart.png', status: 'M', version: 'v1', loadBefore: async () => before, loadAfter: async () => after });
  assert.deepEqual(buttons(box).map((b) => text(b)), [tr('files.imgSide'), tr('files.imgOverlay')]);
  assert.equal(button(box, tr('files.imgSide')).getAttribute('aria-checked'), 'true');
  assert.deepEqual(Array.from(box.querySelectorAll('figcaption')).map((c) => text(c)), [tr('files.imgBefore'), tr('files.imgNow')]);
  assert.deepEqual(imgs().map((i) => i.getAttribute('alt')), [`chart.png · ${tr('files.imgBefore')}`, `chart.png · ${tr('files.imgNow')}`]);
  // Only from a blob:, never as markup in the page.
  assert.ok(imgs().every((i) => i.getAttribute('src')!.startsWith('blob:')));
  assert.equal(box.querySelector('svg'), null);
  await loaded(imgs()[0]!, 4, 3);
  await loaded(imgs()[1]!, 8, 6);
  assert.deepEqual(Array.from(box.querySelectorAll('.imgcmp-facts')).map((f) => text(f)), ['4 × 3 px · 14 B', '8 × 6 px · 21 B']);

  await act(async () => { button(box, tr('files.imgOverlay')).click(); });
  await flush();
  const range = box.querySelector<HTMLInputElement>('input[type="range"]')!;
  assert.ok(range, 'a slider');
  assert.equal(range.getAttribute('aria-label'), tr('files.imgSlider'));
  assert.equal(range.getAttribute('aria-valuetext'), tr('files.imgSliderAt', { n: 50 }));
  assert.ok(range.tabIndex >= 0 && !range.disabled, 'reached with the keyboard, as any range');
  const over = box.querySelector<HTMLImageElement>('.imgcmp-over')!;
  assert.match(over.style.clipPath, /inset\(0(px)? 0(px)? 0(px)? 50%\)/);
  await act(async () => { range.value = '30'; range.dispatchEvent(new Event('input', { bubbles: true })); });
  assert.match(over.style.clipPath, /30%/);
  assert.equal(box.querySelector<HTMLElement>('.imgcmp-line')!.style.left, '30%');
  assert.equal(range.getAttribute('aria-valuetext'), tr('files.imgSliderAt', { n: 30 }));
  // The dimensions were already known: both still say them.
  assert.deepEqual(Array.from(box.querySelectorAll('.imgcmp-facts-row span')).map((s) => text(s)), ['4 × 3 px · 14 B', '8 × 6 px · 21 B']);
});

test('new: only now, with its label, and git is never asked; deleted: only before; the same bytes: «sin cambios», as text', async () => {
  let asked = 0;
  const now = await blobOf(png('now'));
  await draw({ name: 'new.png', status: 'A', version: 'a', loadBefore: async () => { asked++; return now; }, loadAfter: async () => now });
  assert.equal(asked, 0);
  assert.equal(text(box.querySelector('.imgcmp-note')), tr('files.imgAdded'));
  assert.deepEqual(Array.from(box.querySelectorAll('figcaption')).map((c) => text(c)), [tr('files.imgNow')]);
  assert.equal(box.querySelector('input[type="range"]'), null);

  await draw({ name: 'gone.png', status: 'D', version: 'd', loadBefore: async () => now, loadAfter: async () => { throw new Error('never asked'); } });
  assert.equal(text(box.querySelector('.imgcmp-note')), tr('files.imgDeleted'));
  assert.deepEqual(Array.from(box.querySelectorAll('figcaption')).map((c) => text(c)), [tr('files.imgBefore')]);

  const { ApiError } = await import('../web/src/api.ts');
  // Changed for git's status, but HEAD does not have it (added to the index): shown as new.
  await draw({ name: 'staged.png', status: 'M', version: 's', loadBefore: async () => { throw new ApiError(404, 'not-in-head', null); }, loadAfter: async () => now });
  assert.equal(text(box.querySelector('.imgcmp-note')), tr('files.imgAdded'));

  const a = await blobOf(png('same'));
  const b = await blobOf(png('same'));
  await draw({ name: 'touched.png', status: 'M', version: 't', loadBefore: async () => a, loadAfter: async () => b });
  assert.equal(text(box), tr('files.noChanges'));

  // One side that could not be shown says why, and the other is still there.
  await draw({ name: 'x.png', status: 'M', version: 'x', loadBefore: async () => { throw new ApiError(413, 'too-big', null); }, loadAfter: async () => now });
  assert.equal(imgs().length, 1);
  assert.match(text(box), /too-big/);
});

test('a picture that arrives after the view went (another file opened) makes no blob: URL; «unavailable» has its own words; an SVG without a size says only its weight', async () => {
  const slow = later<Blob>();
  const now = await blobOf(png('now'));
  await draw({ name: 'a.png', status: 'M', version: 'a', loadBefore: () => slow.promise, loadAfter: async () => now });
  const made = urls;
  const gone = revoked;
  await act(async () => { render(null, box); });
  slow.resolve(await blobOf(png('late')));
  await flush();
  // The one made for «now» before was revoked with the view; none was made for the late one.
  assert.equal(urls - made, 0);
  assert.equal(revoked - gone, 1);

  const { ApiError } = await import('../web/src/api.ts');
  await draw({ name: 'b.png', status: 'M', version: 'b', loadBefore: async () => { throw new ApiError(502, 'unavailable', null); }, loadAfter: async () => now });
  assert.match(text(box), new RegExp(tr('files.imgUnavailable').slice(0, 20)));

  await draw({ name: 'c.svg', status: 'M', version: 'c', loadBefore: async () => blobOf(png('x')), loadAfter: async () => now });
  await loaded(imgs()[0]!, 0, 0);
  await loaded(imgs()[1]!, 8, 6);
  assert.deepEqual(Array.from(box.querySelectorAll('.imgcmp-facts')).map((f) => text(f)), ['9 B', '8 × 6 px · 11 B']);
});

const BASE = '/api/panel/session/s1';
const imageFile = (path: string): FileOpened => ({ path, text: null, binary: true, tooBig: false, size: 20, etag: 'e1', preview: 'image', openable: true, sniffed: null, wrongType: false, encoding: 'utf-8', damaged: false });

test('Ficheros: a changed picture opens in its viewer with «Cambios» a click away, from git/view and fs/view; one deleted from disk shows the last commit', async () => {
  server.routes[`GET ${BASE}/fs/list`] = { writable: true, entries: [{ name: 'chart.png', path: 'chart.png', kind: 'file', size: 20 }] };
  server.routes[`GET ${BASE}/git/status`] = { writable: true, branch: 'main', upstream: null, ahead: 0, behind: 0, files: [
    { path: 'chart.png', index: '.', worktree: 'M', untracked: false }, { path: 'gone.png', index: '.', worktree: 'D', untracked: false },
  ] };
  server.routes[`GET ${BASE}/fs/file`] = (c: { query: URLSearchParams }) => (c.query.get('path') === 'chart.png' ? imageFile('chart.png') : failure(404, 'not-found'));
  server.routes[`GET ${BASE}/fs/meta`] = { size: 20, mtimeMs: 1 };
  server.routes[`GET ${BASE}/fs/view`] = () => picture(png('after'));
  server.routes[`GET ${BASE}/git/view`] = () => picture(png('before'));
  await act(async () => { render(h(FilesPanel, { kind: 'session', id: 's1', writable: true, roReason: null, sessionName: 'S' }), box); });
  await flush();
  await act(async () => { openFile.value = { path: 'chart.png' }; });
  await flush();
  // The viewer first, as any picture.
  assert.ok(box.querySelector('.image-view img'));
  assert.equal(server.to(`GET ${BASE}/git/view`).length, 0);
  const changes = () => box.querySelector<HTMLButtonElement>(`.bt-reader-actions [aria-label="${tr('files.changes')}"]`)!;
  await act(async () => { changes().click(); });
  await flush();
  assert.equal(server.to(`GET ${BASE}/git/view`).length, 1);
  assert.equal(server.to(`GET ${BASE}/git/view`)[0]!.query.get('path'), 'chart.png');
  assert.equal(server.to(`GET ${BASE}/git/diff`).length, 0, 'never a text diff of a picture');
  assert.equal(box.querySelectorAll('.imgcmp-side img').length, 2);
  await act(async () => { changes().click(); });
  await flush();
  assert.ok(box.querySelector('.image-view img'), '«Cambios» off goes back to the viewer');

  // Deleted from disk (opened from Control de versiones): only the last commit's.
  await act(async () => { openFile.value = { path: 'gone.png' }; });
  await flush();
  assert.equal(text(box.querySelector('.bt-reader-title')), 'gone.png');
  assert.equal(text(box.querySelector('.imgcmp-note')), tr('files.imgDeleted'));
  assert.equal(box.querySelectorAll('.imgcmp-side img').length, 1);
  assert.equal(server.to(`GET ${BASE}/git/view`).at(-1)!.query.get('path'), 'gone.png');

  // Control de versiones off: no «Cambios» for a picture, nothing asked to git.
  appState.value = stateOf({ lang: 'es', modules: { profile: 'office', start: 'chat', on: [], ask: false } as never });
  await act(async () => { openFile.value = { path: 'chart.png' }; });
  await flush();
  assert.ok(!buttons(box).some((b) => text(b) === tr('files.changes') || b.getAttribute('aria-label') === tr('files.changes')));
  appState.value = stateOf({ lang: 'es' });
});
