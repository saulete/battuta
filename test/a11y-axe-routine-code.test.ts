import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openA11y, skip } from './a11y-axe-support.ts';

/**
 * The card of a script routine whose code was not approved (spec 6, «Rutinas»), in Te toca, in one
 * style: the fixture's script routine has no code bound (as one from before), so «Lanzar ahora» is
 * refused and its run waits with the card that shows its code and «Permitir». Checked by axe-core.
 */
test('the card that approves a script routine\'s code again passes axe in one style', { skip }, async () => {
  const page = await openA11y();
  try {
    const launched = await page.post('/api/routines/axe/run', {});
    assert.equal(launched.status, 200);
    const run = (await launched.json()) as { id: string };
    const shots = await page.check([`your-turn > $[data-turn-key="run-${run.id}"]`]);
    assert.equal(page.report(shots), '');
  } finally {
    await page.close();
  }
});
