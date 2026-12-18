import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn, type Page } from './browser.ts';

/**
 * The tabs as a real browser draws them. Page tabs (`PageTabs`) keep their words as far from the
 * line above as from their own underline, not glued to the top. The tabs of open files and of the
 * Terminal are one piece: the name sits level with its ×. The work tabs of a session (`WorkTabs`)
 * never grow a scroll bar under the mouse; at 390 px they are icons, with no scroll bar, the work bar
 * keeps its × on screen and the arrows walk them; at 1440 px the open one keeps its name.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

interface TabGaps { top: number; bottom: number }
/** The active page tab: from the strip's top edge to its words, and from its words to its underline. */
const pageTabGaps = (strip: string) => `(() => {
  const nav = document.querySelector(${JSON.stringify(strip)});
  const tab = nav.querySelector('.ds-page-tab.is-active') ?? nav.querySelector('.ds-page-tab');
  const r = document.createRange();
  r.selectNodeContents(tab.querySelector('span'));
  const text = r.getBoundingClientRect();
  const navTop = nav.getBoundingClientRect().top;
  const line = tab.getBoundingClientRect().bottom - parseFloat(getComputedStyle(tab, '::after').height || '2');
  return { top: Math.round(text.top - navTop), bottom: Math.round(line - text.bottom) };
})()`;

async function gapsOn(page: Page, hash: string, strip: string): Promise<TabGaps> {
  await goTo(page, hash);
  await page.waitFor(`document.querySelector(${JSON.stringify(`${strip} .ds-page-tab`)})`, `${strip} on ${hash}`);
  return page.eval<TabGaps>(pageTabGaps(strip));
}

test('page tabs keep their words in the middle of their strip, away from the line above', { skip, timeout: 300_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1440, 900);
  const page = b.page;
  try {
    await signIn(page, s);
    for (const [hash, strip] of [['#/recipes', '.ds-page-tabs']] as const) {
      const g = await gapsOn(page, hash, strip);
      assert.ok(g.top >= 8, `${hash}: ${g.top} px from the line above (at least 8): ${JSON.stringify(g)}`);
      assert.ok(Math.abs(g.top - g.bottom) <= 2, `${hash}: as far from the top as from the underline: ${JSON.stringify(g)}`);
    }
  } finally {
    await b.close();
    await s.close();
  }
});

interface StripFit { scrollH: number; clientH: number; lineTop: number; lineBottom: number; boxTop: number; boxBottom: number }
/** Every page-tab strip on screen: what it would scroll, and where the active tab's underline sits inside its box. */
const strips = `[...document.querySelectorAll('.ds-page-tabs')].map((nav) => {
  const tab = nav.querySelector('.ds-page-tab.is-active') ?? nav.querySelector('.ds-page-tab');
  const r = tab.getBoundingClientRect();
  const after = getComputedStyle(tab, '::after');
  const h = parseFloat(after.height) || 0;
  const bottom = parseFloat(after.bottom) || 0;
  const n = nav.getBoundingClientRect();
  const top = n.top + nav.clientTop;
  return { scrollH: nav.scrollHeight, clientH: nav.clientHeight, lineTop: r.bottom - bottom - h, lineBottom: r.bottom - bottom, boxTop: top, boxBottom: top + nav.clientHeight };
})`;

test('no page-tab strip scrolls up and down, with a line under it or without, and its underline shows whole', { skip, timeout: 300_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1440, 900);
  const page = b.page;
  try {
    const proj = await s.project();
    await writeFile(join(proj, 'informe.md'), '# Informe\n\nTexto.\n');
    // A document shown, so Entregables has something and draws its views.
    await s.session(proj, 'show informe.md');
    const projects = await s.get<{ id: string; path: string }[]>('/api/projects');
    const pid = projects.find((p) => p.path === proj)!.id;
    await signIn(page, s);
    // The columns (no line of their own: the head draws it) and a page with its line (the project's).
    for (const hash of ['#/deliverables', '#/recipes', `#/project/${pid}`]) {
      await goTo(page, hash);
      await page.waitFor(`document.querySelector('.ds-page-tabs .ds-page-tab')`, `page tabs on ${hash}`);
      const all = await page.eval<StripFit[]>(strips);
      for (const f of all) {
        assert.ok(f.scrollH <= f.clientH, `${hash}: the strip scrolls ${f.scrollH - f.clientH} px: ${JSON.stringify(f)}`);
        assert.ok(f.lineTop >= f.boxTop - 0.5 && f.lineBottom <= f.boxBottom + 0.5, `${hash}: the underline whole inside its strip: ${JSON.stringify(f)}`);
      }
    }
  } finally {
    await b.close();
    await s.close();
  }
});

test('under a finger every page tab is 44 px tall', { skip, timeout: 300_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 390, 844);
  const page = b.page;
  try {
    await signIn(page, s);
    await page.waitFor(`document.querySelector('.bt-col-inbox')`, 'the Bandeja after signing in');
    await page.touch();
    await goTo(page, '#/recipes');
    await page.waitFor(`document.querySelector('.ds-page-tabs .ds-page-tab')`, 'page tabs on Recetas');
    const heights = await page.eval<number[]>(`[...document.querySelectorAll('.ds-page-tab')].filter((t) => t.offsetParent).map((t) => t.getBoundingClientRect().height)`);
    assert.ok(heights.length > 0, 'page tabs on screen');
    for (const h of heights) assert.ok(h >= 44, `a page tab is ${h} px tall, not 44`);
  } finally {
    await b.close();
    await s.close();
  }
});

interface WorkFit { cls: string; scrollW: number; clientW: number; bar: number }
/** Every strip of work tabs on screen: what it would scroll sideways, and how tall a scroll bar it draws. */
const workStrips = `[...document.querySelectorAll('.ds-work-tabs')].filter((n) => n.offsetParent).map((n) => {
  const cs = getComputedStyle(n);
  return { cls: n.className, scrollW: n.scrollWidth, clientW: n.clientWidth, bar: n.offsetHeight - n.clientHeight - parseFloat(cs.borderTopWidth) - parseFloat(cs.borderBottomWidth) };
})`;
interface Toolbar { scrollW: number; clientW: number; closeRight: number; width: number; expand: boolean }
const workToolbar = `(() => {
  const bar = document.querySelector('.bt-work-toolbar');
  if (!bar) return null;
  const close = bar.querySelector('[aria-label="Cerrar panel"]');
  return { scrollW: bar.scrollWidth, clientW: bar.clientWidth, closeRight: close ? close.getBoundingClientRect().right : -1, width: innerWidth,
    expand: !!bar.querySelector('[aria-label="Ampliar 100%"], [aria-label="Salir de 100%"]') };
})()`;
interface ActiveTab { width: number; label: string; text: string; tabIndex: number; others: number[] }
const activeWorkTab = `(() => {
  const strip = document.querySelector('.bt-work-toolbar .ds-work-tabs');
  const a = strip?.querySelector('[role="tab"][aria-selected="true"]');
  if (!a) return null;
  return { width: a.getBoundingClientRect().width, label: a.getAttribute('aria-label'), text: a.innerText.trim(), tabIndex: a.tabIndex,
    others: [...strip.querySelectorAll('[role="tab"]')].filter((t) => t !== a).map((t) => t.tabIndex) };
})()`;

/** A session with git and a change in its project, so it has every work tab, Versiones with its dot. */
async function sessionWithEveryTab(s: Awaited<ReturnType<typeof browserApp>>): Promise<string> {
  const proj = await s.project();
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: proj });
  await writeFile(join(proj, 'notas.txt'), 'hola\n');
  return s.session(proj, 'hola');
}

test('at 390 px no strip of work tabs shows a scroll bar, the work bar keeps its × on screen, and the arrows walk the icons', { skip, timeout: 300_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 390, 844);
  const page = b.page;
  try {
    const sid = await sessionWithEveryTab(s);
    await signIn(page, s);
    await page.waitFor(`document.querySelector('.bt-col-inbox')`, 'the Bandeja after signing in');
    await goTo(page, `#/session/${sid}`);
    await page.waitFor(`document.querySelector('.bt-session-panels [role="tab"]')`, 'the work tabs of the session');
    for (const f of await page.eval<WorkFit[]>(workStrips)) {
      assert.ok(f.scrollW <= f.clientW, `the session's strip scrolls ${f.scrollW - f.clientW} px: ${JSON.stringify(f)}`);
      assert.equal(f.bar, 0, `no scroll bar under the session's strip: ${JSON.stringify(f)}`);
    }

    await goTo(page, `#/session/${sid}/files`);
    const bar = await page.waitFor<Toolbar>(workToolbar, 'the work bar');
    assert.ok(bar.scrollW <= bar.clientW, `the work bar overflows ${bar.scrollW - bar.clientW} px: ${JSON.stringify(bar)}`);
    assert.ok(bar.closeRight > 0 && bar.closeRight <= bar.width, `the × of the work bar on screen: ${JSON.stringify(bar)}`);
    assert.equal(bar.expand, false, 'no «Ampliar 100%» on a phone: the panel already fills the screen');
    for (const f of await page.eval<WorkFit[]>(workStrips)) {
      assert.ok(f.scrollW <= f.clientW, `the work bar's strip scrolls ${f.scrollW - f.clientW} px: ${JSON.stringify(f)}`);
      assert.equal(f.bar, 0, `no scroll bar under the work bar's strip: ${JSON.stringify(f)}`);
    }

    // On a phone the open tab is its icon too; it keeps its name for a screen reader, and is the one stop of Tab.
    const active = await page.waitFor<ActiveTab>(activeWorkTab, 'the open work tab');
    assert.equal(active.text, '', `the open tab is an icon on a phone: ${JSON.stringify(active)}`);
    assert.equal(active.label, 'Ficheros');
    assert.equal(active.tabIndex, 0);
    assert.ok(active.others.every((i) => i === -1), `one stop of Tab in the strip: ${JSON.stringify(active)}`);
    const walked = await page.eval<{ label: string | null; selected: string | null; text: string }>(`(() => {
      const a = document.querySelector('.bt-work-toolbar .ds-work-tabs [role="tab"][aria-selected="true"]');
      a.focus();
      a.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      const f = document.activeElement;
      return { label: f.getAttribute('aria-label'), selected: f.getAttribute('aria-selected'), text: f.innerText.trim() };
    })()`);
    assert.ok(walked.label && walked.label !== 'Ficheros', `→ goes to the next tab, said by its name: ${JSON.stringify(walked)}`);
    assert.equal(walked.selected, 'false', 'moving the focus opens nothing by itself');

    // The bottom bar: as tall as before, icons of 20 px, every item inside it.
    const mbar = await page.eval<{ h: number; icons: number[]; inside: boolean }>(`(() => {
      const n = document.querySelector('.bt-mobile-bar');
      const r = n.getBoundingClientRect();
      const items = [...n.querySelectorAll('.bt-mobile-item')];
      return { h: Math.round(r.height), icons: items.map((i) => Math.round(i.querySelector('svg').getBoundingClientRect().width)),
        inside: items.every((i) => { const b = i.getBoundingClientRect(); return b.top >= r.top - 0.5 && b.bottom <= r.bottom + 0.5; }) };
    })()`);
    assert.equal(mbar.h, 54, `the bottom bar keeps its height: ${JSON.stringify(mbar)}`);
    assert.deepEqual([...new Set(mbar.icons)], [20], `icons of 20 px in the bottom bar: ${JSON.stringify(mbar)}`);
    assert.ok(mbar.inside, `every item inside the bottom bar: ${JSON.stringify(mbar)}`);
  } finally {
    await b.close();
    await s.close();
  }
});

test('at 1440 px the open work tab keeps its name and no strip of work tabs scrolls', { skip, timeout: 300_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1440, 900);
  const page = b.page;
  try {
    const sid = await sessionWithEveryTab(s);
    await signIn(page, s);
    await page.waitFor(`document.querySelector('.bt-col-inbox')`, 'the Bandeja after signing in');
    await goTo(page, `#/session/${sid}/files`);
    const active = await page.waitFor<ActiveTab>(activeWorkTab, 'the open work tab');
    assert.equal(active.text, 'Ficheros', `the open tab says its name on a computer: ${JSON.stringify(active)}`);
    assert.ok(active.width > 60, `the open tab with its name: ${JSON.stringify(active)}`);
    for (const f of await page.eval<WorkFit[]>(workStrips)) {
      assert.ok(f.scrollW <= f.clientW, `a strip of work tabs scrolls ${f.scrollW - f.clientW} px: ${JSON.stringify(f)}`);
    }
    const bar = await page.eval<Toolbar>(workToolbar);
    assert.ok(bar.scrollW <= bar.clientW, `the work bar fits: ${JSON.stringify(bar)}`);
    assert.equal(bar.expand, true, '«Ampliar 100%» on a computer');
  } finally {
    await b.close();
    await s.close();
  }
});

interface TabLine { name: number; x: number; top: number; stripTop: number }
/** The open tab of a closable strip: the vertical centre of its name and of its ×, and how far its words sit from the strip's top. */
const closableTab = (strip: string) => `(() => {
  const tab = document.querySelector(${JSON.stringify(`${strip} .ds-ctab.is-active`)});
  if (!tab) return null;
  const r = document.createRange();
  r.selectNodeContents(tab.querySelector('[role="tab"] span'));
  const text = r.getBoundingClientRect();
  const x = tab.querySelector('.ds-ctab-x').getBoundingClientRect();
  const strip = tab.closest('[role="tablist"]').getBoundingClientRect();
  return { name: text.top + text.height / 2, x: x.top + x.height / 2, top: Math.round(text.top - strip.top), stripTop: strip.top };
})()`;

test('the tabs of open files and of the Terminal are one piece: the name level with its ×', { skip, timeout: 300_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1440, 900);
  const page = b.page;
  try {
    const proj = await s.project();
    await writeFile(join(proj, 'notas.txt'), 'hola\n');
    const sid = await s.session(proj, 'hola');
    await signIn(page, s);
    // The app lands on the Bandeja first: going to the session before that, on a loaded machine, the
    // landing could still take the address back (the session never showed and the tree never came).
    await page.waitFor(`document.querySelector('.bt-col-inbox')`, 'the Bandeja after signing in');
    await goTo(page, `#/session/${sid}/files`);
    await page.waitFor(`[...document.querySelectorAll('.tree-row')].find((b) => b.textContent.includes('notas.txt'))`, 'notas.txt in the tree');
    await page.eval(`[...document.querySelectorAll('.tree-row')].find((b) => b.textContent.includes('notas.txt')).click()`);
    const files = await page.waitFor<TabLine>(closableTab('.files'), 'the open file tab');
    assert.ok(Math.abs(files.name - files.x) <= 1, `a file's name level with its ×: ${JSON.stringify(files)}`);
    assert.ok(files.top >= 8, `a file's name off the line above: ${JSON.stringify(files)}`);

    await goTo(page, `#/session/${sid}/terminal`);
    const term = await page.waitFor<TabLine>(closableTab('.terminal-tabs'), 'the terminal tab');
    assert.ok(Math.abs(term.name - term.x) <= 1, `a terminal's name level with its ×: ${JSON.stringify(term)}`);
    assert.ok(Math.abs(term.top - files.top) <= 1, `the same room above in both: ${JSON.stringify({ files, term })}`);
  } finally {
    await b.close();
    await s.close();
  }
});
