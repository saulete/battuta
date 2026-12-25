import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, h } from 'preact';
import { act } from 'preact/test-utils';
import { EMPTY_STATE_ROUTES, button, fakeServer, settle, stateOf } from './web-dom.ts';
import type { ProviderView } from '../src/shared/api.ts';
import { appState, t } from '../web/src/store.ts';
const { toast } = await import('../web/src/toast.ts');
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
  await act(async () => { render(h(ProviderCard, { p: provider(), part: 'more' }), box); });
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

test('Avanzado has the address, the models by hand and the fast model; Asistente only asks for the key', async () => {
  appState.value = stateOf({ lang: 'es' });
  await act(async () => { render(h(ProviderCard, { p: provider(), part: 'more' }), box); });
  await act(async () => { await settle(); });
  for (const id of ['url-eco', 'models-eco', 'fast-eco']) assert.ok(box.querySelector(`#${id}`), id);
  await act(async () => { render(h(ProviderCard, { p: { ...provider(), needsKey: true }, part: 'main' }), box); });
  await act(async () => { await settle(); });
  for (const id of ['url-eco', 'models-eco', 'fast-eco']) assert.equal(box.querySelector(`#${id}`), null, id);
  assert.ok(box.querySelector('#key-eco'));
});

test('a new address shows the key\'s field next to it: a kept key belongs to its address', async () => {
  appState.value = stateOf({ lang: 'es' });
  await act(async () => { render(h(ProviderCard, { p: { ...provider(), needsKey: true, keyHint: 'ab12' }, part: 'more' }), box); });
  await act(async () => { await settle(); });
  assert.equal(box.querySelector('#key-eco'), null, 'the key is in Asistente');
  const url = box.querySelector<HTMLInputElement>('#url-eco')!;
  await act(async () => { url.value = 'https://other.example/v1'; url.dispatchEvent(new Event('input', { bubbles: true })); });
  assert.ok(box.querySelector('#key-eco'), 'asked for with the new address');
});

test('one that only OpenCode uses says why Avanzado asks for no address nor fast model', async () => {
  appState.value = stateOf({ lang: 'es' });
  await act(async () => { render(h(ProviderCard, { p: { ...provider(), assistants: ['opencode'] }, part: 'more' }), box); });
  await act(async () => { await settle(); });
  assert.equal(box.querySelector('#url-eco'), null);
  assert.ok(box.textContent!.includes(t.value('settings.providerOpencodeOnly')));
});

test('another server for a saved key: said before saving, and its field stays while there is no key', async () => {
  const kept = { ...provider(), needsKey: true, keyHint: 'ab12' };
  const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'POST /api/providers/eco': { ...kept, baseUrl: 'https://other.example/v1', keyHint: null }, 'GET /api/providers/*': [] });
  for (const optional of [false, true]) {
    appState.value = stateOf({ lang: 'es' });
    const p = { ...kept, ...(optional ? { needsKey: false, keyOptional: true, assistants: ['opencode'] } : {}) } as ProviderView;
    const draw = (x: ProviderView) => act(async () => { render(h(ProviderCard, { p: x, part: 'more' }), box); await settle(); });
    await act(async () => { render(null, box); });
    await draw(p);
    const write = (id: string, v: string) => act(async () => { const el = box.querySelector<HTMLInputElement>(id)!; el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); });
    const warns = () => box.textContent!.includes(t.value('settings.providerKeyWillGo'));
    await write('#url-eco', 'https://eco.example/v2');
    assert.equal(warns(), false, 'the same server keeps its key');
    await write('#url-eco', 'https://other.example/v1');
    assert.equal(warns(), true);
    await write('#key-eco', 'sk-new');
    assert.equal(warns(), false, 'a new key goes with it');
    await write('#key-eco', '');
    await act(async () => { button(box, t.value('settings.providerSave')).click(); await settle(); });
    assert.ok(server.calls.some((c) => c.path === '/api/providers/eco'));
    assert.equal(toast.value!.text, t.value('settings.providerSavedNoKey', { name: 'Eco' }));
    await draw({ ...p, baseUrl: 'https://other.example/v1', keyHint: null });
    assert.ok(box.querySelector('#key-eco'), 'the field stays');
    assert.ok(box.textContent!.includes(t.value('settings.providerKeyNone')));
    await write('#key-eco', 'sk-new');
    assert.equal(button(box, t.value('settings.providerSave')).disabled, false, 'and it can be saved from here');
    await draw({ ...p, baseUrl: 'https://other.example/v1', keyHint: 'cd34' });
    await write('#key-eco', '');
  }
});
