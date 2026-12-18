import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openA11y, skip, type A11yPage } from './a11y-axe-support.ts';
import { until } from './until.ts';

/**
 * The toast (the transient notice) with an action and its close button, in the light and dark
 * themes: its dark-background Button and IconButton variants must keep their contrast there.
 */
let axe: A11yPage;
before(async () => { if (!skip) axe = await openA11y(); });
after(async () => { await axe?.close(); });

for (const scheme of ['light', 'dark'] as const) {
  test(`axe: the toast with an action and its close (${scheme}, desktop)`, { skip }, async () => {
    await axe.view(1280, 860, false, scheme);
    const shots = await axe.check(['tasks > $[data-task]:not(.tk-row--parent) .ds-action-trigger > Borrar']);
    assert.equal(axe.report(shots), '', 'axe-core found violations');
    await axe.evaluate(`document.querySelector('.toast .ds-icon-btn--on-dark')?.click()`);
    await until(async () => (await axe.evaluate('!document.querySelector(".toast")')) === true, 'the toast closed', 10_000);
  });
}
