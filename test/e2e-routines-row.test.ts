import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn, type Page } from './browser.ts';

/**
 * Rutinas' row in a real browser: a long name takes the whole width, wraps to two lines at most and
 * never overlaps the small line below, on a computer and on a 390 px phone.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

const NAME = 'Revisión diaria del código y del check de la noche, con el informe de las pruebas lentas';

interface RowMeasures {
  titleText: string;
  titleAttr: string | null;
  titleBottom: number;
  lineTop: number;
  titleHeight: number;
  lineHeight: number;
  titleWidth: number;
  mainWidth: number;
  kind: string;
  facts: string;
}

const measure = (name: string) => `(() => {
  const row = [...document.querySelectorAll('.rt-item')].find((r) => r.querySelector('.ds-row-title')?.innerText.includes(${JSON.stringify(name)}));
  if (!row) return null;
  const title = row.querySelector('.ds-row-title');
  const line = row.querySelector('.rt-item-line');
  const main = row.querySelector('.ds-row-main');
  const kind = row.querySelector('.rt-item-kind');
  const facts = row.querySelector('.rt-item-facts');
  if (!title || !line || !main || !kind || !facts) return null;
  const cs = getComputedStyle(title);
  const tr = title.getBoundingClientRect();
  const lr = line.getBoundingClientRect();
  const mr = main.getBoundingClientRect();
  return {
    titleText: title.innerText, titleAttr: title.getAttribute('title'),
    titleBottom: tr.bottom, lineTop: lr.top, titleHeight: tr.height, lineHeight: parseFloat(cs.lineHeight),
    titleWidth: tr.width, mainWidth: mr.width, kind: kind.getAttribute('aria-label'), facts: facts.innerText,
  };
})()`;

async function check(page: Page, width: number): Promise<void> {
  await goTo(page, '#/routines');
  const m = await page.waitFor<RowMeasures | null>(measure(NAME), `the row of «${NAME}» at ${width} px`);
  assert.ok(m, `the row at ${width} px`);
  assert.equal(m.titleText, NAME, 'the whole name is there, clamped by the style, not cut in the text');
  assert.equal(m.titleAttr, NAME, 'the whole name in the tooltip');
  assert.equal(Math.round(m.titleHeight / m.lineHeight), 2, `two lines at ${width} px: ${JSON.stringify(m)}`);
  assert.ok(m.titleBottom <= m.lineTop + 0.5, `the name does not overlap the line below at ${width} px: ${JSON.stringify(m)}`);
  assert.ok(m.titleWidth >= m.mainWidth - 1, `the name uses the whole width at ${width} px: ${JSON.stringify(m)}`);
  assert.equal(m.kind, 'Con IA', 'its kind as the icon\'s name');
  assert.match(m.facts, /07:00/, 'when it runs, in words');
  assert.match(m.facts, /proyecto/, 'its project');
  assert.deepEqual(page.errors, [], `no exception in the page at ${width} px`);
}

test('a long routine name uses the whole column, wraps to two lines and does not overlap the line below (1280 and 390)', { skip, timeout: 240_000 }, async () => {
  const s = await browserApp({});
  const proj = await s.project();
  const made = await (await s.post('/api/routines', {
    draft: { projectPath: proj, name: NAME, schedule: '0 7 * * *', prompt: 'Revisa el código y el check de la noche.' },
    choice: {},
  })).json() as { id: string };
  assert.ok(made.id, 'the routine was created');
  try {
    for (const [width, height] of [[1280, 860], [390, 844]] as const) {
      const b = await openBrowser(chrome!, s.dir, width, height);
      try {
        await signIn(b.page, s);
        await check(b.page, width);
      } finally {
        await b.close();
      }
    }
  } finally {
    await s.close();
  }
});
