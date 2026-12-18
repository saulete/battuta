import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openA11y, skip, type A11yPage } from './a11y-axe-support.ts';

/**
 * «Qué hace» of a routine with steps, with the card of one step open, in one style and without
 * development tools (the Oficina profile): the column of boxes, the branch, the card to the right
 * and the sheet from the bottom are checked by axe-core here; the column alone is checked in the
 * light, dark and phone passes.
 */
let axe: A11yPage;
before(async () => { if (!skip) axe = await openA11y(); });
after(async () => { await axe?.close(); });

test('«Qué hace» with a step open passes axe in one style, without development tools', { skip }, async () => {
  await axe.view(1280, 860, false, 'light');
  assert.equal((await axe.post('/api/modules/profile', { profile: 'office' })).ok, true, 'the profile without development tools is on');
  const shots = await axe.check(['routines/r-r-facturas?tab=what > $[data-flow-step="comparar"] .fv-step-btn']);
  assert.equal(axe.report(shots), '');
});
