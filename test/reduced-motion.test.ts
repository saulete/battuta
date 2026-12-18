import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

/**
 * With «Reducir movimiento» on, the page has no transitions. A global short duration instead turned
 * every property of every element into a transition (the default property is «all»): a menu placed by
 * the script showed one frame at its old place, the corner of the window.
 */
test('less motion: no transition at all, never a short one for every property', async () => {
  const css = await readFile(new URL('../web/src/shell/base.css', import.meta.url), 'utf8');
  const rule = /@media \(prefers-reduced-motion: reduce\) \{\s*\*, \*::before, \*::after \{([^}]*)\}/.exec(css)?.[1] ?? '';
  assert.match(rule, /transition: none !important/);
  assert.doesNotMatch(rule, /transition-duration/);
});
