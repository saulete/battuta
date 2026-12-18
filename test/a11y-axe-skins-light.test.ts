import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openA11y, skinShots, skip, type A11yPage, type Skin } from './a11y-axe-support.ts';

/**
 * The three skins of the design system in the light theme, on the screens with small text, on
 * Entregables with its document open on the sheet (its address names it), and on «Esquema de
 * diseño» (its preview follows the page's skin and theme), which must show the sheet. One page for
 * the three: each is a test of some 30 s, far from the 120 s of one test.
 */
let axe: A11yPage;
before(async () => { if (!skip) axe = await openA11y(); });
after(async () => { await axe?.close(); });

for (const skin of ['warm', 'corp', 'terra'] as const) {
  test(`axe: no accessibility violations with the ${skin} skin (light)`, { skip }, async () => {
    assert.equal(axe.report(await skinShots(axe, skin as Skin, 'light')), '', 'axe-core found violations');
  });
}
