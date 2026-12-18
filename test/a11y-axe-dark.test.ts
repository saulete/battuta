import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openA11y, screenGroups, skip, type A11yPage } from './a11y-axe-support.ts';

/**
 * The page's screens in the dark theme at desktop width, in five parts: each one is a test, some
 * 20 s each, so neither the file watchdog (10 min) nor the 120 s of one test is close even with the
 * machine loaded. The screens are listed once, in `screenGroups`.
 */
let axe: A11yPage;
before(async () => { if (!skip) axe = await openA11y(); });
after(async () => { await axe?.close(); });

for (let part = 1; part <= 5; part++) {
  test(`axe: no accessibility violations on the main screens (dark, desktop, ${part}/5)`, { skip }, async () => {
    await axe.view(1280, 860, false, 'dark');
    assert.equal(axe.report(await axe.check(screenGroups(axe.ids, 'dark')[part - 1]!)), '', 'axe-core found violations');
  });
}
