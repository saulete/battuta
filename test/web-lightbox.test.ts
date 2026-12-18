import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { dom, fakeServer, settle, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { FIT, MAX_SCALE, zoomTo, wheelScale, panBy, keepInside } from '../web/src/zoom.ts';
import { SHOW_FILE_TOOL, shownLine } from '../src/shared/show-file.ts';

/**
 * A picture of the chat in large: from a `show_file` card, over all of Battuta,
 * with the picture the card already read. Drawn in jsdom against a fake server; made-up files only.
 */
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, openFile, route, routeId } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Lightbox } = await import('../web/src/components/Lightbox.tsx');
const { ShownFileCard } = await import('../web/src/components/ShownFileCard.tsx');
appState.value = stateOf({ lang: 'es' });

let urls = 0;
URL.createObjectURL = () => `blob:http://127.0.0.1/${++urls}`;
URL.revokeObjectURL = () => {};
const picture = () => new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { status: 200, headers: { 'content-type': 'image/png' } });

const box = document.createElement('div');
document.body.append(box);
async function flush() { for (let i = 0; i < 4; i++) await act(async () => { await settle(); }); }
afterEach(async () => { await act(async () => { render(null, box); }); openFile.value = null; server.calls.length = 0; });

const dialog = () => document.body.querySelector<HTMLElement>('.lightbox');
const img = () => dialog()!.querySelector<HTMLImageElement>('.lightbox-img')!;
const stage = () => dialog()!.querySelector<HTMLElement>('.lightbox-stage')!;
const scaleOf = () => Number(/scale\(([\d.]+)\)/.exec(img().style.transform)?.[1] ?? 'NaN');
function pointer(target: Element, type: string, x: number, y: number, id = 1) {
  const e = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y });
  Object.defineProperty(e, 'pointerId', { value: id });
  target.dispatchEvent(e);
}
// As a browser does: the pointer down and up, then the click.
const tap = async (target: Element, x = 10, y = 10) => act(async () => { pointer(target, 'pointerdown', x, y); pointer(target, 'pointerup', x, y); target.dispatchEvent(new MouseEvent('click', { bubbles: true })); });

test('the zoom: fitted is centred, the point under the pointer stays, between fitted and 8×', () => {
  const c = { x: 500, y: 400 };
  const v = zoomTo(FIT, 2, { x: 600, y: 400 }, c);
  assert.deepEqual(v, { scale: 2, x: -100, y: 0 }, 'the point 100 px right of the centre stays at 600');
  assert.deepEqual(zoomTo(v, 0.5, { x: 1, y: 1 }, c), FIT, 'below fitted: fitted and centred');
  assert.equal(zoomTo(v, 100, c, c).scale, MAX_SCALE);
  assert.ok(wheelScale(1, -100) > 1 && wheelScale(2, 100) < 2);
  assert.deepEqual(panBy(FIT, 30, 30), FIT, 'fitted, it does not move');
  assert.deepEqual(panBy(v, 10, -5), { scale: 2, x: -90, y: -5 });
  // Kept on the screen: 400×300 fitted at 2× in 1000×500 can move 0 sideways (800 < 1000) and 50 up or down.
  assert.deepEqual(keepInside({ scale: 2, x: 300, y: -400 }, { w: 400, h: 300 }, { w: 1000, h: 500 }), { scale: 2, x: 0, y: -50 });
  assert.deepEqual(keepInside({ scale: 1, x: 5, y: 5 }, { w: 400, h: 300 }, { w: 1000, h: 500 }), FIT);
});

test('the lightbox: over everything, focus on ×; wheel and click zoom; a click around it or Esc closes, and Esc does nothing else', async () => {
  let closed = 0;
  let opened = 0;
  const before = document.createElement('button');
  document.body.append(before);
  before.focus();
  await act(async () => { render(h(Lightbox, { src: 'blob:x', alt: 'Ventas de octubre', onClose: () => closed++, onOpen: () => opened++ }), box); });
  assert.ok(dialog(), 'drawn on the body, not inside the chat');
  assert.equal(dialog()!.parentElement, document.body);
  assert.equal(dialog()!.getAttribute('aria-modal'), 'true');
  assert.equal(img().getAttribute('src'), 'blob:x', 'the picture the card read: nothing read again');
  assert.equal(document.activeElement?.getAttribute('aria-label'), 'Cerrar');
  // The wheel zooms in, and back out to fitted.
  await act(async () => { stage().dispatchEvent(new dom.window.WheelEvent('wheel', { deltaY: -200, bubbles: true, cancelable: true })); });
  assert.ok(scaleOf() > 1);
  await act(async () => { for (let i = 0; i < 10; i++) stage().dispatchEvent(new dom.window.WheelEvent('wheel', { deltaY: 400, bubbles: true, cancelable: true })); });
  assert.equal(scaleOf(), 1);
  // A click on the picture zooms, a drag moves it, another click fits it again.
  await tap(img());
  assert.equal(scaleOf(), 2.5);
  await act(async () => { pointer(img(), 'pointerdown', 10, 10); pointer(img(), 'pointermove', 60, 30); pointer(img(), 'pointerup', 60, 30); });
  assert.equal(scaleOf(), 2.5, 'a drag is not a click');
  assert.match(img().style.transform, /translate\(/);
  await tap(img());
  assert.equal(scaleOf(), 1);
  assert.equal(closed, 0);
  // «Abrir en Ficheros».
  await act(async () => { [...dialog()!.querySelectorAll('button')].find((b) => b.textContent === 'Abrir en Ficheros')!.click(); });
  assert.equal(opened, 1);
  // Around the picture: closes.
  await tap(stage());
  assert.equal(closed, 1);
  // Esc: closes, and no other listener of the page sees it (the session's «Esc stops the turn»).
  let seen = 0;
  const other = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) seen++; };
  window.addEventListener('keydown', other);
  await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
  window.removeEventListener('keydown', other);
  assert.equal(closed, 2);
  assert.equal(seen, 0);
  await act(async () => { render(null, box); });
  assert.equal(dialog(), null);
  assert.notEqual(document.activeElement, before, 'gone to Files: focus is not sent back to the chat');
  // Closed without going anywhere: focus back where it was.
  before.focus();
  await act(async () => { render(h(Lightbox, { src: 'blob:x', alt: 'x', onClose: () => {} }), box); });
  assert.notEqual(document.activeElement, before);
  await act(async () => { render(null, box); });
  assert.equal(document.activeElement, before, 'focus back where it was');
  before.remove();
});

test('two fingers pinch; going back to one finger is never a click', async () => {
  await act(async () => { render(h(Lightbox, { src: 'blob:y', alt: 'x', onClose: () => { throw new Error('closed'); } }), box); });
  await act(async () => {
    pointer(stage(), 'pointerdown', 100, 100, 1);
    pointer(stage(), 'pointerdown', 200, 100, 2);
    pointer(stage(), 'pointermove', 250, 100, 2);
  });
  assert.equal(scaleOf(), 1.5, 'the fingers 1.5 times as far apart');
  await act(async () => { pointer(stage(), 'pointerup', 250, 100, 2); pointer(stage(), 'pointerup', 100, 100, 1); });
  assert.equal(scaleOf(), 1.5);
  assert.equal(dialog()!.querySelectorAll('button').length, 1, 'no «Abrir en Ficheros» when not given');
  // A third finger, then one of the first two lifts: the pinch starts again from the two left, no jump.
  await act(async () => { render(null, box); });
  await act(async () => { render(h(Lightbox, { src: 'blob:y', alt: 'x', onClose: () => {} }), box); });
  await act(async () => {
    pointer(stage(), 'pointerdown', 100, 100, 1);
    pointer(stage(), 'pointerdown', 200, 100, 2);
    pointer(stage(), 'pointerdown', 300, 100, 3);
    pointer(stage(), 'pointerup', 100, 100, 1);
    pointer(stage(), 'pointermove', 200, 100, 2);
  });
  assert.equal(scaleOf(), 1, 'fingers 2 and 3, as far apart as when they started');
});

test('while open, the page behind gets no key; ⌘+ stays the browser’s; a right click does nothing', async () => {
  let closed = 0;
  await act(async () => { render(h(Lightbox, { src: 'blob:z', alt: 'x', onClose: () => closed++ }), box); });
  const seen: string[] = [];
  const page = (e: KeyboardEvent) => seen.push(e.key);
  window.addEventListener('keydown', page);
  document.addEventListener('keydown', page);
  const key = (k: string, more: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more });
    document.activeElement!.dispatchEvent(e);
    return e;
  };
  await act(async () => { key('j'); key('k', { metaKey: true }); });
  assert.deepEqual(seen, [], 'no J for «next», no ⌘K for the palette under it');
  let e!: KeyboardEvent;
  await act(async () => { e = key('+', { metaKey: true }); });
  assert.equal(e.defaultPrevented, false, 'the browser zooms the page');
  assert.equal(scaleOf(), 1);
  await act(async () => { e = key('+'); });
  assert.equal(e.defaultPrevented, true);
  assert.equal(scaleOf(), 1.25);
  await act(async () => { key('0'); });
  assert.equal(scaleOf(), 1);
  window.removeEventListener('keydown', page);
  document.removeEventListener('keydown', page);
  // Right click around it: not a click.
  await act(async () => {
    for (const type of ['pointerdown', 'pointerup']) { const m = new MouseEvent(type, { bubbles: true, button: 2, clientX: 5, clientY: 5 }); Object.defineProperty(m, 'pointerId', { value: 9 }); stage().dispatchEvent(m); }
  });
  assert.equal(closed, 0);
  // Zoomed, a click around it fits it again first; then it closes.
  await tap(img());
  assert.equal(scaleOf(), 2.5);
  await tap(stage());
  assert.equal(scaleOf(), 1);
  assert.equal(closed, 0);
  await tap(stage());
  assert.equal(closed, 1);
});

test('a show_file picture opens in large; «Abrir en Ficheros» there goes to the session’s Ficheros', async () => {
  route.value = 'session';
  routeId.value = 's1';
  server.routes['GET /api/panel/session/s1/fs/view'] = () => picture();
  const item = { kind: 'tool' as const, id: 't1', name: SHOW_FILE_TOOL, input: { path: 'out/chart.png', caption: 'Ventas' }, running: false, result: { text: `${shownLine({ scope: 'session', kind: 'image', size: 4, path: 'out/chart.png' })}\nshown`, isError: false } };
  await act(async () => { render(h(ShownFileCard, { item, cwd: '/w/p', projectPath: '/w/p', sessionId: 's1' }), box); });
  await flush();
  assert.equal(server.to('GET /api/panel/session/s1/fs/view').length, 1);
  const pic = box.querySelector<HTMLButtonElement>('.shown-picture')!;
  assert.equal(pic.title, 'Ver en grande');
  await act(async () => { pic.click(); });
  assert.ok(dialog(), 'in large');
  assert.equal(img().getAttribute('src'), box.querySelector('.shown-picture img')!.getAttribute('src'), 'the same picture, read once');
  assert.equal(server.to('GET /api/panel/session/s1/fs/view').length, 1);
  await act(async () => { [...dialog()!.querySelectorAll('button')].find((b) => b.textContent === 'Abrir en Ficheros')!.click(); });
  assert.equal(dialog(), null);
  assert.deepEqual(openFile.value, { path: 'out/chart.png', to: 'session:s1' });
  assert.equal(location.hash, '#/session/s1/files');
});
