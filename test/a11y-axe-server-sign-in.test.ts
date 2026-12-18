import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openA11y, skip, type A11yPage } from './a11y-axe-support.ts';

/**
 * Ajustes › Servidor on a Battuta with a public address: its passkeys and «Sesiones abiertas» with
 * «Cerrar sesión en todos los dispositivos», and the question that button asks. One style: the
 * change adds no colour or token, only pieces of the scheme.
 */
let axe: A11yPage;
before(async () => { if (!skip) axe = await openA11y({ publicUrl: 'https://battuta.example.com' }); });
after(async () => { await axe?.close(); });

test('axe: Ajustes › Servidor with its passkeys and open sessions, and the sign-out question', { skip }, async () => {
  await axe.view(1280, 860, false, 'light');
  const shots = await axe.check(['settings/server', 'settings/server > Cerrar sesión en todos los dispositivos']);
  assert.equal(axe.report(shots), '', 'axe-core found violations');
});
