import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn, type Page } from './browser.ts';
import { startPrompt, type TaskTexts } from '../src/core/tasks/service.ts';
import { makeT } from '../src/shared/i18n/t.ts';

/**
 * El bucle de una tarea en un navegador de verdad: el proyecto se elige en la columna de datos,
 * «Lanzar sesión» abre la sesión, el agente entrega con deliver_task (paso del motor falso), Te toca
 * tiene una sola tarjeta para la tarea, pedir cambios la devuelve sin entrega, cerrar la sesión la
 * deja «Sin entregar», descartar la aparta y reabrir la vuelve a Backlog. Recargar conserva todo.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';
const TASK = 'Prepara el informe';

const taskCards = (page: Page, id: string): Promise<number> =>
  page.eval<number>(`document.querySelectorAll('[data-turn-key="task-${id}"]').length`);

test('the loop of a task: agent delivery, one card, changes, closed session, discard and reopen', { skip, timeout: 180_000 }, async () => {
  const first = startPrompt({ text: TASK, brief: null, criteria: null }, makeT('es') as unknown as TaskTexts);
  const s = await browserApp({
    [first]: [
      { show: { path: 'informe.md', caption: 'El informe' } },
      { deliverTask: { summary: 'El informe está listo' } },
      { text: 'Listo' },
    ],
  });
  const b = await openBrowser(chrome!, s.dir, 1280, 900);
  const page = b.page;
  try {
    const project = await s.project('proyecto');
    await writeFile(join(project, 'informe.md'), '# Informe\n');
    const { id } = (await (await s.post('/api/tasks', { text: TASK })).json()) as { id: string };
    await signIn(page, s);
    await goTo(page, '#/your-turn');
    await goTo(page, '#/tasks');
    await page.waitFor(`document.querySelector('[data-task="${id}"]')`, 'the task on the board');
    await page.mouseClick(`[data-task="${id}"] .tk-open`);
    await page.waitFor('document.querySelector(".bt-task-page")', 'the task page');
    assert.ok((await page.text()).includes('Por empezar'));
    assert.equal(await page.eval<boolean>('!!document.querySelector(".bt-task-page .ds-page-body textarea")'), false, 'the page opens in reading');
    await page.waitFor(`location.hash === '#/tasks/${id}'`, 'the task, in the address');
    // Closing it goes back to the list, and «atrás» leaves Tareas for the screen before the list:
    // closing consumes the step it opened, it does not leave a second copy of the list behind.
    await page.mouseClick('.bt-task-page .ds-page-back');
    await page.waitFor(`location.hash === '#/tasks' && !document.querySelector('.bt-task-page')`, 'closed, back on the list');
    await page.eval('history.back()');
    await page.waitFor(`location.hash === '#/your-turn'`, '«atrás» leaves Tareas');
    await goTo(page, '#/tasks');
    await page.mouseClick(`[data-task="${id}"] .tk-open`);
    await page.waitFor('document.querySelector(".bt-task-page")', 'the page again');
    // The project is chosen in the side column: it saves on change and «Lanzar sesión» is ready.
    await page.waitFor(`(() => {
      const sel = document.querySelector('.bt-task-page select[data-field="project"]');
      if (!sel) return false;
      const i = [...sel.options].findIndex((o) => o.value === ${JSON.stringify(project)});
      if (i < 0) return false;
      sel.selectedIndex = i;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      const start = [...document.querySelectorAll('.bt-task-page button')].find((b) => b.textContent.trim() === 'Lanzar sesión');
      return !!start && !start.disabled;
    })()`, 'the project chosen in the side column and «Lanzar sesión» ready');
    await page.click('Lanzar sesión', '.bt-task-page');
    await page.waitFor(`document.querySelector('.bt-task-stage')?.textContent?.includes('En revisión')`, 'the agent delivered and the task is in review');
    assert.ok(await page.eval<boolean>(`!!document.querySelector('.bt-task-page a[href*="document?doc="]')`), 'the delivery links the file it showed');
    // The panel was opened from the list, so closing it steps back in the history: a link out of
    // the panel must go where it says, not be undone by that step.
    await page.click('Abrir la sesión', '.bt-task-page');
    await page.waitFor(`location.hash.startsWith('#/session/')`, '«Abrir sesión» opens the session');
    // Te toca: one card for the task, with its name.
    await goTo(page, '#/your-turn');
    await page.waitFor(`document.body.innerText.includes(${JSON.stringify(TASK)})`, 'the task card in Te toca');
    assert.equal(await taskCards(page, id), 1, 'one card per task key');
    // The card opens the task detail: the reason goes to the same session.
    await page.eval(`(() => { const r = [...document.querySelectorAll('.ds-row')].find((x) => x.textContent.includes(${JSON.stringify(TASK)})); r.click(); })()`);
    await page.waitFor('document.querySelector(".bt-task-review")', 'the task review detail');
    await page.type('¿Qué hay que cambiar?', 'Faltan las cifras');
    await page.click('Pedir cambios');
    // The old delivery no longer covers the turn: an idle turn without a new one is «Sin entregar».
    await page.waitFor(`document.body.innerText.includes('Sin entregar')`, 'the task without delivery after the changes');
    // Closing the session leaves it «Sin entregar» too, and one card.
    const sid = (await s.get<{ task: { sessionId: string } }>(`/api/tasks/${id}`)).task.sessionId;
    await s.post(`/api/sessions/${sid}/close`, {});
    await page.waitFor(`document.body.innerText.includes('Sin entregar')`, 'still «Sin entregar» with its session closed');
    assert.equal(await taskCards(page, id), 1, 'still one card, the task one');
    // Discard from the panel, reopen from the discarded list.
    await goTo(page, '#/tasks');
    await page.mouseClick(`[data-task="${id}"] .tk-open`);
    await page.waitFor('document.querySelector(".bt-task-page")', 'the page again');
    await page.mouseClick('.bt-task-page .ds-action-trigger');
    await page.click('Descartar', '.bt-task-page');
    await page.waitFor(`document.querySelector('.bt-task-stage')?.textContent?.includes('Descartada')`, 'the task discarded');
    await page.click('Reabrir', '.bt-task-page');
    await page.waitFor(`document.querySelector('.bt-task-stage')?.textContent?.includes('Por empezar')`, 'the task reopened');
    // A reload keeps the task, its stage and its history: the address alone opens the panel.
    await page.goto(s.base);
    await goTo(page, `#/tasks/${id}`);
    await page.waitFor('document.querySelector(".bt-task-page")', 'the page, from the address after a reload');
    await page.waitFor(`document.querySelector('.bt-task-stage')?.textContent?.includes('Por empezar')`, 'Por empezar after reloading');
    assert.deepEqual(page.errors, []);
  } finally {
    await b.close();
    await s.close();
  }
});
