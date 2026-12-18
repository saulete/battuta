import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openA11y, skip, type A11yPage } from './a11y-axe-support.ts';

/**
 * «Pasarla a pasos» (plan of Flujos, second part, C5), in one style: the dialog from the «···» of an
 * AI routine, and the card of the flow that would take its place, with the comparison of the two
 * (before its examples are tried, as a session leaves it). Checked by axe-core.
 */
let axe: A11yPage;
before(async () => { if (!skip) axe = await openA11y(); });
after(async () => { await axe?.close(); });

test('«Pasarla a pasos»: its dialog and the flow card that compares both pass axe in one style', { skip }, async () => {
  await axe.view(1280, 860, false, 'light');
  const shots = await axe.check(['routines/r-r-ai > $summary[aria-label="Más acciones"] > Pasarla a pasos', `session/${axe.ids.sessionId}`]);
  assert.equal(axe.report(shots), '');
  assert.equal(await axe.evaluate('document.querySelector("section.flow-card")?.textContent?.includes("Ahora y por pasos") ?? false'), true, 'the card compares the two');
});
