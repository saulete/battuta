import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { stateOf, text } from './web-dom.ts';
import { render, h } from 'preact';
import { act } from 'preact/test-utils';

/**
 * A recipe's own fields: a required value left empty, or one the server refused, is marked, tied to
 * its note with `aria-describedby` and said next to it — the same shared piece every form uses.
 */
mock.timers.enable({ apis: ['setInterval'] });
const { appState, t } = await import('../web/src/store.ts');
const { RecipeFields } = await import('../web/src/components/RecipeForm.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
const field = { id: 'cliente', title: 'Cliente', required: true };
async function draw(missing: string[] = [], errors: Record<string, string> = {}, values: Record<string, string> = {}) {
  await act(async () => { render(null, box); });
  await act(async () => { render(h(RecipeFields, { fields: [field], values, onChange: () => {}, missing, errors, idPrefix: 're' }), box); });
}
afterEach(async () => { await act(async () => { render(null, box); }); });

test('a required value left empty is marked and says it next to the field', async () => {
  await draw(['cliente']);
  const input = box.querySelector('#re-cliente')!;
  assert.equal(input.getAttribute('aria-invalid'), 'true');
  assert.equal(input.getAttribute('aria-describedby'), 're-cliente-help');
  assert.equal(text(box.querySelector('#re-cliente-help')!), tr('recipes.fieldMissing'));
});

test('a value the server refused says its code next to the field, not the generic one', async () => {
  await draw([], { cliente: tr('api.invalid.value') });
  const input = box.querySelector('#re-cliente')!;
  assert.equal(input.getAttribute('aria-invalid'), 'true');
  assert.equal(text(box.querySelector('#re-cliente-help')!), tr('api.invalid.value'));
});

test('with the value there is no note', async () => {
  await draw([], {}, { cliente: 'ACME' });
  assert.equal(box.querySelector('#re-cliente')!.getAttribute('aria-invalid'), null);
  assert.equal(box.querySelector('#re-cliente-help'), null);
});
