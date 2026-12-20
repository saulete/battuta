import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn, type Page } from './browser.ts';

/**
 * «Buscar en el chat» and the conversation's map in a real browser: the header's button opens the
 * bar, every occurrence is painted (CSS highlights), the current one is in view, landing in a folded
 * reasoning unfolds it, and a click on the map goes to that turn. On a phone the map is not drawn.
 * `BATTUTA_FIND_SHOT=<path>` keeps a screenshot of the chat with the bar open.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

const answers = Array.from({ length: 40 }, (_, i) => ({ text: i === 3 ? 'El presupuesto del proyecto sube un 10 %.' : `Respuesta ${i}: sigo con la tarea, paso a paso, sin novedades que contar.` }));
const turns = {
  largo: [
    { event: { type: 'assistant', messageId: 'f0', parentToolUseId: null, blocks: [{ kind: 'thinking', text: 'Primero miro el presupuesto que guardamos.' }] } },
    { event: { type: 'assistant', messageId: 'f1', parentToolUseId: null, blocks: [{ kind: 'tool_use', id: 'ft1', name: 'Bash', input: { command: 'ls docs' } }] } },
    { event: { type: 'tool-result', toolUseId: 'ft1', text: 'presupuesto.md\nplan.md', isError: false } },
    ...answers,
    { text: 'Resumen: el presupuesto queda cerrado.' },
  ],
} as never;

/** The search's highlights as the browser holds them: how many occurrences, and the current one's text and place. */
const painted = (page: Page) => page.eval<{ all: number; current: string; inView: boolean }>(`(() => {
  const all = CSS.highlights.get('chat-find');
  const cur = CSS.highlights.get('chat-find-current');
  const r = cur ? [...cur][0] : null;
  const chat = document.querySelector('.chat').getBoundingClientRect();
  const box = r ? r.getBoundingClientRect() : null;
  return { all: all ? all.size : 0, current: r ? r.toString() : '', inView: !!box && box.top >= chat.top && box.bottom <= chat.bottom };
})()`);

/** Whether the current occurrence is inside the chat's view. */
const inView = `() => { const cur = CSS.highlights.get('chat-find-current'); const r = cur ? [...cur][0] : null; if (!r) return false;
  const chat = document.querySelector('.chat').getBoundingClientRect(); const box = r.getBoundingClientRect();
  return box.height > 0 && box.top >= chat.top && box.bottom <= chat.bottom; }`;

test('the search over a long chat: painted, counted, unfolded, and the map goes to a turn', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp(turns);
  const b = await openBrowser(chrome!, s.dir, 1280, 860);
  const page = b.page;
  try {
    const proj = await s.project();
    const sid = await s.session(proj, 'largo');
    await signIn(page, s);
    await goTo(page, `#/session/${sid}`);
    await page.waitFor(`document.body.innerText.includes('el presupuesto queda cerrado')`, 'the chat drawn');

    await page.mouseClick('.bt-session-find-btn');
    await page.waitFor(`document.activeElement?.matches('.chat-find input')`, 'the bar open with the focus in it');
    await page.type('Buscar en esta conversación', 'PRESUPUESTO');
    await page.waitFor(`document.querySelector('.chat-find-count')?.textContent === '4 de 4'`, 'the count, starting from the bottom');
    // The ones drawn are painted: the answers (the reasoning and the call's output are still folded).
    await page.waitFor(`CSS.highlights.get('chat-find')?.size === 2`, 'the occurrences drawn, painted');
    await page.waitFor(`(${inView})()`, 'the current one in view');
    assert.equal((await painted(page)).current.toLowerCase(), 'presupuesto', 'the current one is the word, whatever its capitals');

    // Back to the first: inside the folded reasoning, which unfolds.
    await page.mouseClick('.chat-find button[aria-label="Coincidencia siguiente"]');
    await page.waitFor(`document.querySelector('.chat-find-count')?.textContent === '1 de 4'`, 'the first occurrence');
    await page.waitFor(`!!document.querySelector('.thinking-text')`, 'the reasoning unfolded');
    await page.waitFor(`(() => { const r = [...(CSS.highlights.get('chat-find-current') ?? [])][0]; return !!r && !!r.startContainer.parentElement?.closest('.thinking-text'); })()`, 'the current one inside the reasoning');
    await page.waitFor(`(${inView})()`, 'scrolled to it');
    if (process.env.BATTUTA_FIND_SHOT) await page.screenshot(process.env.BATTUTA_FIND_SHOT);

    // Esc closes it: the marks go, the turn is not touched.
    await page.key('Escape');
    await page.waitFor(`!document.querySelector('.chat-find') && !CSS.highlights.has('chat-find')`, 'the bar and its marks gone');

    // The map: a click on its last mark goes to the last answer.
    const widths = await page.eval<{ strip: number; track: number }>(`({ strip: document.querySelector('.chat-map').getBoundingClientRect().width, track: document.querySelector('.chat-map-track').getBoundingClientRect().width })`);
    assert.ok(widths.strip >= 24, `the strip takes a press of 24 px or more (${widths.strip})`);
    assert.equal(widths.track, 14, 'what is drawn stays a narrow track');
    const marks = await page.eval<number>(`document.querySelectorAll('.chat-map .chat-map-mark').length`);
    assert.equal(marks, answers.length + 2, 'a mark for the message and for each answer');
    await page.eval(`document.querySelector('.chat').scrollTop = 0`);
    await page.waitFor(`document.querySelector('.chat').scrollTop === 0`, 'the chat at the top');
    await page.mouseClick('.chat-map .chat-map-mark:last-of-type');
    await page.waitFor(`(() => { const c = document.querySelector('.chat'); return c.scrollHeight - c.scrollTop - c.clientHeight < 60; })()`, 'the chat at its last turn');

    // On a phone the edge is the thumb's: no map, the bar still opens from the header.
    await page.setViewport(390, 800);
    await page.waitFor(`innerWidth === 390 && getComputedStyle(document.querySelector('.chat-map')).display === 'none'`, 'no map on a phone');
    assert.deepEqual(page.errors, [], 'no exception in the page');
  } finally { await b.close(); await s.close(); }
});
