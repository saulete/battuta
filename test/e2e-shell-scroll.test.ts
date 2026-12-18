import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn, type Page } from './browser.ts';

/**
 * The app's frame never lets the window itself scroll: each screen scrolls inside its own panel. A
 * visually hidden text (`.sr-only`, `.visually-hidden`: position absolute) far down a long screen
 * used to take the document as its containing block, so it made the document taller than the
 * window, and focusing it scrolled the window. The next screen, a session made to fill the window,
 * was then drawn shifted: its header out of sight and a blank band below. Checked on a computer and
 * on a phone, from every screen that scrolls and in every panel that scrolls on its own. A new screen
 * also starts at the top of the panel the screens share, and a window left scrolled by anything else
 * is put back at the top when the screen changes.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

type Where = { winY: number; docH: number; inner: number };
const where = (page: Page) => page.eval<Where>(`({ winY: Math.round(scrollY), docH: document.documentElement.scrollHeight, inner: innerHeight })`);

/** A long panel with a hidden text at its very end, the panel scrolled to the bottom and the text focused (what a screen reader or a «focus» call does). */
const hiddenAtTheEnd = (panel: string, cls: string) => `(() => {
  const host = document.querySelector(${JSON.stringify(panel)});
  if (!host) return 'missing';
  const tall = document.createElement('div'); tall.style.height = '4000px'; tall.dataset.probe = '1';
  const s = document.createElement('span'); s.className = ${JSON.stringify(cls)}; s.textContent = 'x'; s.tabIndex = -1; s.dataset.probe = '1';
  host.append(tall, s);
  host.scrollTop = host.scrollHeight;
  s.focus();
  return 'ok';
})()`;
const clean = `document.querySelectorAll('[data-probe]').forEach((e) => e.remove())`;

for (const [label, width, height] of [['computer', 1280, 760], ['phone', 390, 844]] as const) {
  test(`the window never scrolls, and a session opened after a long screen fills it from the top (${label})`, { skip, timeout: 300_000 }, async () => {
    const s = await browserApp({});
    const b = await openBrowser(chrome!, s.dir, width, height);
    const page = b.page;
    try {
      const proj = await s.project();
      const sid = await s.session(proj, 'hola');
      await signIn(page, s);
      // Every screen that scrolls: a hidden text at the end of it, focused, then the session opened.
      // What fails is gathered, so a run names every screen that breaks, not only the first.
      const screens = ['your-turn', 'routines', 'deliverables', 'recipes', 'library', 'projects', 'usage', 'settings', 'status'];
      const panels: [string, string][] = [...screens.map((r): [string, string] => [`#/${r}`, 'main .screen']), [`#/session/${sid}`, 'main .chat']];
      if (label === 'computer') panels.push(['#/your-turn', 'aside .bt-rail-projects']);
      const failed: string[] = [];
      for (const [hash, panel] of panels) {
        for (const cls of ['sr-only', 'visually-hidden']) {
          await goTo(page, hash);
          await page.waitFor(`document.querySelector(${JSON.stringify(panel)})`, `${panel} on ${hash}`);
          assert.equal(await page.eval(hiddenAtTheEnd(panel, cls)), 'ok', `${panel} on ${hash}`);
          const w = await where(page);
          if (w.winY !== 0) failed.push(`${hash} ${panel} .${cls}: the window scrolled ${w.winY} px`);
          if (w.docH > w.inner) failed.push(`${hash} ${panel} .${cls}: the document is ${w.docH} px in a ${w.inner} px window`);
          if (!hash.startsWith('#/session/')) {
            await goTo(page, `#/session/${sid}`);
            await page.waitFor(`document.querySelector('.session-name')`, 'the session header');
            const at = await page.eval<{ winY: number; shell: number; head: number }>(`({ winY: Math.round(scrollY), shell: Math.round(document.querySelector('.bt-app-shell').getBoundingClientRect().top), head: Math.round(document.querySelector('.session-name').getBoundingClientRect().top) })`);
            if (at.winY !== 0 || at.shell !== 0 || at.head < 0) failed.push(`${hash} .${cls} → session: drawn shifted (window ${at.winY} px, frame at ${at.shell}, header at ${at.head})`);
          }
          await page.eval(clean);
          await page.eval('window.scrollTo(0, 0)');
        }
      }
      assert.deepEqual(failed, [], 'the window stays still and the session fills it from the top');
      // Whatever else left the window scrolled, a new screen starts at the top: the session's header in sight.
      await goTo(page, '#/your-turn');
      await page.eval(`(() => { const t = document.createElement('div'); t.style.height = '3000px'; t.dataset.probe = '1'; document.body.append(t); window.scrollTo(0, 1500); })()`);
      assert.ok((await where(page)).winY > 0, 'the window was scrolled for the check');
      await goTo(page, `#/session/${sid}`);
      await page.waitFor(`document.querySelector('.session-name')`, 'the session header');
      await page.waitFor(`scrollY === 0`, 'the window back at the top when the screen changes', 3000);
      assert.equal(await page.eval(`Math.round(document.querySelector('.bt-app-shell').getBoundingClientRect().top)`), 0, 'the frame starts at the top of the window');
      assert.ok(await page.eval<number>(`document.querySelector('.session-name').getBoundingClientRect().top`) >= 0, 'the session header is in sight');
      await page.eval(clean);
    } finally {
      await b.close();
      await s.close();
    }
  });
}
