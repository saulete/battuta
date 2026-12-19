import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn, type Page } from './browser.ts';

/**
 * End to end in a real browser (Chrome), 4B: «✦ Editar con IA» of a routine opens its session with
 * the routine's canvas — Vista (the draft as a document) and Editar (the «Automatizar» panel) — and
 * the chat beside it, with «‹» back to the routine and the rail still on Automatizar. The address
 * keeps the session and its origin; a reload draws the same canvas; on a phone, one column at a time.
 * Skipped where there is no Chrome.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

const canvas = (page: Page) => page.eval<string>(`document.querySelector('.bt-session-canvas')?.innerText ?? ''`);

test('a proposal that arrives while Vista is in front fills it, without opening Editar (1440)', { skip, timeout: 120_000 }, async () => {
  const turns: Record<string, unknown[]> = {};
  const s = await browserApp(turns as never);
  const b = await openBrowser(chrome!, s.dir, 1440, 900);
  const page = b.page;
  try {
    const proj = await s.project();
    const made = (await (await s.post('/api/routines', {
      draft: { projectPath: proj, name: 'Informe del día', schedule: '0 9 * * *', prompt: 'Resume el día en cinco líneas.' },
      choice: {},
    })).json()) as { id: string };
    // The assistant's next turn proposes a change of that same routine (its id is known only now).
    turns['Revisa el orden'] = [{ propose: { name: 'Informe del día', kind: 'ai', schedule: '0 8 * * *', prompt: 'Resume el día en tres líneas.', replaces: made.id } }, { text: 'Listo.' }];
    await signIn(page, s);
    await goTo(page, `#/routines/r-${made.id}`);
    await page.click('Ajustes');
    await page.click('Mejorarla con IA');
    await page.waitFor(`!!document.querySelector('.bt-session-canvas')`, 'the session with the routine canvas');
    assert.match(await canvas(page), /Resume el día en cinco líneas/, 'the draft as it was, in Vista');
    // The person sends a message without leaving Vista.
    await page.eval(`(() => {
      const t = document.querySelector('textarea.bt-composer-textarea');
      if (!t) return 'no-box';
      t.value = 'Revisa el orden';
      t.dispatchEvent(new Event('input', { bubbles: true }));
      return 'ok';
    })()`);
    await page.click('Enviar');
    await page.waitFor(`(document.querySelector('.bt-session-canvas')?.innerText ?? '').includes('Resume el día en tres líneas')`, 'the Vista following the proposal');
    assert.match(await canvas(page), /Cada día a las 08:00/, 'and its schedule');
    assert.ok(await page.eval(`!!document.querySelector('.ac-automate-hidden form#automate-form')`), 'the panel is behind, not in front');
  } finally { await b.close(); await s.close(); }
});

test('a routine\'s canvas in its editing session: opened from the routine, Vista and Editar, a reload, and 390', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1440, 900);
  const page = b.page;
  try {
    const proj = await s.project();
    const made = await (await s.post('/api/routines', {
      draft: { projectPath: proj, name: 'Informe del día', schedule: '0 9 * * *', prompt: 'Resume el día en cinco líneas.' },
      choice: {},
    })).json() as { id: string };
    await signIn(page, s);
    await goTo(page, `#/routines/r-${made.id}`);
    await page.waitFor(`!!document.querySelector('.ds-canvas-bar')`, 'the routine canvas');
    await page.click('Ajustes');
    await page.click('Mejorarla con IA');
    const sid = await page.waitFor<string>(`/^#\\/session\\/[^/]+/.test(location.hash) && !!document.querySelector('.bt-session-canvas') ? location.hash.split('/')[2].split('?')[0] : ''`, 'the session with the routine canvas');
    const hash = await page.eval<string>('location.hash');
    assert.match(hash, new RegExp(`\\?from=routines%3Ar-${made.id}$`), 'the session keeps its origin, and no tab of its own');
    assert.ok((await page.eval<string[]>(`[...document.querySelectorAll('.bt-rail-item.is-active')].map((x) => x.getAttribute('aria-label') ?? x.innerText)`)).some((x) => /Automatizar/.test(x)), 'the rail stays on Automatizar');
    assert.ok(await page.eval(`!!document.querySelector('[data-pane="chat"]')`), 'the chat, beside the canvas');
    assert.match(await canvas(page), /Informe del día/);
    assert.match(await canvas(page), /Resume el día en cinco líneas/, 'the draft as a document');
    // Its Editar tab is the «Automatizar» panel; what is typed there shows in the Vista, which follows the draft.
    await page.click('Editar');
    await page.waitFor(`/Cambio de rutina/.test(document.querySelector('.automate')?.innerText ?? '')`, 'the change form');
    await page.eval(`(() => { const i = document.querySelector('.automate #rn-name'); if (!i) return 'missing'; i.value = 'Informe del mes'; i.dispatchEvent(new Event('input', { bubbles: true })); return 'ok'; })()`);
    await page.click('Vista');
    await page.waitFor(`(document.querySelector('.bt-session-canvas')?.innerText ?? '').includes('Informe del mes')`, 'the Vista follows the draft');
    // A reload: the same session, its origin and the element canvas, never the session's own tabs.
    // A mark on the old page: it is gone once the reloaded one answers, never mistaken for it.
    await page.eval('window.__beforeReload = true; setTimeout(() => location.reload(), 0); true');
    await page.waitFor(`!window.__beforeReload && /^#\\/session\\//.test(location.hash) && !!document.querySelector('.bt-session-canvas')`, 'the canvas after a reload');
    assert.match(await page.eval<string>('location.hash'), new RegExp(`\\?from=routines%3Ar-${made.id}$`));
    // The canvas's tabs are drawn with it: waited for, since the canvas itself is there a moment before.
    await page.waitFor(`!!document.querySelector('.bt-work-toolbar [role="tab"]')`, 'the canvas tabs, not the session\'s');
    assert.equal(await page.eval(`[...document.querySelectorAll('.bt-work-toolbar [role="tab"]')].length`), 2, 'Vista and Editar');
    // A phone: one column; the chat first, its tabs open the element canvas, its × comes back.
    await page.setViewport(390, 844);
    await page.waitFor(`!!document.querySelector('[data-pane="chat"]')`, 'the chat on a phone');
    const tab = await page.waitFor<string>(`(() => { const t = [...document.querySelectorAll('.bt-session-pane [role="tab"]')].find((x) => (x.getAttribute('aria-label') ?? x.innerText.trim()) === 'Vista'); if (!t) return ''; t.click(); return 'ok'; })()`, 'the canvas tabs in the chat');
    assert.equal(tab, 'ok', 'the element canvas, in the chat\'s tabs');
    await page.waitFor(`!!document.querySelector('[data-pane="work"] .bt-session-canvas') && !document.querySelector('[data-pane="chat"]')`, 'one column: the canvas');
    assert.ok(sid);
    assert.deepEqual(page.errors, [], 'no exception in the page');
  } finally {
    await b.close();
    await s.close();
  }
});
