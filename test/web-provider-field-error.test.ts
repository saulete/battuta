import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { failure, fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProviderView } from '../src/shared/api.ts';

/** A 400 with `fields` says which provider field is wrong, next to it. */
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/providers/eco/models': [],
  'POST /api/providers/eco': () => failure(400, 'invalid', { fields: [{ path: 'baseUrl', code: 'invalid_type' }] }),
});
const { appState, t } = await import('../web/src/store.ts');
const { toast } = await import('../web/src/toast.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ProviderCard } = await import('../web/src/screens/settings-provider-card.tsx');
const box = document.createElement('div');
document.body.append(box);

const provider = (): ProviderView => ({
  id: 'eco', preset: 'eco', name: 'Eco', baseUrl: 'https://eco.example/v1', fastModel: null, models: [],
  needsKey: false, keyHint: null, flatRate: false, keyUrl: null, assistants: ['claude-code'], health: null,
});
const saveRoute = server.routes['POST /api/providers/eco'];
afterEach(async () => {
  await act(async () => { render(null, box); });
  server.routes['POST /api/providers/eco'] = saveRoute;
  toast.value = null;
});

test('the provider\'s 400 field error goes under its field, not only a toast', async () => {
  appState.value = stateOf({ lang: 'es' });
  await act(async () => { render(h(ProviderCard, { p: provider(), part: 'more' }), box); });
  await act(async () => { await settle(); });
  const url = box.querySelector<HTMLInputElement>('#url-eco')!;
  await act(async () => { url.value = 'https://eco.example/v2'; url.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => { box.querySelector<HTMLButtonElement>('.prov-actions .ds-btn--primary')!.click(); });
  await act(async () => { await settle(); });
  const error = box.querySelector('#url-eco-help');
  assert.ok(error, 'an error next to the URL field');
  assert.match(text(error), new RegExp(t.value('api.invalid.type')));
  assert.equal(box.querySelector('.prov-actions .prov-result'), null, 'no generic footer for a field');
  // Editing that field clears its error, not the others.
  await act(async () => { url.value = 'https://eco.example/v3'; url.dispatchEvent(new Event('input', { bubbles: true })); });
  assert.equal(box.querySelector('#url-eco-help'), null, 'the error goes with the edit');
});

test('a field the card does not draw falls to the general notice, never to silence', async () => {
  appState.value = stateOf({ lang: 'es' });
  server.routes['POST /api/providers/eco'] = () => failure(400, 'invalid', { fields: [{ path: 'unknownField', code: 'invalid_type' }] });
  await act(async () => { render(h(ProviderCard, { p: provider(), part: 'more' }), box); });
  await act(async () => { await settle(); });
  const url = box.querySelector<HTMLInputElement>('#url-eco')!;
  await act(async () => { url.value = 'https://eco.example/v2'; url.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => { box.querySelector<HTMLButtonElement>('.prov-actions .ds-btn--primary')!.click(); });
  await act(async () => { await settle(); });
  assert.equal(box.querySelector('.ds-field-help--error'), null, 'nothing is marked');
  assert.match(toast.value?.text ?? '', /unknownField: .+/);
});
