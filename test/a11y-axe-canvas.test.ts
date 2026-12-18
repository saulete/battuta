import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openA11y, skip, type A11yPage } from './a11y-axe-support.ts';

/**
 * The canvas of a routine, a recipe and a skill beyond its Vista: its Ejecuciones and its Editar by
 * hand, on the desk's sheet. Its own file, so the main passes keep their time.
 */
const CANVAS_TABS = ['routines/r-axe?tab=runs', 'routines/r-axe?tab=edit', 'recipes/revisar-contrato?tab=runs', 'recipes/revisar-contrato?tab=edit', 'library/informe-semanal?tab=edit'];

let axe: A11yPage;
before(async () => { if (!skip) axe = await openA11y(); });
after(async () => { await axe?.close(); });

for (const [name, w, h, mobile] of [['light, desktop', 1280, 860, false], ['light, phone', 390, 844, true]] as const) {
  test(`axe: no accessibility violations on the canvas' Ejecuciones and Editar (${name})`, { skip }, async () => {
    await axe.view(w, h, mobile, 'light');
    assert.equal(axe.report(await axe.check(CANVAS_TABS)), '', 'axe-core found violations');
  });
}
