import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn, type Page } from './browser.ts';

/**
 * The first use of `Page`'s leading and views: the avatar sits with the first line of the title,
 * and the tabs on the desk line up with the title and the cards, without a paper strip.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

test('Page: the avatar with the title and the views on the desk without a strip', { skip, timeout: 120_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1280, 860);
  const page = b.page;
  try {
    await signIn(page, s);
    await goTo(page, '#/design');
    await page.waitFor('!!document.querySelector(".design-page-frame .ds-page .ds-page-views")', 'the Page sample');
    const m = await page.eval<{
      leadTop: number; titleTop: number; leadLeft: number; titleLeft: number; headLeft: number;
      tabsLeft: number; padding: string; background: string; border: string;
    }>(`(() => {
      const sample = document.querySelector('.design-page-frame .ds-page');
      const lead = sample.querySelector('.ds-page-leading').getBoundingClientRect();
      const title = sample.querySelector('.ds-page-title').getBoundingClientRect();
      const head = sample.querySelector('.ds-page-head').getBoundingClientRect();
      const tabs = sample.querySelector('.ds-page-views .ds-page-tabs');
      const tab = tabs.getBoundingClientRect();
      const style = getComputedStyle(tabs);
      return {
        leadTop: Math.round(lead.top), titleTop: Math.round(title.top),
        leadLeft: Math.round(lead.left), titleLeft: Math.round(title.left), headLeft: Math.round(head.left),
        tabsLeft: Math.round(tab.left), padding: style.paddingLeft,
        background: style.backgroundColor, border: style.borderBottomWidth,
      };
    })()`);
    assert.ok(Math.abs(m.leadTop - m.titleTop) <= 2, `the avatar is with the title (${m.leadTop} vs ${m.titleTop})`);
    assert.ok(m.leadLeft < m.titleLeft, 'and before it');
    assert.ok(Math.abs(m.tabsLeft - m.headLeft) <= 1, `the tabs line up with the page (${m.tabsLeft} vs ${m.headLeft})`);
    assert.equal(m.padding, '0px', 'the views have no lateral padding');
    assert.equal(m.background, 'rgba(0, 0, 0, 0)', 'the views have no paper strip');
    assert.equal(m.border, '0px', 'and no line under the desk');
    assert.deepEqual(page.errors, []);
  } finally {
    await b.close();
    await s.close();
  }
});
