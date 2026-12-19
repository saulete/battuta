import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findChrome } from './chrome.ts';
import { openBrowser } from './browser.ts';
import { tempDir } from './helpers.ts';

/**
 * The browser tests' real press (`mouseClick`, browser.ts) when the page moves between the point and
 * the press. A frame that takes the point (a PDF viewer that finishes loading, takes the focus and
 * scrolls itself into view) had the press and the test waited for a click that never came: the press
 * is aimed again once the element is free. An element of the page that takes it is named.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

/**
 * A button, and on the first mouse move (the one before the press) something over the point: a frame
 * already loaded off the screen comes over it, or an element of the page. The frame leaves a moment
 * after it has had a press, as a viewer that settles.
 */
const page = (cover: 'frame' | 'element'): string => `data:text/html,${encodeURIComponent(`<!doctype html><body style="margin:0">
<button id="b" style="margin:200px;width:200px;height:60px">Pulsar</button>
${cover === 'frame'
    ? `<iframe class="cover" style="position:fixed;left:-200vw;top:0;width:100vw;height:100vh;border:0" srcdoc="<body style='margin:0;height:100vh' onmousedown='parent.pressedInFrame()'></body>"></iframe>`
    : `<div class="cover" style="position:fixed;left:-200vw;top:0;width:100vw;height:100vh"></div>`}
<script>
  window.clicks = 0; window.inFrame = 0;
  window.pressedInFrame = () => { window.inFrame++; setTimeout(() => document.querySelector('.cover').remove(), 300); };
  document.getElementById('b').addEventListener('click', () => { window.clicks++; });
  let covered = false;
  document.addEventListener('mousemove', () => {
    if (covered) return;
    covered = true;
    document.querySelector('.cover').style.left = '0';
  });
</script>
</body>`)}`;

test('a press a frame took is aimed again once the element is free, and reaches it once', { skip, timeout: 60_000 }, async () => {
  const { dir, cleanup } = await tempDir('battuta-press-');
  const browser = await openBrowser(chrome!, dir, 800, 600);
  try {
    await browser.page.goto(page('frame'));
    await browser.page.waitFor(`document.querySelector('iframe.cover').contentDocument?.readyState === 'complete'`, 'the frame loaded');
    // The frame is there only after the first move: the press goes in it, then to the button.
    await browser.page.mouseClick('#b');
    assert.equal(await browser.page.eval<number>('window.inFrame'), 1, 'the frame had the first press');
    assert.equal(await browser.page.eval<number>('window.clicks'), 1, 'the button was pressed once');
  } finally {
    await browser.close();
    await cleanup();
  }
});

test('a press an element of the page took fails with that element named', { skip, timeout: 60_000 }, async () => {
  const { dir, cleanup } = await tempDir('battuta-press-');
  const browser = await openBrowser(chrome!, dir, 800, 600);
  try {
    await browser.page.goto(page('element'));
    await assert.rejects(browser.page.mouseClick('#b'), /the press on #b landed on div\.cover/);
    assert.equal(await browser.page.eval<number>('window.clicks'), 0);
  } finally {
    await browser.close();
    await cleanup();
  }
});
