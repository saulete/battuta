import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CONTEXT_DEFAULT, CONTEXT_MAX, CONTEXT_MIN, contextSaved, contextWanted } from '../web/src/context-width.ts';

/**
 * The context panel's width (spec 6): dragged by its left edge, 240 to 480, 280 by default. The
 * drag measures what is drawn, so a narrow window's cap never shrinks what ui.json keeps.
 */
test('the panel\'s left edge: dragging left widens it, within 240 and 480', () => {
  assert.equal(CONTEXT_DEFAULT, 280);
  assert.equal(CONTEXT_MIN, 240);
  assert.equal(CONTEXT_MAX, 480);
  assert.equal(contextWanted(280, -60), 340, 'to the left: wider');
  assert.equal(contextWanted(280, 60), 240, 'to the right: narrower, down to 240');
  assert.equal(contextWanted(280, -900), 480, 'never wider than 480');
  assert.equal(contextWanted(280, 900), 240, 'never narrower than 240');
  assert.equal(contextWanted(280, -0.4), 280, 'fractions come out whole');
});

test('a panel drag saves what was asked for, never the narrow window\'s cap (as the rail does)', () => {
  // Saved at 400 in a window that draws 440 at most: the cap the style sheet applies.
  const capped = { saved: 400, start: 400 };
  assert.equal(contextSaved({ ...capped, dx: -100, shown: 440 }), 480, 'held back by the cap: the 480 is kept for a wide window');
  assert.equal(contextSaved({ ...capped, dx: -1, shown: 401 }), null, 'a click with a jitter saves nothing');
  assert.equal(contextSaved({ ...capped, dx: -40, shown: 440 }), 440, 'to the left, as drawn');
  assert.equal(contextSaved({ saved: 280, start: 280, dx: 100, shown: 240 }), 240, 'to the right: narrower, as drawn');
  // A wide window: no cap, the drag's own bounds.
  assert.equal(contextSaved({ saved: 280, start: 280, dx: -900, shown: 480 }), 480);
  assert.equal(contextSaved({ saved: 280, start: 280, dx: 900, shown: 240 }), 240);
});
