import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openA11y, skip, type A11yPage } from './a11y-axe-support.ts';

/**
 * Ajustes › Asistentes y proveedores with OpenCode on: the screen and the form of «Otro compatible
 * con OpenAI» open, in one style (light, desktop). The button only exists with OpenCode on, so this
 * pass has a fixture of its own; it waits folded in «Avanzado» under «Añadir proveedor».
 */
let axe: A11yPage;
before(async () => { if (!skip) axe = await openA11y({ opencodeOn: true }); });
after(async () => { await axe?.close(); });

test('axe: Ajustes › Asistentes y proveedores and its «Otro compatible con OpenAI» form, light desktop', { skip }, async () => {
  await axe.view(1280, 860, false, 'light');
  const shots = await axe.check(['settings/providers', 'settings/providers > $section.ds-sheet:has(.prov-add) .ds-sheet-fold > Otro compatible con OpenAI']);
  assert.equal(axe.report(shots), '', 'axe-core found violations');
});
