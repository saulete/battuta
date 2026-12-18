import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openA11y, skip, type A11yPage } from './a11y-axe-support.ts';

/**
 * «Editar con IA» and «Buscar mejoras» on a routine with steps (plan of Flujos, second part, C6), in
 * one style: «Qué hace» with its door to change the steps, and the two dialogs. Checked by axe-core.
 */
let axe: A11yPage;
before(async () => { if (!skip) axe = await openA11y(); });
after(async () => { await axe?.close(); });

test('a routine with steps: «Qué hace» with «Editar con IA», and the dialogs of a change and of improvements, pass axe in one style', { skip }, async () => {
  await axe.view(1280, 860, false, 'light');
  const shots = await axe.check([
    'routines/r-r-facturas?tab=what',
    'routines/r-r-facturas > $summary[aria-label="Más acciones"] > Editar con IA',
    'routines/r-r-facturas > $summary[aria-label="Más acciones"] > Buscar mejoras',
  ]);
  assert.equal(axe.report(shots), '');
});
