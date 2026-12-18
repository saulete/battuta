import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openA11y, skip, type A11yPage } from './a11y-axe-support.ts';

/**
 * Keys from environment variables only (BATTUTA_SECRETS=env), as a server may run: Ajustes ›
 * Correo's read-only notice with its folded detail, and Estado with its warnings and «Detalles
 * técnicos» open. In one style (light, desktop).
 */
let axe: A11yPage;
before(async () => { if (!skip) axe = await openA11y({ secrets: 'env' }); });
after(async () => { await axe?.close(); });

test('axe: keys from variables only, Ajustes › Correo\'s read-only notice and Estado, light desktop', { skip }, async () => {
  await axe.view(1280, 860, false, 'light');
  await axe.go('settings/mail');
  assert.equal(await axe.evaluate(`!!document.querySelector('.mst-note.is-warn details.tech-detail')`), true, 'the read-only notice, with its detail folded');
  await axe.go('status');
  assert.equal(await axe.evaluate(`!!document.querySelector('.st-tech .ds-sheet-fold')`), true, 'Estado\'s technical details, folded');
  const shots = await axe.check(['settings/mail', 'status', 'status > Detalles técnicos']);
  assert.equal(axe.report(shots), '', 'axe-core found violations');
});
