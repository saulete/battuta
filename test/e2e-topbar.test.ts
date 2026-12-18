import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findChrome } from './chrome.ts';
import { browserApp, openBrowser, signIn } from './browser.ts';

/**
 * The top bar as a real browser draws it: the search sits in the middle of the window, not of the
 * room left between the brand and the indicators, and never wider than its maximum. In a browser
 * tab there are no Atrás and Adelante: brand · search · state.
 */
const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

interface Bar { mid: number; half: number; width: number; arrows: number }
const bar = `(() => {
  const r = document.querySelector('.bt-search-trigger').getBoundingClientRect();
  return { mid: r.left + r.width / 2, half: innerWidth / 2, width: r.width, arrows: document.querySelectorAll('.bt-history-nav').length };
})()`;

for (const width of [1440, 1100]) {
  test(`the search in the middle of the window, at most 480 px wide (${width} px)`, { skip, timeout: 300_000 }, async () => {
    const s = await browserApp({});
    const b = await openBrowser(chrome!, s.dir, width, 800);
    try {
      await signIn(b.page, s);
      await b.page.waitFor(`document.querySelector('.bt-search-trigger')`, 'the search');
      const at = await b.page.eval<Bar>(bar);
      assert.ok(Math.abs(at.mid - at.half) <= 2, `centred in the window: ${JSON.stringify(at)}`);
      assert.ok(at.width <= 480, `at most 480 px: ${JSON.stringify(at)}`);
      assert.equal(at.arrows, 0, 'a browser tab: no Atrás nor Adelante');
    } finally {
      await b.close();
      await s.close();
    }
  });
}

test('the mark is an address home, and pressing it there sends the list back to its top', { skip, timeout: 300_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1200, 800);
  try {
    await signIn(b.page, s);
    await b.page.waitFor(`document.querySelector('.bt-brand-btn')`, 'the mark');
    const before = await b.page.eval<{ tag: string; href: string; current: string | null; len: number }>(`(() => {
      const a = document.querySelector('.bt-brand-btn');
      return { tag: a.tagName, href: a.getAttribute('href'), current: a.getAttribute('aria-current'), len: history.length };
    })()`);
    assert.equal(before.tag, 'A', 'a link, not a button: ⌘+click opens it in a tab');
    assert.equal(before.href, '#/your-turn');
    assert.equal(before.current, 'page', 'on the Bandeja, it is the page');
    await b.page.eval(`(() => { const l = document.querySelector('.bt-col-inbox'); if (l) l.scrollTop = 40; document.querySelector('.bt-brand-btn').click(); return 1; })()`);
    await b.page.waitFor(`document.activeElement === document.querySelector('.bt-col-inbox')`, 'the focus on the list');
    const after = await b.page.eval<{ len: number; top: number }>(`(() => ({ len: history.length, top: document.querySelector('.bt-col-inbox').scrollTop }))()`);
    assert.equal(after.len, before.len, 'the same screen: no new step for «atrás»');
    assert.equal(after.top, 0, 'the list starts again at its top');
  } finally {
    await b.close();
    await s.close();
  }
});
