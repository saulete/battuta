import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn } from './browser.ts';

/**
 * The folder browser of «Añadir proyecto» with a long list of folders: the list scrolls inside the
 * dialog and «Elegir esta carpeta» stays on screen, on a desktop window and on a phone. The dialog
 * piece bounds its own height; no screen writes one by hand.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

for (const [name, w, h] of [['desktop', 1280, 800], ['phone', 390, 844]] as const) {
  test(`a long folder list scrolls inside the browser and its buttons stay in view (${name})`, { skip, timeout: 120_000 }, async () => {
    const s = await browserApp({});
    const many = join(await realpath(s.dir), 'muchas');
    for (let i = 1; i <= 45; i++) await mkdir(join(many, `Carpeta ${String(i).padStart(2, '0')}`), { recursive: true });
    const b = await openBrowser(chrome!, s.dir, w, h);
    const page = b.page;
    try {
      if (w < 600) { await page.setViewport(w, h); await page.touch(); }
      await signIn(page, s);
      await goTo(page, '#/projects');
      await page.click('Añadir proyecto');
      await page.click('Carpeta de este equipo');
      await page.waitFor('!!document.querySelector("#project-browse")', 'the «Explorar…» button');
      await page.eval('document.querySelector("#project-browse").click()');
      await page.waitFor('!!document.querySelector(".folder-picker .picker-paste input")', 'the folder browser');
      await page.type('Ir a una ruta', many);
      await page.waitFor('!document.querySelector(".folder-picker .picker-paste button[type=submit]").disabled', '«Ir» enabled');
      await page.eval('document.querySelector(".folder-picker .picker-paste button[type=submit]").click()');
      await page.waitFor('document.querySelectorAll(".folder-picker .picker-row").length === 45', 'the 45 folders listed');
      const m = await page.eval<{ vh: number; top: number; bottom: number; choose: number; cancel: number; scrolls: boolean }>(`(() => {
        const d = document.querySelector('.folder-picker').getBoundingClientRect();
        const list = document.querySelector('.folder-picker .picker-list');
        return {
          vh: innerHeight, top: d.top, bottom: d.bottom,
          choose: document.querySelector('.folder-picker .picker-choose').getBoundingClientRect().bottom,
          cancel: [...document.querySelectorAll('.folder-picker .ds-dialog-actions button')][0].getBoundingClientRect().bottom,
          scrolls: list.scrollHeight > list.clientHeight + 1,
        };
      })()`);
      assert.ok(m.top >= 0 && m.bottom <= m.vh + 0.5, `the browser fits the window (${m.top}–${m.bottom} of ${m.vh})`);
      assert.ok(m.choose <= m.vh && m.cancel <= m.vh, `«Elegir esta carpeta» and «Cancelar» are on screen (${m.choose}, ${m.cancel} of ${m.vh})`);
      assert.ok(m.scrolls, 'the list scrolls inside the browser');
      // The last folder is reached by scrolling the list, and choosing still works.
      await page.eval('document.querySelector(".folder-picker .picker-list").scrollTop = 1e6');
      await page.click('Elegir esta carpeta');
      await page.waitFor('!document.querySelector(".folder-picker")', 'the browser closed');
      const field = await page.eval<string>('[...document.querySelectorAll(".add-dialog input")].map((i) => i.value).find(Boolean) ?? ""');
      assert.equal(field, many, 'the chosen folder is in the field');
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
      await s.close();
    }
  });
}
