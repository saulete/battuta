import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn, type Page } from './browser.ts';
import { until } from './until.ts';

/**
 * Task proposals in a real browser: an update shows its before/after in Te toca, the person edits
 * the proposed title before accepting, and the task opens with it; a removal waits and, accepted,
 * takes the task out. Nothing is written before the person's yes.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

const clickRow = (page: Page, name: string) =>
  page.eval(`(() => { const r = [...document.querySelectorAll('.ds-row')].find((x) => x.textContent.includes(${JSON.stringify(name)})); if (!r) return false; r.click(); return true; })()`);

test('an update and a removal of a task, from Te toca to the task', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1280, 900);
  const page = b.page;
  try {
    const project = await s.project('proyecto');
    const task = (await (await s.post('/api/tasks', { text: 'Revisar los precios', project, brief: 'Antes' })).json()) as { id: string };
    await s.session(project, `proposetaskupdate:${task.id}`);
    await signIn(page, s);
    await goTo(page, '#/your-turn');
    await page.waitFor(`document.body.innerText.includes('Revisar los precios')`, 'the update card in Te toca');
    assert.equal(await clickRow(page, 'Revisar los precios'), true, 'the update row opens');
    await page.waitFor('document.querySelector(".bt-task-diff")', 'the before/after of the change');
    const diff = await page.text();
    assert.ok(diff.includes('Antes') && diff.includes('Después'), diff);
    assert.ok(diff.includes('Con IVA y una nota por diferencia'), diff);
    // The keyboard: Escape closes the card and leaves the focus on its row; Enter opens it again.
    await page.waitFor('document.activeElement?.id?.startsWith("tpp-accept-")', 'the primary action focused');
    await page.key('Escape');
    await page.waitFor('!document.querySelector(".bt-task-diff")', 'the card closed with Escape');
    await page.waitFor('document.activeElement?.matches(\'[data-turn-key^="task-proposal-"]\')', 'the focus returns to the row');
    await page.key('Enter');
    await page.waitFor('document.querySelector(".bt-task-diff")', 'the card opened with Enter');
    // Tab to Editar, Enter opens the form, Escape cancels it and returns the focus to Editar.
    await page.waitFor('document.activeElement?.id?.startsWith("tpp-accept-")', 'the primary action focused again');
    await page.key('Tab');
    await page.waitFor('document.activeElement?.textContent?.trim() === "Editar"', 'Tab reaches Editar');
    await page.key('Enter');
    await page.waitFor('document.querySelector(".bt-task-fields input[type=text]")', 'the form opened with Enter');
    await page.waitFor('document.activeElement?.id?.startsWith("tpp-text-")', 'the first field takes the focus');
    await page.eval(`(() => {
      const input = document.querySelector('.bt-task-fields input[type=text]');
      input.value = 'TEXTO QUE CANCELÉ';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await page.key('Escape');
    await page.waitFor('!document.querySelector(".bt-task-fields")', 'the form cancelled with Escape');
    await page.waitFor('document.activeElement?.textContent?.trim() === "Editar"', 'the focus goes back to Editar');
    assert.ok((await page.text()).includes('Revisar los precios con IVA'), 'the cancelled value is not shown or applied');
    // Open again, change the title, Tab to the brief and accept.
    await page.key('Enter');
    await page.waitFor('document.querySelector(".bt-task-fields input[type=text]")', 'the form again');
    await page.eval(`(() => {
      const input = document.querySelector('.bt-task-fields input[type=text]');
      input.value = 'Revisar los precios con IVA y descuento';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await page.click('Guardar y aceptar');
    await page.waitFor('document.querySelector(".bt-task-page")', 'the task page');
    assert.equal(await page.eval<string>('location.hash'), `#/tasks/${task.id}`, 'the task after accepting');
    assert.ok((await page.text()).includes('Revisar los precios con IVA y descuento'), 'the task has the approved title');

    // A removal of another task: the card names its mode, and accepting takes it out.
    const gone = (await (await s.post('/api/tasks', { text: 'Apuntar una idea', project })).json()) as { id: string };
    await s.session(project, `proposetaskremove:${gone.id}`);
    await goTo(page, '#/your-turn');
    await page.waitFor(`document.body.innerText.includes('Apuntar una idea')`, 'the removal card in Te toca');
    assert.equal(await clickRow(page, 'Apuntar una idea'), true, 'the removal row opens');
    await page.waitFor('document.querySelector(".bt-task-removal-title")', 'the removal detail');
    // What it does with the task, in today's words: a removal offers to delete it.
    await page.waitFor(`document.body.innerText.includes('Borrarla')`, 'the card says how it would go');
    await page.click('Aceptar');
    await until(async () => ((await s.get<{ error?: string }>(`/api/tasks/${gone.id}`)).error === 'not-found'), 'the task removed');
    assert.deepEqual(page.errors, []);
  } finally {
    await b.close();
    await s.close();
  }
});
