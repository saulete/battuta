import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn, type Page } from './browser.ts';

/**
 * The simple pages on a real browser: Proyectos and Uso are wide pages (1120), Buscar and Nueva
 * sesión narrow ones (760); all of them sit on the desk, their title is 22, their tools keep the
 * three filters in a row with the types under them, and on a phone they take the one column with
 * the filters and the types hidden, as the compact design had them.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

const inner = (page: Page) => page.eval<number>(`(() => {
  const el = document.querySelector('main .screen > .ds-page > .ds-page-inner');
  return Math.round(el.getBoundingClientRect().width);
})()`);

test('the simple pages: their width, title, desk and tools', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1440, 900);
  const page = b.page;
  try {
    await signIn(page, s);
    const wide = ['projects', 'usage'];
    const narrow = ['search', 'new'];
    for (const [route, width] of [...wide.map((r) => [r, 1120] as const), ...narrow.map((r) => [r, 760] as const)]) {
      await goTo(page, `#/${route}`);
      await page.waitFor('!!document.querySelector("main .screen > .ds-page")', `${route}'s page`);
      assert.equal(await inner(page), width, `${route} is ${width} px wide`);
      const title = await page.eval<{ n: number; size: string; padding: string; tools: boolean }>(`(() => {
        const screen = document.querySelector('main .screen');
        const root = screen.querySelector(':scope > .ds-page');
        return {
          n: screen.querySelectorAll('h1').length,
          size: getComputedStyle(root.querySelector('.ds-page-title')).fontSize,
          padding: getComputedStyle(screen).paddingLeft,
          tools: !!root.querySelector('.ds-page-tools'),
        };
      })()`);
      assert.equal(title.n, 1, `${route} has one h1`);
      assert.equal(title.size, '22px', `${route}'s title is 22`);
      assert.equal(title.padding, '0px', `${route} sits on the desk without the frame's padding`);
      if (route === 'new') assert.equal(title.tools, false, 'Nueva sesión has no tools row');
      else assert.equal(title.tools, true, `${route} keeps its search or its selectors in tools`);
    }

    // Buscar: the search on its line, the three filters together and the types under them.
    await goTo(page, '#/search');
    await page.waitFor('!!document.querySelector(".bt-search-box")', 'the search box');
    const lines = await page.eval<{ box: number; first: number; last: number; kinds: number; select: boolean; group: boolean }>(`(() => {
      const root = document.querySelector('.bt-search-page');
      const box = root.querySelector('.bt-search-box').getBoundingClientRect();
      const buttons = [...root.querySelectorAll('.bt-search-filters .ds-popover-wrap > .ds-btn')].map((b) => b.getBoundingClientRect());
      const kinds = root.querySelector('.bt-search-kinds').getBoundingClientRect();
      return {
        box: Math.round(box.bottom),
        first: Math.round(buttons[0].top),
        last: Math.round(buttons[buttons.length - 1].bottom),
        kinds: Math.round(kinds.top),
        select: !!root.querySelector('.ds-page-tools .ds-seg-select select'),
        group: !!root.querySelector('.ds-page-tools .ds-seg[role="radiogroup"]'),
      };
    })()`);
    assert.ok(lines.first >= lines.box, 'the filters start under the search');
    assert.ok(lines.kinds >= lines.last, 'the types start under the three filters');
    assert.equal(lines.group, true, 'on a computer the types are segments');
    assert.equal(lines.select, false);

    // The phone: one column, the page takes its width, and the compact design keeps its filters hidden.
    await page.setViewport(390, 844);
    for (const route of ['projects', 'usage', 'search', 'new']) {
      await goTo(page, `#/${route}`);
      await page.waitFor('!!document.querySelector("main .screen > .ds-page")', `${route}'s page on a phone`);
      assert.equal(await inner(page), 390, `${route} takes the phone's one column`);
      const size = await page.eval<string>(`getComputedStyle(document.querySelector('main .ds-page-title')).fontSize`);
      assert.equal(size, '22px', `${route}'s title stays 22 on a phone`);
    }
    await goTo(page, '#/search');
    await page.waitFor('!!document.querySelector(".bt-search-box")', 'the search box on a phone');
    const compact = await page.eval<{ filters: string; kinds: string; box: string }>(`(() => ({
      filters: getComputedStyle(document.querySelector('.bt-search-filters')).display,
      kinds: getComputedStyle(document.querySelector('.bt-search-kinds')).display,
      box: getComputedStyle(document.querySelector('.bt-search-box')).display,
    }))()`);
    assert.equal(compact.filters, 'none', 'the three filters stay hidden on a phone');
    assert.equal(compact.kinds, 'none', 'the types stay hidden on a phone');
    assert.notEqual(compact.box, 'none', 'the search box stays');
    await goTo(page, '#/projects');
    await page.waitFor('!!document.querySelector(".bt-projects-page")', 'Proyectos on a phone');
    assert.equal(await page.eval<string>(`getComputedStyle(document.querySelector('.projects-search-slot')).display`), 'none', 'the projects search stays hidden on a phone');
    assert.deepEqual(page.errors, []);
  } finally {
    await b.close();
    await s.close();
  }
});
