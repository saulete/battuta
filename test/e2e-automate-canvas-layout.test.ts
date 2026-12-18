import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn, type Page } from './browser.ts';
import { until } from './until.ts';

/**
 * End to end in a real browser (Chrome): how the canvas of a routine lays out. Its Ejecuciones list
 * keeps each file name on one line (cut with «…», the whole name in its title) and its action unbroken,
 * with no cost column for a script and the note as plain text; Editar sits on the same sheet and desk
 * as Vista; and a tab pressed with the mouse shows no keyboard ring, while the keyboard does. At 1440
 * and at 390. Skipped where there is no Chrome. `BATTUTA_SHOTS=<folder>` keeps a picture of each step.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

const LONG = 'informe-trimestral-de-ventas-por-region-y-canal-con-comparativa-2026-11-29.md';
const OTHER = 'resumen-de-incidencias-abiertas-en-el-almacen-central.csv';

async function routineWithRuns(s: Awaited<ReturnType<typeof browserApp>>) {
  const proj = await s.project();
  const code = `const fs = require('fs'); fs.writeFileSync(${JSON.stringify(LONG)}, 'x'); fs.writeFileSync(${JSON.stringify(OTHER)}, 'y'); console.log('**Verda** (antes de ayer)'); console.log('# Hecho'); console.log('[ver el informe](http://x.test)');`;
  const r = await s.app.routines.add({ name: 'Informe de ventas', kind: 'script', command: [process.execPath, '-e', code], schedule: '0 9 * * *', projectPath: proj, notify: 'problems', missed: 'skip' });
  await s.app.routines.runNow(r.id);
  await until(() => {
    const v = s.app.routines.view().routines.find((x) => x.id === r.id);
    return !!v?.runs.some((x) => x.status !== 'running' && (x.files?.length ?? 0) >= 2);
  }, 'the run with its two files');
  return r.id;
}

const shot = async (page: Page, name: string) => {
  const dir = process.env.BATTUTA_SHOTS;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot(join(dir, `${name}.png`));
};

/** How the first run card lays out: its files, its actions, and whether line 3 overlaps or overflows. */
const runLayout = (page: Page) => page.eval<{
  files: { name: string; lines: number; title: string; cut: boolean; inside: boolean }[];
  what: number;
  cost: string | null;
  said: string;
  saidWidth: number;
  foot: { overlap: boolean; overflow: boolean; docsRight: number; actionsLeft: number };
}>(`(() => {
  const card = document.querySelector('.rc-run');
  const lines = (el) => { const lh = parseFloat(getComputedStyle(el).lineHeight) || 18; return Math.round(el.getBoundingClientRect().height / lh); };
  const docs = card.querySelector('.rc-run-docs');
  const actions = card.querySelector('.rc-run-actions');
  const docsBox = docs.getBoundingClientRect();
  const actionsBox = actions.getBoundingClientRect();
  const cardBox = card.getBoundingClientRect();
  const files = [...card.querySelectorAll('.run-left-file')].map((f) => {
    const box = f.getBoundingClientRect();
    return { name: f.textContent, lines: lines(f), title: f.getAttribute('data-tip') ?? '', cut: f.scrollWidth > f.clientWidth, inside: box.right <= docsBox.right + 1 };
  });
  const what = [...actions.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Qué hizo');
  return {
    files,
    what: what ? lines(what) : 0,
    cost: card.querySelector('.rc-run-cost')?.textContent ?? null,
    said: card.querySelector('.rc-run-said-text')?.textContent ?? '',
    saidWidth: Math.round(card.querySelector('.rc-run-said-text')?.getBoundingClientRect().width ?? 0),
    foot: {
      overlap: !(docsBox.right <= actionsBox.left + 0.5 || docsBox.bottom <= actionsBox.top + 0.5),
      overflow: docsBox.right > cardBox.right + 1 || actionsBox.right > cardBox.right + 1,
      docsRight: Math.round(docsBox.right),
      actionsLeft: Math.round(actionsBox.left),
    },
  };
})()`);

/** How far the sheet starts below the canvas bar, how wide it is, whether it is centred, and how far its content starts inside it. */
/**
 * The reading font loaded before a sheet is drawn: the condition the page has on a normal load, not a
 * pause. The sheets below compare their geometry with it loaded; the sheet's measure is a fixed
 * length, not `ch`, so a font that arrives late does not move it (the last test).
 */
const readingFontLoaded = (page: Page) => page.eval<boolean>(`(async () => {
  const family = getComputedStyle(document.documentElement).getPropertyValue('--s-font-reading').trim();
  await document.fonts.load('400 16px ' + family, '0').catch(() => {});
  await document.fonts.ready;
  return document.fonts.check('400 16px ' + family, '0');
})()`);

const sheetGap = (page: Page) => page.eval<{ top: number; width: number; sides: number; inner: number; scrollbar: number }>(`(async () => {
  // Measured at rest, not while the screen settles (the reading font is loaded first, see
  // readingFontLoaded): every finite animation of the page finished (the sheet's slide, and the
  // canvas and panes around it), and then the same geometry on three frames in a row.
  await document.fonts.ready;
  const finite = () => document.getAnimations().filter((a) => a.effect && a.effect.getComputedTiming().endTime !== Infinity);
  await Promise.all(finite().map((a) => a.finished.catch(() => {})));
  const missing = () => !document.querySelector('.ac-canvas .ds-canvas-bar') ? '.ac-canvas .ds-canvas-bar'
    : !document.querySelector('.ac-body') ? '.ac-body'
    : !document.querySelector('.ac-body .ds-sheet') ? '.ac-body .ds-sheet' : null;
  const measure = () => {
    // A screen that is still mounting (the canvas is drawn again after a load): not measured yet.
    if (missing()) return null;
    const bar = document.querySelector('.ac-canvas .ds-canvas-bar').getBoundingClientRect();
    const body = document.querySelector('.ac-body');
    const b = body.getBoundingClientRect();
    const sheet = document.querySelector('.ac-body .ds-sheet');
    const r = sheet.getBoundingClientRect();
    const first = sheet.firstElementChild;
    const firstChild = first?.firstElementChild ?? first;
    // Left margin minus right margin inside the body's own width (a scrollbar does not count).
    const sides = Math.round((r.left - b.left) - (b.left + body.clientWidth - r.right));
    // A tab that scrolls takes 15 px of the body; with it added, the sheet's own width is compared.
    const scrollbar = Math.round(body.offsetWidth - body.clientWidth);
    return { top: Math.round(r.top - bar.bottom), width: Math.round(r.width), sides, inner: Math.round((firstChild?.getBoundingClientRect().top ?? r.top) - r.top), scrollbar };
  };
  const frame = () => new Promise((r) => requestAnimationFrame(() => r(undefined)));
  const end = Date.now() + 5_000;
  let last = null;
  for (let same = 0; same < 3;) {
    await frame();
    await Promise.all(finite().map((a) => a.finished.catch(() => {})));
    const m = measure();
    if (!m) { same = 0; last = null; }
    else {
      const now = JSON.stringify(m);
      if (now === last) same++; else { same = 0; last = now; }
    }
    if (same < 3 && Date.now() > end) throw new Error('the canvas was not drawn: ' + (missing() ?? 'the geometry did not settle'));
  }
  return JSON.parse(last);
})()`);

/**
 * The same place on the canvas, within a pixel of rounding. A tab whose content scrolls loses a
 * scrollbar's width to the body; the add back compares the sheet itself, not that accident.
 */
const samePlace = (a: { top: number; width: number; sides: number; scrollbar: number }, b: { top: number; width: number; sides: number; scrollbar: number }, what: string) => {
  assert.ok(Math.abs(a.top - b.top) <= 1, `${what}: as far from the bar (${JSON.stringify({ a, b })})`);
  const sameWidth = Math.abs(a.width - b.width) <= 1 || Math.abs((a.width + a.scrollbar) - (b.width + b.scrollbar)) <= 1;
  assert.ok(sameWidth, `${what}: as wide (${JSON.stringify({ a, b })})`);
  assert.ok(Math.abs(a.sides) <= 1 && Math.abs(b.sides) <= 1, `${what}: centred (${JSON.stringify({ a, b })})`);
};

/** The canvas bar's title: how many lines it takes and how wide it is (never a few letters per line). */
const titleLayout = (page: Page) => page.eval<{ lines: number; width: number; text: string }>(`(() => {
  const el = document.querySelector('.ac-canvas .ds-canvas-bar .ds-detail-title');
  const lh = parseFloat(getComputedStyle(el).lineHeight) || 20;
  return { lines: Math.round(el.getBoundingClientRect().height / lh), width: Math.round(el.getBoundingClientRect().width), text: el.textContent };
})()`);

const titleFits = async (page: Page, what: string) => {
  const t = await titleLayout(page);
  assert.ok(t.lines <= 2, `${what}: the bar's title in one or two lines (${JSON.stringify(t)})`);
  assert.ok(t.width >= 160, `${what}: the bar's title has room, never a few letters per line (${JSON.stringify(t)})`);
};

const focusRing = (page: Page) => page.eval<{ id: string; visible: boolean; outline: string }>(`(() => {
  const el = document.activeElement;
  return { id: el?.id ?? '', visible: !!el?.matches(':focus-visible'), outline: el ? getComputedStyle(el).outlineStyle : '' };
})()`);

for (const width of [1280, 390] as const) {
  test(`the run cards, Ajustes' sheet and the tabs' focus of a routine's canvas (${width})`, { skip, timeout: 180_000 }, async () => {
    const s = await browserApp({});
    const b = await openBrowser(chrome!, s.dir, width, 900);
    const page = b.page;
    try {
      const id = await routineWithRuns(s);
      await signIn(page, s);
      assert.equal(await readingFontLoaded(page), true, 'the reading font loaded');
      // With no tab, the routine opens on its runs.
      await goTo(page, `#/routines/r-${id}`);
      await page.waitFor(`!!document.querySelector('.ac-body .rc-runs')`, 'the routine\'s runs');
      const runsSheet = await sheetGap(page);
      await shot(page, `runs-default-${width}`);
      await titleFits(page, 'a routine');

      // A tab pressed with the mouse: no keyboard ring on it. Ajustes, then back to the runs.
      await page.mouseClick('#ac-tab-settings');
      await page.waitFor(`!!document.querySelector('.ac-body .rt-settings')`, 'the routine\'s Ajustes');
      const settings = await sheetGap(page);
      await shot(page, `settings-${width}`);
      assert.ok(Math.abs(settings.inner - runsSheet.inner) <= 1, `and its content as far inside it (${JSON.stringify({ settings, runsSheet })})`);
      await page.mouseClick('#ac-tab-runs');
      await page.waitFor(`!!document.querySelector('.rc-run .run-left-file')`, 'the runs with their files');
      const ring = await focusRing(page);
      assert.equal(ring.visible, false, `a tab pressed with the mouse shows no keyboard ring (${JSON.stringify(ring)})`);

      const runs = await runLayout(page);
      await shot(page, `runs-${width}`);
      assert.equal(runs.files.length, 2, `both files: ${JSON.stringify(runs)}`);
      for (const f of runs.files) {
        assert.equal(f.lines, 1, `«${f.name}» on one line (${JSON.stringify(f)})`);
        assert.ok(f.inside, `«${f.name}» stays inside the documents' line (${JSON.stringify(f)})`);
        assert.match(f.title, new RegExp(f.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'the whole name in its tip');
      }
      assert.equal(runs.what, 1, `«Qué hizo» on one line (${JSON.stringify(runs)})`);
      assert.equal(runs.cost, null, 'a script has no cost');
      assert.doesNotMatch(runs.said, /\*\*|\]\(|#/, `the said text as plain text: «${runs.said}»`);
      assert.match(runs.said, /Verda/, `it says what the run said: «${runs.said}»`);
      assert.equal(runs.foot.overlap, false, `line 3: no overlap between the document and the actions (${JSON.stringify(runs.foot)})`);
      assert.equal(runs.foot.overflow, false, `line 3: nothing spills out of the card (${JSON.stringify(runs.foot)})`);
      if (width === 1280) assert.ok(runs.saidWidth >= 200, `the said text has room at 1280 (${runs.saidWidth} px)`);
      const sheetRuns = await sheetGap(page);
      samePlace(sheetRuns, runsSheet, 'Ejecuciones on the same sheet as the runs');
      samePlace(settings, runsSheet, 'Ajustes on the same sheet as the runs');

      // «Qué hizo» unfolds inside the card, keeps the focus and offers the whole log only when there is more.
      const what = [...await page.eval<string[]>(`[...document.querySelectorAll('.rc-run-actions button')].map((b) => b.textContent.trim())`)];
      assert.ok(what.includes('Qué hizo'), `the card's second action: ${JSON.stringify(what)}`);
      await page.eval(`document.querySelector('.rc-what-btn').focus()`);
      await page.key('Enter');
      await page.waitFor(`!!document.querySelector('.rc-run-what .rc-log')`, 'the log, inside the card');
      const expanded = await page.eval<{ expanded: string | null; focus: boolean; log: string; more: boolean }>(`(() => {
        const b = document.querySelector('.rc-what-btn');
        return {
          expanded: b.getAttribute('aria-expanded'),
          focus: document.activeElement === b,
          log: document.querySelector('.rc-run-what .rc-log')?.textContent ?? '',
          more: [...document.querySelectorAll('.rc-run-what-end button')].some((x) => x.textContent.includes('Ver el registro entero')),
        };
      })()`);
      assert.equal(expanded.expanded, 'true');
      assert.equal(expanded.focus, true, 'the focus stays on the button');
      assert.match(expanded.log, /Hecho/, 'the log, in place');
      assert.equal(expanded.more, false, 'a short log is whole: no «Ver el registro entero»');
      await shot(page, `runs-what-${width}`);

      // With the keyboard the ring shows: from Ajustes, left is Ejecuciones.
      await page.eval(`document.querySelector('#ac-tab-settings').focus({ focusVisible: true })`);
      await page.key('ArrowLeft');
      await page.waitFor(`document.activeElement?.id === 'ac-tab-runs'`, 'the arrow moves to Ejecuciones');
      assert.equal((await focusRing(page)).visible, true, 'the keyboard shows its ring');
      assert.deepEqual(page.errors, [], 'no exception in the page');
    } finally { await b.close(); await s.close(); }
  });
}

for (const width of [1440, 390] as const) {
  test(`Editar of a recipe and of a skill: Vista's sheet, and the kind's help on its own line under the selector (${width})`, { skip, timeout: 180_000 }, async () => {
    const s = await browserApp({});
    const b = await openBrowser(chrome!, s.dir, width, 900);
    const page = b.page;
    try {
      const skill = async (name: string, md: string) => {
        await mkdir(join(s.home, 'library', 'user-local', 'skills', name), { recursive: true });
        await writeFile(join(s.home, 'library', 'user-local', 'skills', name, 'SKILL.md'), md);
      };
      await skill('informe-semanal', '---\nname: informe-semanal\ndescription: "Resume la semana del proyecto en una página."\n---\n\n# Informe semanal\n\nTres apartados: hecho, abierto, siguiente.\n');
      await skill('revisar-contrato', '---\nname: revisar-contrato\ndescription: "Revisa un contrato: partes, fechas e importes."\nmetadata:\n  battuta-kind: "recipe"\n  battuta-title: "Revisar un contrato"\n---\n\n# Revisar un contrato\n\nLee el contrato y señala lo raro.\n');
      await signIn(page, s);
      assert.equal(await readingFontLoaded(page), true, 'the reading font loaded');
      for (const [hash, name, says] of [['#/recipes/revisar-contrato?tab=vista', 'recipe', 'Lee el contrato'], ['#/library/informe-semanal', 'skill', 'Tres apartados']] as const) {
        await goTo(page, hash);
        // Measured once the Vista has the piece's own text on its sheet, not while it loads.
        await page.waitFor(`(document.querySelector('.ac-body .ds-sheet')?.innerText ?? '').includes(${JSON.stringify(says)}) && !!document.querySelector('#ac-tab-edit')`, `the ${name}'s Vista`);
        const vista = await sheetGap(page);
        await titleFits(page, `a ${name}`);
        await page.mouseClick('#ac-tab-edit');
        await page.waitFor(`!!document.querySelector('.ac-body form.ac-edit .re-kind')`, `the ${name}'s Editar`);
        const edit = await sheetGap(page);
        await shot(page, `edit-${name}-${width}`);
        samePlace(edit, vista, `Editar of a ${name} on the same sheet as Vista`);
        assert.ok(Math.abs(edit.inner - vista.inner) <= 1, `and its content as far inside it (${JSON.stringify({ edit, vista })})`);
        const help = await page.eval<{ below: boolean; lines: number }>(`(() => {
          const seg = document.querySelector('.ac-edit .re-kind');
          const help = seg.nextElementSibling;
          const lh = parseFloat(getComputedStyle(help).lineHeight) || 16;
          return { below: help.getBoundingClientRect().top >= seg.getBoundingClientRect().bottom - 1, lines: Math.round(help.getBoundingClientRect().height / lh) };
        })()`);
        assert.ok(help.below, `the kind's help under the selector, not beside it (${name})`);
        if (width === 1440) assert.equal(help.lines, 1, `the kind's help on one line (${name})`);
      }
      assert.deepEqual(page.errors, [], 'no exception in the page');
    } finally { await b.close(); await s.close(); }
  });
}

test('the routine sheet keeps its width when the reading font arrives late', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1440, 900);
  const page = b.page;
  try {
    // No webfont reaches the page: the sheet is laid out with the fallback face, which is what a
    // slow machine sees before the reading face arrives.
    await page.block(['*woff2*']);
    const id = await routineWithRuns(s);
    await signIn(page, s);
    await goTo(page, `#/routines/r-${id}`);
    await page.waitFor(`!!document.querySelector('.ac-body .ds-sheet')`, 'the routine\'s Vista');
    const before = await sheetGap(page);
    assert.equal(await readingFontLoaded(page), false, 'the reading font did not load');

    // The reading face arrives on a reload: the sheet must not move.
    await page.block([]);
    // The mark goes with the old document: waiting for it to be gone waits for the new one, not the
    // sheet the old one still has on screen while the navigation starts.
    await page.eval('window.__battutaReloading = true; location.reload()');
    await page.waitFor(`window.__battutaReloading === undefined && !!document.querySelector('.ac-body .ds-sheet')`, 'the routine\'s Vista after the reload');
    assert.equal(await readingFontLoaded(page), true, 'the reading font loaded');
    const after = await sheetGap(page);
    assert.ok(Math.abs(before.width - after.width) <= 1, `the sheet keeps its width when the reading font arrives (${before.width} → ${after.width})`);
    assert.deepEqual(page.errors, [], 'no exception in the page');
  } finally { await b.close(); await s.close(); }
});
