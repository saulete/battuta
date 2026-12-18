import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn, type Page } from './browser.ts';

/**
 * El tablero de Tareas en un navegador de verdad: cinco columnas por etapa, «Cuándo» como filtro,
 * una tarea principal con su subtarea y una tarea descartada detrás de su pliegue. «···» usa las
 * transiciones de siempre: una tarea va a Hecha y vuelve a Backlog.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

const headings = (page: Page): Promise<string[]> =>
  page.eval<string[]>(`[...document.querySelectorAll('.tk-col > .tk-col-title')].map((x) => x.innerText.replace(/\\s+/g, ' ').trim())`);
const inColumn = (page: Page, stage: string, id: string): Promise<boolean> =>
  page.eval<boolean>(`!!document.querySelector('.tk-col--${stage} [data-task="${id}"]')`);
const chooseMenu = async (page: Page, id: string, label: string): Promise<void> => {
  await page.mouseClick(`[data-task="${id}"] .ds-action-trigger`);
  await page.waitFor(`[...document.querySelectorAll('[data-task="${id}"] [role="menuitem"]')].some((b) => b.textContent.trim() === ${JSON.stringify(label)})`, `the «${label}» action of ${id}`);
  await page.click(label, `[data-task="${id}"]`);
};

test('the board: stage columns, the «Cuándo» filter, a feature with its slice, moving a card and the discarded fold', { skip, timeout: 120_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1280, 900);
  const page = b.page;
  try {
    const project = await s.project('proyecto');
    const json = async (path: string, body: unknown) => (await (await s.post(path, body)).json()) as { id: string };
    const backlog = await json('/api/tasks', { text: 'Renovar el dominio' });
    await s.post(`/api/tasks/${backlog.id}`, { brief: 'El **informe** con [las cifras](https://example.com/cifras).', criteria: '- [ ] Con cifras' });
    const today = await json('/api/tasks', { text: 'Llamar al banco' });
    await s.post(`/api/tasks/${today.id}`, { group: 'today' });
    const feature = await json('/api/tasks', { text: 'Tarea principal: la tienda', project, group: 'today' });
    const { slice } = (await (await s.post(`/api/tasks/${feature.id}/slices`, { text: 'Subtarea: los pagos' })).json()) as { slice: { id: string } };
    const gone = await json('/api/tasks', { text: 'Apartada' });
    await s.post(`/api/tasks/${gone.id}/discard`, {});

    await signIn(page, s);
    await goTo(page, '#/tasks');
    await page.waitFor('document.querySelector(".tk-table")', 'the table');
    await page.click('Tablero');
    await page.waitFor('document.querySelector(".tk-board")', 'the board');
    assert.deepEqual(await headings(page), ['Por empezar 4', 'En marcha 0', 'Esperando 0', 'En revisión 0', 'Hecha 0']);
    assert.equal(await inColumn(page, 'backlog', backlog.id), true, 'the unsorted task is in Backlog');
    assert.equal(await inColumn(page, 'backlog', today.id), true, '«Cuándo» does not make a column');
    assert.ok(await page.eval<boolean>(`document.querySelector('[data-task="${feature.id}"] .tk-card-subtasks')?.textContent?.includes('0/1')`), 'the main task shows its progress');
    assert.ok(await page.eval<boolean>(`document.querySelector('[data-task="${slice.id}"] .tk-slice-mark') !== null`), 'the subtask is a card of its own');
    assert.ok(await page.eval<boolean>(`document.querySelector('[data-task="${slice.id}"] .tk-slice-parent')?.textContent?.includes('Tarea principal: la tienda')`), 'the subtask names its main task');
    assert.equal(await page.eval<boolean>(`!!document.querySelector('[data-task="${gone.id}"]')`), false, 'a discarded task is not on the board');

    // The title opens the task's page in reading: the brief as Markdown, no forms until Editar.
    await page.mouseClick(`[data-task="${backlog.id}"] .tk-open`);
    await page.waitFor('document.querySelector(".bt-task-page")', 'the task page');
    assert.equal(await page.eval<boolean>('!!document.querySelector(".bt-task-page .ds-page-body textarea")'), false, 'the page opens in reading');
    await page.waitFor('document.querySelector(".bt-task-page .bt-task-md strong")', 'the brief rendered as Markdown');
    assert.equal(await page.eval<string>('document.querySelector(".bt-task-page .bt-task-md a")?.getAttribute("href")'), 'https://example.com/cifras', 'the link is clickable');
    await page.click('Editar', '.bt-task-page');
    await page.waitFor('document.querySelector(".bt-task-page textarea")', 'the forms after Editar');
    await page.click('Cancelar', '.bt-task-page');
    await page.waitFor('!document.querySelector(".bt-task-page textarea")', 'back to reading');
    await page.mouseClick('.bt-task-page .ds-page-back');
    await page.waitFor('!document.querySelector(".bt-task-page")', 'the page closed');

    // «Cuándo»: Hoy leaves only its card; Todas brings the board back.
    await page.click('Hoy', '.tk-filter');
    await page.waitFor(`[...document.querySelectorAll('.tk-filter [role="radio"]')].find((b) => b.textContent.trim() === 'Hoy')?.getAttribute('aria-checked') === 'true'`, 'the Hoy filter');
    assert.equal(await inColumn(page, 'backlog', today.id), true);
    assert.equal(await inColumn(page, 'backlog', backlog.id), false);
    assert.deepEqual(await headings(page), ['Por empezar 3', 'En marcha 0', 'Esperando 0', 'En revisión 0', 'Hecha 0']);
    await page.click('Todas', '.tk-filter');
    await page.waitFor(`[...document.querySelectorAll('.tk-filter [role="radio"]')].find((b) => b.textContent.trim() === 'Todas')?.getAttribute('aria-checked') === 'true'`, 'the Todas filter');

    // «···»: Backlog to Hecha and back, with the transitions the panel already has.
    assert.equal(await page.eval<boolean>(`!!document.querySelector('[data-task="${backlog.id}"] input[type="checkbox"]')`), false, 'no checkbox on the card');
    await chooseMenu(page, backlog.id, 'Marcar hecha');
    await page.waitFor(`!!document.querySelector('.tk-col--done [data-task="${backlog.id}"]')`, 'the card in Hecha');
    await chooseMenu(page, backlog.id, 'Deshacer');
    await page.waitFor(`!!document.querySelector('.tk-col--backlog [data-task="${backlog.id}"]')`, 'the card back in Backlog');

    // The discarded fold keeps it out of the columns until it is unfolded.
    await page.mouseClick('.tk-discarded-toggle');
    await page.waitFor(`document.querySelector('.tk-discarded-toggle')?.getAttribute('aria-expanded') === 'true'`, 'the discarded fold');
    assert.equal(await page.eval<boolean>(`!!document.querySelector('[data-task="${gone.id}"]')`), true, 'the discarded card is behind the fold');
    assert.deepEqual(page.errors, []);
  } finally {
    await b.close();
    await s.close();
  }
});
