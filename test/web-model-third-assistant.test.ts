import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { PAGE_CAPABILITIES, pageCapabilities, type PageCapability } from '../src/shared/assistants.ts';
import type { ProviderView } from '../src/shared/api.ts';
import type { VNode } from 'preact';

/**
 * A third assistant is not Claude Code's nor OpenCode's: the page reads its capabilities and the
 * providers that serve it, never the name. Each case below is a branch that used to answer by the
 * assistant's name; the suite fails on the old code.
 */
const provider = (id: string, name: string, assistants: string[]): ProviderView => ({
  id, preset: id, name, baseUrl: `https://${id}.example`, fastModel: null, models: [], needsKey: true, keyHint: 'ab12', flatRate: false, keyUrl: null, assistants: assistants as never,
});
const thirdProvider = provider('thirdp', 'Tercero', ['third']);
const paidProvider = provider('ocp', 'OpenCode de pago', ['opencode']);
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/defaults': { model: null, effort: null, ultracode: false, permissionMode: 'default', allowBypass: false, favorites: [] },
  'GET /api/providers': { providers: [thirdProvider, paidProvider], presets: [] },
  'GET /api/providers/thirdp/models': [{ id: 'm1', name: 'm1', efforts: ['low', 'max'], effortsKnown: true }],
  'GET /api/providers/ocp/models': [{ id: 'paid-model', name: 'paid-model', efforts: [], effortsKnown: false }],
  'GET /api/assistants/opencode/models': { list: { at: Date.now(), models: [{ value: 'opencode/big-pickle', name: 'Big Pickle' }] } },
});
const { appState, t } = await import('../web/src/store.ts');
const { catalog } = await import('../web/src/catalog.ts');
const {
  defaults, defaultFor, choiceOf, effortToSend, effortShown, providerChoices, providerModels, opencodeLevels, loadModelSettings,
} = await import('../web/src/models.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ModelMenu, ModeMenu, EffortPicker, modelButtonLabel } = await import('../web/src/components/ModelPicker.tsx');
const { runSettings } = await import('../web/src/session-proposal-actions.ts');
const box = document.createElement('div');
document.body.append(box);

/** A third assistant's row: every page capability off, or the ones a case turns on. */
const thirdCaps = (on: Record<string, boolean> = {}): Record<string, boolean> =>
  Object.fromEntries([...PAGE_CAPABILITIES, 'effortExact'].map((c) => [c, on[c] ?? false]));

const state = (on: Record<string, boolean> = {}, free = false, ready: readonly string[] = ['third']) => stateOf({
  lang: 'es',
  ready: ready as never,
  assistants: { ...pageCapabilities(), third: thirdCaps(on) } as never,
  opencode: { on: true, allowed: true, why: 'allowed', freeModels: free },
});
const rounds = async (n = 4) => { for (let i = 0; i < n; i++) await act(async () => { await settle(); }); };
const draw = async (node: VNode<any>) => {
  await act(async () => { render(null, box); });
  await act(async () => { render(node, box); });
  await rounds();
};

test('the menu of a third assistant: its own models, and OpenCode\'s free list only in OpenCode\'s section', async () => {
  appState.value = state({}, true);
  catalog.value = { models: [{ value: 'default', displayName: 'Opus', description: 'Opus · recommended', efforts: ['low', 'xhigh'], auto: false }], account: null };
  await loadModelSettings();
  await draw(h(ModelMenu, { value: null, assistant: 'third', also: 'opencode', onPick: () => {} }));
  const groups = [...box.querySelectorAll<HTMLElement>('.model-group')].map((g) => text(g));
  assert.ok(groups[0]!.includes('m1') && !groups[0]!.includes('Big Pickle'), 'the third\'s own group, not the free list');
  assert.ok(groups.some((g) => g.includes('Big Pickle')), 'OpenCode\'s free list under its own heading');
  assert.deepEqual([...box.querySelectorAll<HTMLElement>('.menu-assistant')].map((x) => text(x)), ['third', 'OpenCode'], 'each assistant under its name');
  assert.ok(!text(box).includes('Opus'), 'not the catalog\'s');
  assert.ok(!groups[0]!.includes('paid-model'), 'not another provider\'s in its own group');
});

test('a third assistant with no model and free models on asks for a model, not OpenCode\'s choice', () => {
  appState.value = state({}, true);
  assert.equal(modelButtonLabel(null, '', null, 'third'), t.value('modelMenu.pickOne'));
});

test('runSettings: a third assistant\'s ultracode row without its provider loaded still sends ultracode', async () => {
  appState.value = state({ ultracode: true });
  await loadModelSettings();
  providerModels.value = {};
  defaults.value = { ...defaults.value, byAssistant: { third: { model: 'thirdp/m1', effort: null, ultracode: true } } };
  assert.deepEqual(runSettings(null, 'third' as never), { ultracode: true });
});

test('a third assistant combined with OpenCode: the paid provider\'s favorite stays with free models off', async () => {
  appState.value = state({}, false);
  await loadModelSettings();
  defaults.value = { ...defaults.value, favorites: ['ocp/paid-model'] };
  await draw(h(ModelMenu, { value: null, assistant: 'third', also: 'opencode', onPick: () => {} }));
  assert.ok(text(box).includes('paid-model'), text(box));
});

test('a third assistant\'s default: its provider\'s model when it serves it; never the catalog\'s default', async () => {
  appState.value = state({ ultracode: true });
  await loadModelSettings();
  providerModels.value = { thirdp: { state: 'ok', models: [{ id: 'm1', name: 'm1', efforts: ['low', 'max'], effortsKnown: true }] } };
  defaults.value = { ...defaults.value, model: 'claude/opus', effort: 'high', ultracode: true, byAssistant: { third: { model: 'thirdp/m1', effort: 'high', ultracode: true } } };
  assert.deepEqual(defaultFor('third'), { model: 'thirdp/m1', effort: 'high', ultracode: true }, 'its own ultracode capability');
  appState.value = state({ ultracode: false });
  assert.deepEqual(defaultFor('third'), { model: 'thirdp/m1', effort: 'high', ultracode: false }, 'ultracode off in its row');
  // A global default of Claude's is not its own.
  defaults.value = { ...defaults.value, byAssistant: undefined, model: 'claude/opus', effort: 'high' };
  assert.deepEqual(defaultFor('third'), { model: null, effort: null, ultracode: false });
});

test('a third assistant\'s effort: exact when its row says so, translated by its engine when it does not', () => {
  providerModels.value = { thirdp: { state: 'ok', models: [{ id: 'm1', name: 'm1', efforts: ['low', 'max'], effortsKnown: true }] } };
  appState.value = state({ effortExact: true });
  const choice = choiceOf('thirdp/m1', 'third')!;
  assert.equal(choice.ref, 'thirdp/m1');
  assert.equal(effortToSend(choice, 'high', 'third'), null, 'not an exact level');
  assert.equal(effortShown(choice, 'high', 'third'), 'high', 'shown as chosen');
  appState.value = state();
  assert.equal(effortToSend(choice, 'high', 'third'), 'high', 'its engine sends it');
  assert.equal(effortShown(choice, 'high', 'third'), 'max', 'its engine maps it');
});

test('a third assistant\'s provider choices: its engine\'s levels only when its row does not send the exact one', () => {
  providerModels.value = { thirdp: { state: 'ok', models: [{ id: 'm1', name: 'm1', efforts: ['low', 'max'], effortsKnown: true }] } };
  opencodeLevels.value = { seen: true, models: { 'thirdp/m1': ['low', 'high'] } };
  appState.value = state({ effortExact: false });
  assert.deepEqual(providerChoices('thirdp', 'third')[0]!.efforts, ['low', 'high']);
  assert.deepEqual(choiceOf('thirdp/m1', 'third')!.efforts, ['low', 'high']);
  appState.value = state({ effortExact: true });
  assert.deepEqual(providerChoices('thirdp', 'third')[0]!.efforts, ['low', 'max']);
  assert.deepEqual(choiceOf('thirdp/m1', 'third')!.efforts, ['low', 'max']);
});

test('a third assistant\'s modes: its own name in the no-auto note, never OpenCode\'s', async () => {
  appState.value = state();
  await draw(h(ModeMenu, { assistant: 'third', mode: 'default', choice: null, onMode: () => {} }));
  assert.ok(text(box).includes('third no tiene'), text(box));
  assert.ok(!text(box).includes('OpenCode no tiene'), 'not OpenCode\'s note');
});

test('the effort piece shows ultracode for a third assistant only when its row says so', async () => {
  const choice = { ref: 'thirdp/m1', label: '', provider: 'thirdp', efforts: ['low', 'max'], effortsKnown: true, auto: false, ultracode: true, isDefault: false };
  appState.value = state({ ultracode: true });
  await draw(h(EffortPicker, { choice, effort: null, assistant: 'third', ultracode: false, onEffort: () => {}, onUltracode: () => {} }));
  assert.equal(box.querySelectorAll('[role="switch"]').length, 1, 'its row allows it');
  appState.value = state({ ultracode: false });
  await draw(h(EffortPicker, { choice, effort: null, assistant: 'third', ultracode: false, onEffort: () => {}, onUltracode: () => {} }));
  assert.equal(box.querySelector('[role="switch"]'), null, 'its row does not');
});
