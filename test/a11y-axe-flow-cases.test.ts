import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openA11y, skip, type A11yPage } from './a11y-axe-support.ts';

/**
 * The sheet of a flow routine's waiting invoice (spec 6, «Te toca»), in one style: the facts with
 * their quotes, the invoice at sight, the outputs and the comment. The other styles and the phone
 * are the Te toca screen in the axe passes; this one checks the sheet itself.
 */
let axe: A11yPage;
before(async () => { if (!skip) axe = await openA11y(); });
after(async () => { await axe?.close(); });

test('the flow card sheet passes axe in one style', { skip }, async () => {
  const shots = await axe.check(['your-turn > $[data-turn-key="flow-r-facturas"]']);
  assert.equal(axe.report(shots), '');
});
