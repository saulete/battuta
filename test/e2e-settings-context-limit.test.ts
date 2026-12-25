import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn } from './browser.ts';
import { until } from './until.ts';

/**
 * «Resumir la conversación al llegar a…» in Ajustes › Avanzado › Favoritos y conversaciones largas (spec 6), in a real browser: found by its
 * accessible name, in the keyboard order, saved on the server when it changes, and still there
 * when the phone lays the screen out.
 */
const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';
/** The list, by the name its label gives it: never «the first select of the screen». */
const LIST = `[...document.querySelectorAll('select')].find((s) => s.labels?.[0]?.textContent === 'Resumir la conversación al llegar a…')`;

test('Ajustes › Avanzado › Favoritos y conversaciones largas: the conversation size is named, saves, and stays on the phone', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1280, 860);
  const page = b.page;
  try {
    await signIn(page, s);
    await goTo(page, '#/settings/modelsMore');
    const before = await page.waitFor<{ value: string; label: string; options: string[]; tabIndex: number } | null>(`(() => {
      const x = ${LIST};
      if (!x) return null;
      return { value: x.value, label: x.labels?.[0]?.textContent ?? '', options: [...x.options].map((o) => o.textContent), tabIndex: x.tabIndex };
    })()`, 'the conversation size, by its name');
    assert.equal(before!.value, '', 'Sin límite until one is chosen');
    assert.deepEqual(before!.options, ['Sin límite', '128K', '256K', '500K']);
    assert.equal(before!.label, 'Resumir la conversación al llegar a…', 'its accessible name');
    assert.equal(before!.tabIndex, 0, 'in the keyboard order');

    // 128K becomes the chosen size and reaches the server. A native select's arrows are the browser's
    // own (headless Chrome has no popup to drive); the change they end in is what is tested here.
    await page.eval(`(() => { const x = ${LIST}; x.value = '128000'; x.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await until(async () => {
      const json = JSON.parse(await readFile(join(s.home, 'settings.json'), 'utf8')) as { defaults?: { contextLimit?: number | null } };
      return json.defaults?.contextLimit === 128_000;
    }, '128K saved in the person\'s settings');
    await page.waitFor(`(${LIST})?.value === '128000'`, '128K on screen');

    // The phone lays the section out another way; the setting and the value stay.
    await page.setViewport(390, 844);
    await page.touch();
    await page.waitFor(`getComputedStyle(document.querySelector('.st-nav')).display === 'none' &&
      (${LIST})?.value === '128000'`, 'the size on the phone');
    assert.deepEqual(page.errors, []);
  } finally {
    await b.close();
    await s.close();
  }
});
