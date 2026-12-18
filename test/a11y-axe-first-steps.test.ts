import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openA11y, skip, type A11yPage } from './a11y-axe-support.ts';
import { until } from './until.ts';

/**
 * «Hoy» with «Primeros pasos» open, in one style: the progress bar, the next step and the two links.
 * Its own fixture, because the usual axe page has no first-step tasks.
 */
let axe: A11yPage;
before(async () => { if (!skip) axe = await openA11y({ firstSteps: true }); });
after(async () => { await axe?.close(); });

test('axe: the cover with Primeros pasos, light desktop', { skip }, async () => {
  await axe.view(1280, 860, false, 'light');
  await axe.go('your-turn');
  await until(
    async () => await axe.evaluate("!!document.querySelector('.bt-today-steps')"),
    'the first steps block on the cover',
    20_000,
  );
  assert.equal(axe.report(await axe.check(['your-turn'])), '', 'axe-core found violations');
});
