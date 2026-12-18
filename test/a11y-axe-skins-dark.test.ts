import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openA11y, skinShots, skip, type A11yPage, type Skin } from './a11y-axe-support.ts';

/**
 * The three skins of the design system in the dark theme, on the screens with small text, on
 * Entregables with its document open on the sheet, and on «Esquema de diseño». One page for the
 * three: each is a test of some 30 s, far from the 120 s of one test.
 */
let axe: A11yPage;
before(async () => { if (!skip) axe = await openA11y(); });
after(async () => { await axe?.close(); });

for (const skin of ['warm', 'corp', 'terra'] as const) {
  test(`axe: no accessibility violations with the ${skin} skin (dark)`, { skip }, async () => {
    assert.equal(axe.report(await skinShots(axe, skin as Skin, 'dark')), '', 'axe-core found violations');
  });
}
