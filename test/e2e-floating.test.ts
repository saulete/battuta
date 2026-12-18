import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn, type Page } from './browser.ts';

/**
 * Menus and tooltips float in a layer of their own (web/src/design/floating.ts): in a real browser
 * a menu opened from a narrow bar grows no scroll bar in any box around it, stays inside the window,
 * and nothing (the header above all) is drawn over it. The model menu of Nueva sesión, near the top,
 * opens downwards instead of under the header; the collapsed rail's «+» shows its name beside it.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

/** How far every box around `sel` overflows (what it would scroll), to compare before and after a menu opens. */
const scrollSizes = (sel: string) => `(() => {
  const out = [];
  for (let el = document.querySelector(${JSON.stringify(sel)})?.parentElement; el; el = el.parentElement) {
    out.push(Math.max(0, el.scrollWidth - el.clientWidth) + 'x' + Math.max(0, el.scrollHeight - el.clientHeight));
  }
  return out;
})()`;

interface Placed { top: number; bottom: number; left: number; right: number; vw: number; vh: number; covered: boolean; side: string | null; sheet: boolean; why: Record<string, unknown> }
const placed = (sel: string) => `(() => {
  const el = document.querySelector(${JSON.stringify(sel)});
  const r = el.getBoundingClientRect();
  // What the browser draws at the menu's centre and near its top: the menu, not the header nor a bar.
  const pts = [[r.left + r.width / 2, r.top + r.height / 2], [r.left + r.width / 2, r.top + 4]];
  const covered = pts.some(([x, y]) => { const at = document.elementFromPoint(x, y); return !at || !el.contains(at); });
  // What placed it, said in a failure: the place the script gave it, whether it is in the top layer, how it is positioned.
  const why = { styleTop: el.style.top, styleLeft: el.style.left, popoverOpen: el.matches(':popover-open'), position: getComputedStyle(el).position, count: document.querySelectorAll(${JSON.stringify(sel)}).length };
  return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, vw: innerWidth, vh: innerHeight, covered, side: el.dataset.side ?? null, sheet: el.hasAttribute('data-sheet'), why };
})()`;

async function openMenu(page: Page, trigger: string, panel: string): Promise<{ before: string[]; after: string[]; at: Placed }> {
  await page.waitFor(`document.querySelector(${JSON.stringify(trigger)})`, trigger);
  const before = await page.eval<string[]>(scrollSizes(trigger));
  await page.eval(`document.querySelector(${JSON.stringify(trigger)}).click()`);
  await page.waitFor(`document.querySelector(${JSON.stringify(`${panel}[data-floating="open"]`)})`, `${panel} open`);
  // Placed again on the next frame if anything moved: wait until two reads agree.
  await page.waitFor(`(() => { const a = JSON.stringify(document.querySelector(${JSON.stringify(panel)}).getBoundingClientRect()); return new Promise((ok) => requestAnimationFrame(() => ok(a === JSON.stringify(document.querySelector(${JSON.stringify(panel)}).getBoundingClientRect())))); })()`, `${panel} still`);
  const after = await page.eval<string[]>(scrollSizes(trigger));
  const at = await page.eval<Placed>(placed(panel));
  return { before, after, at };
}

const inside = (p: Placed) => p.top >= 0 && p.left >= 0 && p.bottom <= p.vh + 0.5 && p.right <= p.vw + 0.5;

test('a menu floats above everything, inside the window, and grows no scroll bar (computer)', { skip, timeout: 300_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1440, 900);
  const page = b.page;
  try {
    const proj = await s.project();
    const sid = await s.session(proj, 'hola');
    // The rail starts expanded; this test is about the collapsed one, whose «+» shows its name as a tooltip.
    assert.equal((await s.post('/api/ui', { sidebar: { collapsed: true, width: 250 } })).status, 204);
    await signIn(page, s);

    // Nueva sesión: the box sits near the top, so its model menu opens downwards, never under the header.
    await goTo(page, '#/new');
    const fresh = await openMenu(page, '.bt-model-btn', '.bt-model-popover');
    assert.deepEqual(fresh.after, fresh.before, 'no box around it scrolls for it');
    assert.ok(inside(fresh.at), `inside the window: ${JSON.stringify(fresh.at)}`);
    assert.equal(fresh.at.covered, false, 'nothing drawn over it');
    const headerBottom = await page.eval<number>(`document.querySelector('.bt-topbar').getBoundingClientRect().bottom`);
    assert.ok(fresh.at.top >= headerBottom, `below the header, not over it: ${JSON.stringify(fresh.at)} header ${headerBottom}`);
    await page.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await page.waitFor(`!document.querySelector('.bt-model-popover')`, 'the model menu closed');

    // A session: its box at the bottom, the menu opens upwards over the chat.
    await goTo(page, `#/session/${sid}`);
    const inSession = await openMenu(page, '.bt-composer-bar .bt-model-btn', '.bt-model-popover');
    assert.deepEqual(inSession.after, inSession.before, 'no box around it scrolls for it');
    assert.ok(inside(inSession.at), `inside the window: ${JSON.stringify(inSession.at)}`);
    assert.equal(inSession.at.covered, false, 'nothing drawn over it');
    assert.equal(inSession.at.side, 'top');
    await page.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await page.waitFor(`!document.querySelector('.bt-model-popover')`, 'the model menu closed');

    // The collapsed rail's «+»: its name beside it, to the right, not above under the header.
    await page.waitFor(`document.querySelector('.bt-rail.is-collapsed .bt-rail-new')`, 'the collapsed rail');
    await page.eval(`document.querySelector('.bt-rail-new').dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))`);
    await page.waitFor(`document.querySelector('.ds-tooltip')`, 'the «+» tooltip');
    const tip = await page.eval<{ left: number; top: number; railRight: number; text: string }>(`(() => {
      const t = document.querySelector('.ds-tooltip').getBoundingClientRect();
      return { left: t.left, top: t.top, railRight: document.querySelector('.bt-rail-new').getBoundingClientRect().right, text: document.querySelector('.ds-tooltip').textContent };
    })()`);
    assert.equal(tip.text, 'Nueva sesión');
    assert.ok(tip.left >= tip.railRight && tip.top >= 0, `beside the button: ${JSON.stringify(tip)}`);
  } finally {
    await b.close();
    await s.close();
  }
});

test('on a phone the model menu is a sheet from the bottom, inside the window', { skip, timeout: 300_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 390, 844);
  const page = b.page;
  try {
    const proj = await s.project();
    const sid = await s.session(proj, 'hola');
    await signIn(page, s);
    await goTo(page, `#/session/${sid}`);
    const m = await openMenu(page, '.bt-composer-bar .bt-model-btn', '.bt-model-popover');
    assert.equal(m.at.sheet, true, 'a sheet');
    assert.ok(inside(m.at), `inside the window: ${JSON.stringify(m.at)}`);
    assert.equal(m.at.covered, false, 'nothing drawn over it');
    assert.deepEqual(m.after, m.before, 'no box around it scrolls for it');
  } finally {
    await b.close();
    await s.close();
  }
});
