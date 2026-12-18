import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn } from './browser.ts';

/**
 * Automatizar's three tabs as a real browser draws them: under the tabs, one row with the search
 * (what is left of the width) and the tab's create button, «✦ Nueva receta / rutina / skill». It fits
 * in one line, uncut, in the 320 px column of a computer and on a 390 px phone, in Spanish and in
 * English (the longest labels).
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

interface ToolsRow { searchTop: number; buttonTop: number; searchWidth: number; buttonScroll: number; buttonClient: number; buttonRight: number; rowRight: number; label: string }
const toolsRow = `(() => {
  const row = document.querySelector('.ds-col-tools');
  const search = row && row.querySelector('input.ds-col-search');
  const button = row && row.querySelector('.ds-btn--ai');
  if (!search || !button) return null;
  const s = search.getBoundingClientRect();
  const b = button.getBoundingClientRect();
  return {
    searchTop: Math.round(s.top + s.height / 2), buttonTop: Math.round(b.top + b.height / 2), searchWidth: Math.round(s.width),
    buttonScroll: button.scrollWidth, buttonClient: button.clientWidth,
    buttonRight: Math.round(b.right), rowRight: Math.round(row.getBoundingClientRect().right), label: button.textContent.trim(),
  };
})()`;

const TABS = ['#/recipes', '#/routines', '#/library'] as const;

test('Automatizar: the search and the create button share one row, uncut, at 1440 and 390, in es and en', { skip, timeout: 300_000 }, async (t) => {
  const s = await browserApp({});
  try {
    for (const [width, height] of [[1440, 900], [390, 844]] as const) {
      const b = await openBrowser(chrome!, s.dir, width, height);
      try {
        await signIn(b.page, s);
        for (const lang of ['es', 'en'] as const) {
          await s.post('/api/settings/general', { language: lang });
          // A mark on the old page: it is gone once the reloaded one answers, never mistaken for it.
          await b.page.eval('window.__beforeReload = true; setTimeout(() => location.reload(), 0); true');
          // The skip link, in the language asked: the state has arrived.
          const skipLink = lang === 'es' ? 'Saltar al contenido' : 'Skip to content';
          await b.page.waitFor(`!window.__beforeReload && !!document.querySelector('.bt-app-shell') && document.body.innerText.includes(${JSON.stringify(skipLink)})`, `the shell in ${lang}`);
          for (const hash of TABS) {
            await t.test(`${hash} · ${width} px · ${lang}`, async () => {
              await goTo(b.page, hash);
              const r = await b.page.waitFor<ToolsRow | null>(toolsRow, `the tools row of ${hash}`);
              assert.ok(r, 'a search and a create button');
              assert.ok(Math.abs(r.searchTop - r.buttonTop) <= 2, `one line: ${JSON.stringify(r)}`);
              assert.ok(r.buttonScroll <= r.buttonClient, `«${r.label}» is not cut: ${JSON.stringify(r)}`);
              assert.ok(r.searchWidth >= 120, `the search keeps room to type: ${JSON.stringify(r)}`);
              assert.ok(r.buttonRight <= r.rowRight + 1, `the button stays inside the column: ${JSON.stringify(r)}`);
            });
          }
        }
      } finally {
        await b.close();
      }
    }
  } finally {
    await s.close();
  }
});
