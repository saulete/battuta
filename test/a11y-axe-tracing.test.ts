import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openA11y, skip, type A11yPage } from './a11y-axe-support.ts';

/**
 * Ajustes › Datos › Trazas, on, with a saved header and the text option (its warning shown), and a
 * new header row added: in one style (light, desktop), as a screen of its own.
 */
let axe: A11yPage;
before(async () => { if (!skip) axe = await openA11y(); });
after(async () => { await axe?.close(); });

test('axe: Ajustes › Datos › Trazas, on with a header and the text, light desktop', { skip }, async () => {
  await axe.view(1280, 860, false, 'light');
  const saved = await axe.post('/api/settings/tracing', { on: true, url: 'http://127.0.0.1:5077/v1/traces', text: true, headers: [{ name: 'x-mlflow-experiment-id', value: '1' }] });
  assert.equal(saved.ok, true, 'Trazas saved for this check');
  const shots = await axe.check(['settings/tracing', 'settings/tracing > Añadir cabecera']);
  assert.equal(axe.report(shots), '', 'axe-core found violations');
});
