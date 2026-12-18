import { test } from 'node:test';
import assert from 'node:assert/strict';
import { button, fakeServer, settle, stateOf, stubModule, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * «+ otra terminal» in jsdom: the strip of terminals of a project, against a stand-in
 * xterm.js and a WebSocket the test answers by hand. No shell anywhere.
 */
stubModule('@xterm/xterm', `export class Terminal {
  constructor() { this.cols = 80; this.rows = 24; }
  loadAddon() {} open() {} focus() {} write() {} dispose() {}
  onData() { return { dispose() {} }; } onResize() { return { dispose() {} }; }
}`);
stubModule('@xterm/addon-fit', 'export class FitAddon { fit() {} }');

/** Each WebSocket the page opens: its address, whether the page closed it, and how to answer it. */
class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  closedByPage = false;
  binaryType = '';
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;
  readonly url: string;
  constructor(url: string) { this.url = url; FakeSocket.all.push(this); }
  send() {}
  close() { this.closedByPage = true; }
  ready() { this.readyState = 1; this.onopen?.(); this.onmessage?.({ data: JSON.stringify({ type: 'ready' }) }); }
  exit() { this.onmessage?.({ data: JSON.stringify({ type: 'exit' }) }); this.onclose?.({ code: 1000, reason: '' }); }
  refuse(code: number, reason: string) { this.onclose?.({ code, reason }); }
}
Object.assign(globalThis, { WebSocket: FakeSocket });

fakeServer(EMPTY_STATE_ROUTES);
const { appState, t } = await import('../web/src/store.ts');
const { userActed } = await import('../web/src/user-acted.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { TerminalTabs, freeNumber } = await import('../web/src/panels/TerminalTabs.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;

const box = document.createElement('div');
document.body.append(box);
const tabs = () => Array.from(box.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
const panels = () => Array.from(box.querySelectorAll<HTMLElement>('[role="tabpanel"]'));
const visible = () => panels().filter((p) => !p.hidden);
const live = () => FakeSocket.all.filter((s) => !s.closedByPage);
const wait = async () => { await act(async () => { await settle(20); }); };
const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); await wait(); };
const key = async (el: HTMLElement, k: string) => { await act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); }); await wait(); };
const mount = async () => { FakeSocket.all = []; await act(async () => { render(h(TerminalTabs, { kind: 'project', id: 'p1' }), box); }); await wait(); };
const unmount = async () => { await act(async () => { render(null, box); }); };

test('freeNumber: the lowest free one, from a number up, never past 9', () => {
  assert.equal(freeNumber([]), 1);
  assert.equal(freeNumber([1, 2, 4]), 3);
  assert.equal(freeNumber([1, 2], 2), 3);
  assert.equal(freeNumber([1, 2, 3, 4, 5, 6, 7, 8, 9]), null);
  assert.equal(freeNumber([], 10), null);
});

test('opened by the address: one tab waiting for «Abrir la terminal», no socket', async () => {
  userActed.value = false;
  await mount();
  assert.deepEqual(tabs().map((b) => text(b)), [tr('terminal.tab', { n: 1 })]);
  assert.ok(button(box, tr('terminal.open')));
  assert.equal(FakeSocket.all.length, 0, 'no WebSocket until asked');
  await unmount();
});

test('«Otra terminal» opens terminal 2 by its number; switching keeps both; × closes only that one', async () => {
  userActed.value = true;
  await mount();
  assert.equal(FakeSocket.all.length, 1);
  assert.match(FakeSocket.all[0]!.url, /\/api\/terminal\/project\/p1\/1$/);
  FakeSocket.all[0]!.ready();
  await click(button(box, tr('terminal.another')));
  await click(button(box, tr('terminal.another')));
  assert.deepEqual(FakeSocket.all.map((s) => s.url.split('/').pop()), ['1', '2', '3']);
  assert.deepEqual(tabs().map((b) => text(b)), [1, 2, 3].map((n) => tr('terminal.tab', { n })));
  assert.equal(tabs()[2]!.getAttribute('aria-selected'), 'true', 'the new one is in front');
  assert.equal(visible().length, 1);
  // Switching hides, never closes.
  await click(tabs()[0]!);
  assert.equal(tabs()[0]!.getAttribute('aria-selected'), 'true');
  assert.equal(visible()[0]!.getAttribute('aria-labelledby'), tabs()[0]!.id);
  assert.equal(live().length, 3, 'all three alive');
  // × on terminal 2: only its socket closes.
  const x2 = box.querySelectorAll<HTMLButtonElement>('.ttabs-band .ds-ctab-x')[1]!;
  await click(x2);
  assert.deepEqual(tabs().map((b) => text(b)), [1, 3].map((n) => tr('terminal.tab', { n })));
  assert.deepEqual(FakeSocket.all.map((s) => s.closedByPage), [false, true, false]);
  // A new one takes the free number.
  await click(button(box, tr('terminal.another')));
  assert.match(FakeSocket.all.at(-1)!.url, /\/2$/);
  // Leaving the page closes every one.
  await unmount();
  assert.equal(live().length, 0, 'none left open');
});

test('a shell that ends says «terminó» in its tab and opens again from its panel', async () => {
  userActed.value = true;
  await mount();
  FakeSocket.all[0]!.ready();
  await wait();
  await act(async () => { FakeSocket.all[0]!.exit(); });
  await wait();
  assert.ok(text(tabs()[0]).includes(tr('terminal.ended')));
  await click(button(box, tr('terminal.again')));
  assert.equal(FakeSocket.all.length, 2);
  assert.match(FakeSocket.all[1]!.url, /\/1$/, 'the same number');
  FakeSocket.all[1]!.ready();
  await wait();
  assert.ok(!text(tabs()[0]).includes(tr('terminal.ended')));
  await unmount();
});

test('five at most: «Otra terminal» is off and says so; the server’s refusal is shown too', async () => {
  userActed.value = true;
  await mount();
  for (let i = 0; i < 4; i++) await click(button(box, tr('terminal.another')));
  assert.equal(tabs().length, 5);
  assert.equal(button(box, tr('terminal.another')).disabled, true);
  assert.ok(text(box).includes(tr('terminal.full', { max: 5 })));
  // Another window already holds five here: the server refuses, and the page says why.
  await act(async () => { FakeSocket.all[4]!.refuse(4429, 'limit-scope'); });
  await wait();
  assert.ok(text(visible()[0]).includes(tr('terminal.limitProject', { max: 5 })));
  await unmount();
  await mount();
  await act(async () => { FakeSocket.all[0]!.refuse(4429, 'limit-all'); });
  await wait();
  assert.ok(text(visible()[0]).includes(tr('terminal.limitAll', { max: 20 })));
  await unmount();
});

test('a number taken in another window moves on to the next free one', async () => {
  userActed.value = true;
  await mount();
  await act(async () => { FakeSocket.all[0]!.refuse(4409, 'busy'); });
  await wait();
  assert.match(FakeSocket.all.at(-1)!.url, /\/2$/);
  assert.deepEqual(tabs().map((b) => text(b)), [tr('terminal.tab', { n: 2 })]);
  await unmount();
});

test('the keyboard: ←/→, Inicio and Fin move; Supr closes and the focus stays in the strip', async () => {
  userActed.value = true;
  await mount();
  await click(button(box, tr('terminal.another')));
  await click(button(box, tr('terminal.another')));
  const [t1] = tabs();
  await click(t1!);
  assert.equal(tabs().filter((b) => b.tabIndex === 0).length, 1, 'one tab in the Tab order');
  await key(tabs()[0]!, 'ArrowRight');
  assert.equal(tabs()[1]!.getAttribute('aria-selected'), 'true');
  await key(tabs()[1]!, 'End');
  assert.equal(tabs()[2]!.getAttribute('aria-selected'), 'true');
  await key(tabs()[2]!, 'Home');
  assert.equal(tabs()[0]!.getAttribute('aria-selected'), 'true');
  await key(tabs()[0]!, 'ArrowLeft');
  assert.equal(tabs()[2]!.getAttribute('aria-selected'), 'true', 'round the end');
  await key(tabs()[2]!, 'Delete');
  assert.equal(tabs().length, 2);
  assert.equal(document.activeElement, tabs()[1], 'the focus goes to the one open now');
  assert.equal(live().length, 2);
  await unmount();
});
