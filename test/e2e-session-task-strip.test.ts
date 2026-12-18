import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn, type Page } from './browser.ts';

/**
 * The strip of a session's background tasks: one line with the latest one and a counter for the rest,
 * folded by default; unfolded, every task as before. The time never breaks in two, the description
 * cedes with «…» and its whole text in the tooltip, and the clock does not turn the live region into
 * a per-second announcement. At a laptop's width, where the strip has room to misbehave.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

const LONG = 'un informe largo que se queda trabajando en segundo plano con un nombre que no cabe entero';

const turns = {
  fondo: [
    { event: { type: 'task', phase: 'started', taskId: 't1', description: 'npm test -- --watch' } },
    { event: { type: 'task', phase: 'started', taskId: 't2', description: LONG } },
    { event: { type: 'task', phase: 'started', taskId: 't3', description: `otra ${LONG}` } },
    { text: 'Listo' },
  ],
} as never;

interface StripView {
  chips: { text: string; time: { rects: number; hidden: string | null }; cut: boolean; title: string }[];
  toggle: { expanded: string | null; label: string | null; text: string } | null;
}

/** What the strip shows: each chip with its clock, and the counter. */
const strip = (page: Page) => page.eval<StripView>(`(() => {
  const s = document.querySelector('.task-strip');
  const chips = [...s.querySelectorAll('.task-chip')].map((chip) => {
    const el = chip.querySelector('.ellipsis');
    const time = chip.querySelector('.task-time');
    return {
      text: el?.textContent ?? '',
      title: el?.getAttribute('title') ?? '',
      cut: !!el && el.scrollWidth > el.clientWidth + 1,
      time: { rects: time?.getClientRects().length ?? 0, hidden: time?.getAttribute('aria-hidden') ?? null },
    };
  });
  const toggle = s.querySelector('.task-more');
  return {
    chips,
    toggle: toggle ? { expanded: toggle.getAttribute('aria-expanded'), label: toggle.getAttribute('aria-label'), text: toggle.textContent.trim() } : null,
  };
})()`);

test('the background strip in one line: the latest task, a counter, and a clock that never breaks', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp(turns);
  const b = await openBrowser(chrome!, s.dir, 1280, 900);
  const page = b.page;
  try {
    const proj = await s.project();
    const sid = await s.session(proj, 'fondo');
    await signIn(page, s);
    await goTo(page, `#/session/${sid}`);
    await page.waitFor(`!!document.querySelector('.task-strip .task-chip')`, 'the strip with its tasks');

    // Folded: the task that started last, its clock on one line, and how many are left.
    const folded = await strip(page);
    assert.equal(folded.chips.length, 1, `one chip when folded (${JSON.stringify(folded)})`);
    assert.match(folded.chips[0]!.text, /^otra /, 'the latest to start');
    assert.equal(folded.chips[0]!.time.rects, 1, `the clock on one line (${JSON.stringify(folded.chips[0])})`);
    assert.equal(folded.chips[0]!.time.hidden, 'true', 'the clock stays out of the live region');
    assert.equal(await page.eval<string>(`getComputedStyle(document.querySelector('.task-time')).whiteSpace`), 'nowrap', 'the clock cannot break');
    assert.ok(folded.chips[0]!.cut, 'the description cedes with «…»');
    assert.equal(folded.chips[0]!.title, `otra ${LONG}`, 'the whole description in the tooltip');
    assert.equal(folded.toggle?.text, '+2', 'the counter says how many are left');
    assert.equal(folded.toggle?.expanded, 'false', 'folded by default');
    assert.equal(folded.toggle?.label, 'Ver el resto de tareas en segundo plano (2)', 'the counter has its own name');

    // Unfolded: every task, each stop with a name of its own.
    await page.mouseClick('.task-more');
    await page.waitFor(`document.querySelectorAll('.task-strip .task-chip').length === 3`, 'the other tasks');
    const unfolded = await strip(page);
    assert.equal(unfolded.toggle?.expanded, 'true', 'the counter says it is unfolded');
    assert.equal(unfolded.toggle?.label, 'Ocultar el resto de tareas en segundo plano (2)');
    for (const chip of unfolded.chips) assert.equal(chip.time.rects, 1, `every clock on one line (${chip.text})`);
    const names = await page.eval<string[]>(`[...document.querySelectorAll('.task-strip .ds-icon-btn')].map((b) => b.getAttribute('aria-label') ?? '')`);
    assert.equal(new Set(names).size, 3, `each stop names its task (${JSON.stringify(names)})`);

    // And back.
    await page.mouseClick('.task-more');
    await page.waitFor(`document.querySelectorAll('.task-strip .task-chip').length === 1`, 'the strip folded again');
    assert.equal((await strip(page)).toggle?.expanded, 'false');
    assert.deepEqual(page.errors, [], 'no exception in the page');
  } finally { await b.close(); await s.close(); }
});
