import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn, type Page } from './browser.ts';
import { tempDir } from './helpers.ts';

/**
 * A project's page on a real browser: a wide `Page`, its title at 22, the tabs as views and the
 * summary in the page's body. The cards stay in the side column of the summary's own grid (the
 * 260 aside was measured and its cards do not fit); on a phone the side column comes after the
 * main one, in the document and on the screen.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

const measure = (page: Page) => page.eval<{
  inner: number; title: string; size: string; h1: number; tabs: boolean; width: string;
  aside: boolean; sideAfter: boolean; mainBefore: boolean;
}>(`(() => {
  const root = document.querySelector('main .screen > .ds-page');
  const inner = root.querySelector('.ds-page-inner');
  const main = root.querySelector('.bt-project-col-main');
  const side = root.querySelector('.bt-project-col-side');
  return {
    inner: Math.round(inner.getBoundingClientRect().width),
    title: root.querySelector('.ds-page-title')?.textContent ?? '',
    size: getComputedStyle(root.querySelector('.ds-page-title')).fontSize,
    h1: document.querySelectorAll('main h1').length,
    tabs: !!root.querySelector('.ds-page-views [role="tab"]'),
    width: root.classList.contains('ds-page--wide') ? 'wide' : 'narrow',
    aside: !!root.querySelector('.ds-page-aside'),
    sideAfter: !!(main.compareDocumentPosition(side) & Node.DOCUMENT_POSITION_FOLLOWING),
    mainBefore: side.getBoundingClientRect().top >= main.getBoundingClientRect().bottom - 1,
  };
})()`);

test('under a finger «Probar el proyecto de ejemplo» is a 44 px target', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 390, 844);
  const page = b.page;
  try {
    await signIn(page, s);
    await page.waitFor(`document.querySelector('.bt-col-inbox')`, 'the Bandeja after signing in');
    await page.touch();
    await goTo(page, '#/projects');
    await page.waitFor(`!!document.querySelector('.first-project-card #demo-create-projects')`, 'the first-project card and its demo action');
    const height = await page.eval<number>(`document.querySelector('.first-project-card #demo-create-projects').getBoundingClientRect().height`);
    assert.ok(height >= 44, `the demo action is ${height} px tall, not 44`);
  } finally {
    await b.close();
    await s.close();
  }
});

test('without Mi Space the offer and the first-project card sit beside each other on a computer and in one column on a phone', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1280, 860);
  const page = b.page;
  const place = () => page.eval<{ space: { left: number; right: number; top: number; bottom: number }; card: { left: number; top: number; bottom: number } }>(`(() => {
    const space = document.querySelector('.first-project-row > .space-card').getBoundingClientRect();
    const card = document.querySelector('.first-project-row > .first-project-card').getBoundingClientRect();
    return { space: { left: space.left, right: space.right, top: space.top, bottom: space.bottom }, card: { left: card.left, top: card.top, bottom: card.bottom } };
  })()`);
  try {
    await signIn(page, s);
    await page.waitFor(`document.querySelector('.bt-col-inbox')`, 'the Bandeja after signing in');
    await goTo(page, '#/projects');
    await page.waitFor(`!!document.querySelector('.first-project-card')`, 'the first-project card');
    await page.waitFor(`!!document.querySelector('.first-project-row > .space-card')`, 'the Space offer beside it');
    const desktop = await place();
    assert.ok(desktop.card.left >= desktop.space.right - 1, 'on a computer the card is to the right of the offer');
    assert.ok(desktop.space.top < desktop.card.bottom && desktop.card.top < desktop.space.bottom, 'and they share a row');

    await page.setViewport(390, 844);
    await page.touch();
    await page.waitFor(`matchMedia('(max-width: 899.98px)').matches`, 'the phone width');
    const phone = await place();
    assert.ok(phone.card.top >= phone.space.bottom - 1, 'on a phone the card goes below the offer');
    assert.ok(Math.abs(phone.card.left - phone.space.left) <= 1, 'in one column');
    assert.deepEqual(page.errors, []);
  } finally {
    await b.close();
    await s.close();
  }
});

test('a long path with no hyphens wraps inside the Space offer card', { skip, timeout: 180_000 }, async () => {
  const t = await tempDir();
  const longSegment = 'carpetaLargadePersonaSinGuiones'.repeat(6);
  const home = join(t.dir, longSegment, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'es', modules: { start: 'development' }, firstTime: 'done', prepare: 'done' }));
  await writeFile(join(home, 'demo-project.json'), JSON.stringify({ offer: 'answered' }));
  const s = await browserApp({}, { env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(t.dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' } });
  const b = await openBrowser(chrome!, s.dir, 1280, 860);
  const page = b.page;
  try {
    await signIn(page, s);
    await page.waitFor(`document.querySelector('.bt-col-inbox')`, 'the Bandeja after signing in');
    await goTo(page, '#/projects');
    await page.waitFor(`!!document.querySelector('.first-project-row > .space-card .mono')`, 'the Space offer path');
    const fit = await page.eval<{ text: string; right: number; cardRight: number; scroll: number; client: number; lines: number }>(`(() => {
      const card = document.querySelector('.first-project-row > .space-card');
      const path = card.querySelector('.mono');
      const range = document.createRange();
      range.selectNodeContents(path);
      const rects = [...range.getClientRects()];
      const cardRect = card.getBoundingClientRect();
      return {
        text: path.textContent,
        right: Math.max(...rects.map((r) => r.right)),
        cardRight: cardRect.right,
        scroll: card.scrollWidth,
        client: card.clientWidth,
        lines: rects.length,
      };
    })()`);
    assert.ok(fit.text.includes(longSegment), 'the long path is the one shown');
    assert.ok(fit.lines > 1, 'the long path wraps on more than one line');
    assert.ok(fit.right <= fit.cardRight, `the path ends at ${fit.right}, inside the card at ${fit.cardRight}`);
    assert.ok(fit.scroll <= fit.client, `the card does not scroll sideways (${fit.scroll} > ${fit.client})`);
    assert.deepEqual(page.errors, []);
  } finally {
    await b.close();
    await s.close();
    await t.cleanup();
  }
});

test('the project page: Page, its views and the summary grid; the side column after the main one on a phone', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1440, 900);
  const page = b.page;
  try {
    const path = await s.project('proyecto');
    const created = (await (await s.post('/api/projects', { path })).json()) as { id: string };
    for (let i = 0; i < 6; i++) {
      assert.equal((await s.post('/api/sessions', { cwd: path, text: `Prepara el pedido ${i + 1}`, permissionMode: 'default', name: `pedido-${i + 1}` })).ok, true);
    }
    await signIn(page, s);
    await goTo(page, `#/project/${created.id}`);
    await page.waitFor('!!document.querySelector(".bt-project-summary .bt-project-col-side")', 'the project summary');
    const desktop = await measure(page);
    assert.equal(desktop.inner, 1120, 'the page is 1120 wide');
    assert.equal(desktop.size, '22px', 'its title is 22');
    assert.equal(desktop.h1, 1, 'one h1');
    assert.equal(desktop.tabs, true, 'the project tabs are the page views');
    assert.equal(desktop.width, 'wide');
    assert.equal(desktop.aside, false, 'the side cards do not fit at 260: the summary keeps its own grid');
    assert.equal(desktop.sideAfter, true, 'the side column comes after the main one in the document');
    assert.equal(desktop.mainBefore, false, 'on a computer it is beside it, not below it');

    await page.setViewport(390, 844);
    const phone = await measure(page);
    assert.equal(phone.inner, 390, 'the phone takes the one column');
    assert.equal(phone.size, '22px', 'the title stays 22 on a phone');
    assert.equal(phone.sideAfter, true, 'the side column stays after the main one in the document');
    assert.equal(phone.mainBefore, true, 'and it is drawn below it, so reading and tabbing see the same order');

    // The tabs are the page views and still open their panels; the tool tabs fill the page.
    await page.setViewport(1440, 900);
    await goTo(page, `#/project/${created.id}/sessions`);
    await page.waitFor('!!document.querySelector(".bt-project-sessions")', 'the sessions tab');
    assert.equal(await page.eval<boolean>(`document.querySelector('main .screen > .ds-page').classList.contains('ds-page--fill')`), false, 'Sesiones flows with the page');
    assert.equal(await page.eval<number>(`Math.round(document.querySelector('.bt-project-sessions > .ds-col-search').getBoundingClientRect().height)`), 32, 'the sessions search is a field, not the rest of the frame');
    await goTo(page, `#/project/${created.id}/files`);
    await page.waitFor('!!document.querySelector("main .screen > .ds-page.ds-page--fill")', 'the files tab in a fill page');
    await goTo(page, `#/project/${created.id}`);
    await page.waitFor('!!document.querySelector(".bt-project-summary")', 'the summary again');

    // A project that is gone is still a page, with its one message as the title.
    await goTo(page, '#/project/no-existe');
    await page.waitFor('!!document.querySelector(".bt-project-page .ds-page-title")', 'the missing project page');
    assert.equal(await page.eval<string>(`document.querySelector('.bt-project-page .ds-page-title')?.textContent ?? ''`), 'Ese proyecto no existe.');
    assert.deepEqual(page.errors, []);
  } finally {
    await b.close();
    await s.close();
  }
});
