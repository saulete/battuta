import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openA11y, skip, type A11yPage } from './a11y-axe-support.ts';

/**
 * The fichas of what the person chooses for a flow (Flujos, segunda parte, C3), in one style: the
 * card of a flow of the open form with its fichas still to complete, «Qué hace» of a routine of it
 * with what was chosen, and «Cambiar» with the same fichas; the picker of a folder ficha, with the
 * folder's files muted. Checked by axe-core.
 */
let axe: A11yPage;
before(async () => { if (!skip) axe = await openA11y(); });
after(async () => { await axe?.close(); });

test('the fichas: the card with them to complete, its picker, «Qué hace» with what was chosen and «Cambiar» pass axe in one style', { skip }, async () => {
  await axe.view(1280, 860, false, 'light');
  const shots = await axe.check([
    `session/${axe.ids.openFlowId}`, `session/${axe.ids.openFlowId} > Elegir…`,
    // «Seguridad» opened: the tops and the brakes, folded by default, are checked too.
    `session/${axe.ids.openFlowId} > $.fc-safety .ds-sheet-fold`,
    'routines/r-r-escaneados?tab=what', 'routines/r-r-escaneados?tab=what > Cambiar',
    'routines/r-r-escaneados?tab=what > Cambiar > $.ds-dialog .fc-safety .ds-sheet-fold',
  ]);
  assert.equal(axe.report(shots), '');
  await axe.go(`session/${axe.ids.openFlowId}`);
  assert.equal(await axe.evaluate('document.querySelector("section.fc-choices")?.textContent?.includes("por completar") ?? false'), true, 'the card shows its fichas to complete');
  assert.equal(await axe.evaluate('!!document.querySelector("section.fc-choices [data-writing=registro] select")'), true, 'and how it leaves its sheet, checked with the rest');
  assert.equal(await axe.evaluate('!!document.querySelector(".fc-safety section.fc-brakes input[type=checkbox]")'), true, 'and the brakes the person may turn off, in «Seguridad»');
});
