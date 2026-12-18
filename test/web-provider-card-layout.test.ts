import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, h } from 'preact';
import { act } from 'preact/test-utils';
import { settle, stateOf } from './web-dom.ts';
import type { ProviderView } from '../src/shared/api.ts';
import { appState } from '../web/src/store.ts';
const { ProviderCard } = await import('../web/src/screens/settings-provider-card.tsx');

/**
 * The provider card's fields are the Field piece in its row layout: the card only stacks them. A
 * `.prov-grid` around them made the whole Field sit in the grid's 150 px label column.
 */
const box = document.createElement('div');
document.body.append(box);
const provider = (): ProviderView => ({
  id: 'eco', preset: 'eco', name: 'Eco', baseUrl: 'https://eco.example/v1', fastModel: null, models: [],
  needsKey: false, keyHint: null, flatRate: false, keyUrl: null, assistants: ['claude-code'], health: null,
});
afterEach(async () => { await act(async () => { render(null, box); }); });

test('the provider card stacks Field rows; each field owns its label column', async () => {
  appState.value = stateOf({ lang: 'es' });
  await act(async () => { render(h(ProviderCard, { p: provider() }), box); });
  await act(async () => { await settle(); });
  const stack = box.querySelector<HTMLElement>('.prov-card > .prov-grid.prov-fields');
  assert.ok(stack, 'the card has the field stack');
  const fields = [...stack!.querySelectorAll<HTMLElement>(':scope > .ds-field--row')];
  assert.ok(fields.length >= 2, 'the provider fields are direct row Fields');
  for (const field of fields) {
    assert.ok(field.querySelector(':scope > .ds-field-label'), 'the label is inside the Field');
    assert.ok(field.querySelector(':scope > .ds-field-row-body'), 'the control is in the Field body');
  }
});

test('«Modelo rápido» waits under «Avanzado», after the other fields, and unfolds with its title', async () => {
  appState.value = stateOf({ lang: 'es' });
  await act(async () => { render(h(ProviderCard, { p: provider() }), box); });
  await act(async () => { await settle(); });
  const fast = box.querySelector<HTMLInputElement>('#fast-eco')!;
  assert.ok(fast, 'a provider for Claude Code has its fast model');
  const fold = box.querySelector<HTMLButtonElement>('.prov-fields > .ds-sheet .ds-sheet-fold')!;
  assert.ok(fold.closest('.ds-sheet')!.contains(fast), 'the field is in the fold');
  assert.equal(fold.closest('.prov-fields > *'), box.querySelector('.prov-fields')!.lastElementChild, 'the fold comes last');
  assert.ok(fast.closest('[hidden]'), 'folded at first');
  await act(async () => { fold.click(); });
  assert.equal(fast.closest('[hidden]'), null, 'shown once unfolded');
});
