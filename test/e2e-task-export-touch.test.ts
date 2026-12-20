import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn } from './browser.ts';

/**
 * La pieza del menú en un móvil de verdad: con el dedo emulado se abre «···» de una tarea y cada
 * opción (Exportar y Exportar a Word incluidas) mide al menos 44 px, igual que su disparador.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

test('on a phone a finger opens the task menu and every option is a 44 px target', { skip, timeout: 120_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 390, 844);
  const page = b.page;
  try {
    const project = await s.project('proyecto');
    const made = await s.post('/api/tasks', { text: 'Exportar desde el móvil', project });
    assert.equal(made.status, 200);
    const task = (await made.json()) as { id: string };
    await signIn(page, s);
    await goTo(page, `#/tasks/${task.id}`);
    await page.waitFor('document.querySelector(".bt-task-page .bt-task-more .ds-action-trigger")', 'the task actions trigger');
    await page.touch();
    assert.equal(await page.eval<boolean>(`matchMedia('(pointer: coarse)').matches`), true, 'a touch screen');
    await page.tap('.bt-task-page .bt-task-more .ds-action-trigger');
    await page.waitFor(`[...document.querySelectorAll('.bt-task-page .bt-task-more [role="menuitem"]')].length >= 2`, 'the actions menu open');
    const sizes = await page.eval<{ trigger: { w: number; h: number }; items: { label: string; w: number; h: number }[] }>(`(() => {
      const t = document.querySelector('.bt-task-page .bt-task-more .ds-action-trigger').getBoundingClientRect();
      const items = [...document.querySelectorAll('.bt-task-page .bt-task-more [role="menuitem"]')].map((b) => {
        const r = b.getBoundingClientRect();
        return { label: b.innerText.trim(), w: r.width, h: r.height };
      });
      return { trigger: { w: t.width, h: t.height }, items };
    })()`);
    assert.ok(sizes.trigger.w >= 44 && sizes.trigger.h >= 44, `the trigger is 44 px: ${JSON.stringify(sizes.trigger)}`);
    assert.ok(sizes.items.some((i) => i.label === 'Exportar'), 'the Markdown export is in the menu');
    assert.ok(sizes.items.some((i) => i.label === 'Exportar a Word'), 'the Word export is in the menu');
    for (const item of sizes.items) assert.ok(item.w >= 44 && item.h >= 44, `option «${item.label}» is 44 px: ${JSON.stringify(item)}`);
    assert.deepEqual(page.errors, []);
  } finally {
    await b.close();
    await s.close();
  }
});
