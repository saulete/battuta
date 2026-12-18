import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openA11y, skip, type A11yPage } from './a11y-axe-support.ts';

/**
 * «Borrar el panel» from a row's «···» in Paneles: the question it asks, with the list behind it, in
 * one style (light, desktop). The check waits for the question before axe looks, and closes it as
 * «no» after: nothing is deleted. The row's «···» itself is on the Paneles screen every pass checks.
 */
let axe: A11yPage;
before(async () => { if (!skip) axe = await openA11y(); });
after(async () => { await axe?.close(); });

test('axe: «Borrar el panel» asks with its name and the trash (light, desktop)', { skip }, async () => {
  await axe.view(1280, 860, false, 'light');
  const shots = await axe.check(['dashboards > $.bt-dash-item .ds-action-trigger > Borrar el panel']);
  assert.equal(axe.report(shots), '', 'axe-core found violations');
});
