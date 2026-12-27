import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn } from './browser.ts';
import { until } from './until.ts';

/**
 * End to end in a real browser, with the real server and the fake engine: «Todas las sesiones» from
 * Sesiones' column; a session opened from it and «‹ Todas las sesiones», back to the same filter with
 * the focus on its row; an open one that works, deleted from its row; several closed at once and
 * Deshacer. Skipped where there is no Chrome.
 */
const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

test('all the sessions: open one and come back to the same place, delete one that works, close several and undo (1440)', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp({ 'trabaja sin parar': [
    { event: { type: 'assistant', messageId: 'm1', parentToolUseId: null, blocks: [{ kind: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a.ts' } }] } },
    { hold: true },
  ] } as never);
  const b = await openBrowser(chrome!, s.dir, 1440, 900);
  const { page } = b;
  // Where the assistant lists its processes: without it nothing is deleted (nobody knows who uses it).
  await mkdir(join(s.dir, 'claude', 'sessions'), { recursive: true });
  try {
    const cwd = await s.project();
    const start = async (text: string, name: string) => ((await (await s.post('/api/sessions', { cwd, text, name, permissionMode: 'default' })).json()) as { id: string }).id;
    await start('hola', 'primera');
    await start('dos', 'segunda');
    const busy = await start('trabaja sin parar', 'ocupada');
    const status = async (name: string) => (await s.get<{ name: string; status: string }[]>('/api/sessions')).find((x) => x.name === name)?.status;
    const row = (name: string) => `[...document.querySelectorAll('.bt-sl-row')].find((r) => r.querySelector('.ds-row-title').textContent === ${JSON.stringify(name)})`;
    const press = (name: string, word: string) => page.eval(`(() => { const x = [...${row(name)}.querySelectorAll('.bt-sl-actions button')].find((b) => b.textContent === ${JSON.stringify(word)}); x.focus(); x.click(); })()`);
    const yes = async (title: string) => {
      await page.waitFor(`(document.querySelector('.ds-dialog')?.textContent ?? '').includes(${JSON.stringify(title)})`, `the question «${title}»`);
      await page.eval(`document.querySelector('.ds-dialog .ds-btn--danger').click()`);
    };
    await signIn(page, s);
    await page.focused();

    await goTo(page, '#/sessions');
    await page.waitFor(`document.querySelector('a.bt-sc-all')?.textContent === 'Todas las sesiones · 3'`, 'the line in the column');
    await page.eval(`document.querySelector('a.bt-sc-all').click()`);
    await page.waitFor(`document.querySelectorAll('.bt-sl-row').length === 3 && document.querySelector('h1').textContent === 'Todas las sesiones · 3'`, 'the page');

    // A filter, one opened, and back by its own «‹»: the filter and the focus as they were.
    await page.eval(`[...document.querySelectorAll('.bt-sl [role="radio"]')].find((r) => r.textContent.startsWith('Abiertas')).click()`);
    await page.waitFor(`location.hash === '#/sessions/all?only=open'`, 'the filter in the address');
    await page.eval(`${row('segunda')}.querySelector('.bt-sl-open').click()`);
    await page.waitFor(`(document.querySelector('a.bt-session-back')?.textContent ?? '').includes('Todas las sesiones') && !!document.querySelector('.bt-sessions-col')`, 'the session, with its way back and the column');
    await page.eval(`document.querySelector('a.bt-session-back').click()`);
    await page.waitFor(`location.hash === '#/sessions/all?only=open' && document.activeElement === ${row('segunda')}?.querySelector('.bt-sl-open')`, 'the same place, the focus on its row');

    // One that works: a single question, and it is gone from the server and the list, which stays.
    await page.waitFor(`${row('ocupada')}.textContent.includes('trabajando')`, 'it works');
    await press('ocupada', 'Borrar');
    await yes('¿Borrar ocupada?');
    // The row leaves the filtered list as soon as the server closes it, while its process may still
    // be ending before the delete finishes: wait for it to be gone from the server too.
    await until(async () => (await status('ocupada')) === undefined, 'the working one deleted on the server');
    await page.waitFor(`document.querySelectorAll('.bt-sl-row').length === 2 && location.hash === '#/sessions/all?only=open'`, 'out of the list, which stays');
    assert.equal((await s.get<{ id: string }[]>('/api/sessions')).some((x) => x.id === busy), false);
    assert.equal(await page.eval<boolean>(`document.activeElement.classList.contains('bt-sl-open')`), true, 'the focus on the row in its place');

    // Several at once, and Deshacer.
    await page.eval(`document.querySelectorAll('.bt-sl-row input[type="checkbox"]').forEach((x) => x.click())`);
    await page.waitFor(`(document.querySelector('.bt-sl-bar')?.textContent ?? '').startsWith('2 elegidas')`, 'the bar');
    await page.eval(`[...document.querySelectorAll('.bt-sl-bar button')].find((x) => x.textContent === 'Cerrar').click()`);
    await yes('¿Cerrar 2 sesiones?');
    await page.waitFor(`document.body.textContent.includes('2 sesiones cerradas') && document.querySelectorAll('.bt-sl-row').length === 0`, 'both closed, none left with the filter');
    assert.equal(await status('primera'), 'closed');
    await page.eval(`[...document.querySelectorAll('button')].find((x) => x.textContent === 'Deshacer').click()`);
    await page.waitFor(`document.querySelectorAll('.bt-sl-row').length === 2`, 'both back');
    assert.equal(await status('segunda'), 'open');
    assert.deepEqual(page.errors, [], 'no exception in the page');
  } finally { await b.close(); await s.close(); }
});
