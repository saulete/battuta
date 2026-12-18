import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProviderView } from '../src/shared/api.ts';

/**
 * Ajustes › Asistentes y proveedores: «Otro compatible con OpenAI» is offered only with OpenCode on,
 * asks for a name, an address and a key that may stay empty, and says when `/v1` was added. Its card
 * shows the person's name, its address and its optional key, never OpenCode's internal name.
 */
const view = (o: Partial<ProviderView> = {}): ProviderView => ({
  id: 'lm-studio', preset: 'custom-openai', name: 'LM Studio', baseUrl: 'http://localhost:1234/v1',
  fastModel: null, models: [], needsKey: false, keyOptional: true, keyHint: null, flatRate: false,
  keyUrl: null, assistants: ['opencode'], ...o,
});
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/providers': { providers: [], presets: [] },
  'POST /api/providers': (c: { body: Record<string, unknown> }) => view({
    name: String(c.body.name ?? 'LM Studio'),
    baseUrl: c.body.baseUrl === 'http://localhost:1234' ? 'http://localhost:1234/v1' : String(c.body.baseUrl),
    keyHint: c.body.key ? 'algo' : null,
    ...(c.body.baseUrl === 'http://localhost:1234' ? { addedV1: true } : {}),
  }),
  'GET /api/providers/lm-studio/models': [],
});
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ProviderAddSection } = await import('../web/src/screens/settings-provider-add.tsx');
const { ProviderCard } = await import('../web/src/screens/settings-provider-card.tsx');
const { setProviders, presetList, byHandPresets } = await import('../web/src/models.ts');
const { toast } = await import('../web/src/toast.ts');
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
const rounds = async (n = 6) => { for (let i = 0; i < n; i++) await act(async () => { await settle(); }); };
const withOpencode = (on: boolean) => {
  appState.value = stateOf({ lang: 'es', opencode: { on, allowed: true, why: 'allowed' } } as never);
  // The server lists the «Otro» kinds that can be added now: the OpenAI one only while OpenCode is on.
  byHandPresets.value = on ? ['custom', 'custom-openai'] : ['custom'];
};
const press = async (label: string) => {
  const b = [...box.querySelectorAll<HTMLButtonElement>('button')].find((x) => text(x) === label);
  assert.ok(b, `the button «${label}» is there`);
  await act(async () => { b.click(); });
  await rounds(2);
};
const type = async (id: string, value: string) => {
  const el = box.querySelector<HTMLInputElement>(`#${id}`)!;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => { set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); });
  await rounds(1);
};
afterEach(async () => {
  await act(async () => { render(null, box); });
  server.calls.length = 0;
  toast.value = null;
  setProviders([]);
  presetList.value = [];
  byHandPresets.value = ['custom'];
});

test('with OpenCode off the server offers only «Otro compatible con Claude», so the OpenAI button is not shown', async () => {
  setProviders([]);
  presetList.value = [];
  withOpencode(false);
  await act(async () => { render(h(ProviderAddSection, {}), box); });
  await rounds();
  assert.ok(!text(box).includes(tr('settings.otherProviderOpenAi')));
  assert.ok(text(box).includes(tr('settings.otherProvider')), 'the Claude one stays');
});

test('with OpenCode on the server offers it too, and the button is there, next to the Claude one', async () => {
  setProviders([]);
  presetList.value = [];
  withOpencode(true);
  await act(async () => { render(h(ProviderAddSection, {}), box); });
  await rounds();
  assert.ok(text(box).includes(tr('settings.otherProviderOpenAi')));
  assert.ok(text(box).includes(tr('settings.otherProvider')));
});

test('the two «Otro compatible…» wait folded under «Avanzado», and folding keeps a form half filled', async () => {
  setProviders([]);
  presetList.value = [];
  withOpencode(true);
  await act(async () => { render(h(ProviderAddSection, {}), box); });
  await rounds();
  const other = () => [...box.querySelectorAll<HTMLButtonElement>('button')].find((x) => text(x) === tr('settings.otherProviderOpenAi'))!;
  const fold = () => box.querySelector<HTMLButtonElement>('.ds-sheet-fold')!;
  assert.equal(text(fold()), tr('settings.advanced'));
  assert.equal(fold().getAttribute('aria-expanded'), 'false');
  assert.ok(other().closest('[hidden]'), 'folded at first');
  await press(tr('settings.advanced'));
  assert.equal(other().closest('[hidden]'), null, 'shown once unfolded');
  await press(tr('settings.otherProviderOpenAi'));
  await type('new-name', 'A medias');
  await press(tr('settings.advanced'));
  await press(tr('settings.advanced'));
  assert.equal(box.querySelector<HTMLInputElement>('#new-name')!.value, 'A medias', 'nothing typed is lost');
});

test('it adds without a key, says that /v1 was added, and closes the form', async () => {
  setProviders([]);
  presetList.value = [];
  withOpencode(true);
  await act(async () => { render(h(ProviderAddSection, {}), box); });
  await rounds();
  await press(tr('settings.advanced'));
  await press(tr('settings.otherProviderOpenAi'));
  assert.ok(box.querySelector('#new-url'), 'the form is open');
  assert.equal(box.querySelector('#new-url')!.getAttribute('aria-describedby'), 'new-url-hint');
  assert.ok(text(box).includes(tr('settings.providerOpenAiUrlHint')));
  assert.ok(text(box).includes(tr('settings.providerKeyOptionalLabel')), 'optional is in the label');
  await type('new-name', 'LM Studio');
  await type('new-url', 'http://localhost:1234');
  await press(tr('settings.addProvider'));
  await rounds();
  assert.deepEqual(server.to('POST /api/providers').at(-1)!.body, { preset: 'custom-openai', name: 'LM Studio', baseUrl: 'http://localhost:1234' });
  assert.equal(toast.value?.text, tr('settings.providerUrlAddedV1'));
  assert.equal(box.querySelector('#new-url'), null, 'the form closed');
});

test('it adds with a key and an address that already has /v1, and does not warn', async () => {
  setProviders([]);
  presetList.value = [];
  withOpencode(true);
  await act(async () => { render(h(ProviderAddSection, {}), box); });
  await rounds();
  await press(tr('settings.advanced'));
  await press(tr('settings.otherProviderOpenAi'));
  await type('new-name', 'Casa');
  await type('new-url', 'https://llm.example.com/v1');
  await type('new-key', 'sk-casa');
  await press(tr('settings.addProvider'));
  await rounds();
  assert.deepEqual(server.to('POST /api/providers').at(-1)!.body, { preset: 'custom-openai', name: 'Casa', baseUrl: 'https://llm.example.com/v1', key: 'sk-casa' });
  assert.equal(toast.value, null, 'no /v1 notice when the address already had it');
});

test('its card shows the person’s name, the address and the optional key; never the fast model nor OpenCode’s name', async () => {
  appState.value = stateOf({ lang: 'es' });
  await act(async () => { render(h(ProviderCard, { p: view() }), box); });
  await rounds();
  assert.ok(text(box).includes('LM Studio'));
  assert.ok(box.querySelector('#url-lm-studio'), 'the address can be edited');
  assert.ok(box.querySelector('#key-lm-studio'), 'the optional key has its field');
  assert.equal(box.querySelector('#fast-lm-studio'), null, 'no fast model for it');
  assert.ok(text(box).includes(tr('settings.providerKeyOptional')));
  assert.ok(!text(box).includes('battuta-'), 'OpenCode’s internal name never reaches the card');
  assert.ok(!text(box).includes(tr('settings.providerOpencodeOnly')));
});
