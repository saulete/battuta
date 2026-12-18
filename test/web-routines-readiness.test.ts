import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, stateOf } from './web-dom.ts';
import { setProviders } from '../web/src/models.ts';
import type { ProviderView, RoutineView } from '../src/shared/api.ts';

/** The page's rule for a routine that will not start, from the state and providers it already has. */
fakeServer({});
const { appState } = await import('../web/src/store.ts');
const { routineReadiness } = await import('../web/src/routines.ts');

const provider = (over: Partial<ProviderView> = {}): ProviderView => ({
  id: 'openai', preset: 'openai', name: 'OpenAI', baseUrl: 'https://api.example', fastModel: null, models: [],
  needsKey: true, keyHint: 'sk-test', flatRate: false, keyUrl: null, assistants: ['opencode'], health: null, ...over,
} as ProviderView);
const routine = (over: Partial<Pick<RoutineView, 'kind' | 'paused' | 'assistant' | 'model'>> = {}) => ({ kind: 'ai' as const, paused: false, ...over });
const state = (over: Parameters<typeof stateOf>[0] = {}) => stateOf({
  lang: 'es',
  ready: [],
  claudeCode: { on: true, chosen: true, forced: false },
  opencode: { on: true, allowed: true, why: 'allowed', ready: false, freeModels: true },
  ...over,
});

test('Claude Code on but not installed or signed in: not ready, not a model problem', () => {
  appState.value = state();
  setProviders([]);
  assert.deepEqual(routineReadiness(routine()), { reason: 'assistant-not-ready', assistant: 'claude-code' });
});

test('OpenCode on but not downloaded: not ready; no free models and no provider: no model', () => {
  appState.value = state();
  setProviders([]);
  assert.deepEqual(routineReadiness(routine({ assistant: 'opencode' })), { reason: 'assistant-not-ready', assistant: 'opencode' }, 'free models but the program is not ready');
  appState.value = state({ opencode: { on: true, allowed: true, why: 'allowed', ready: false, freeModels: false } });
  assert.deepEqual(routineReadiness(routine({ assistant: 'opencode' })), { reason: 'no-model', assistant: 'opencode' });
});

test('a provider that serves OpenCode but no model chosen: the text says to choose a model', () => {
  appState.value = state({ opencode: { on: true, allowed: true, why: 'allowed', ready: false, freeModels: false } });
  setProviders([provider()]);
  assert.deepEqual(routineReadiness(routine({ assistant: 'opencode' })), { reason: 'choose-model', assistant: 'opencode' });
  assert.deepEqual(routineReadiness(routine({ assistant: 'opencode', model: 'openai/gpt-6' })), { reason: 'assistant-not-ready', assistant: 'opencode' }, 'a model is chosen; the program still is not ready');
});

test('a model that no longer fits its assistant: said; paused routines are not judged', () => {
  appState.value = state({ ready: ['claude-code'] });
  setProviders([provider()]);
  assert.deepEqual(routineReadiness(routine({ model: 'openai/gpt-6' })), { reason: 'model-unfit', assistant: 'claude-code', model: 'openai/gpt-6' });
  assert.equal(routineReadiness(routine({ paused: true })), null);
  assert.equal(routineReadiness(routine({ kind: 'script' })), null);
  appState.value = state({ ready: ['claude-code'], claudeCode: { on: false, chosen: true, forced: false } });
  assert.deepEqual(routineReadiness(routine()), { reason: 'assistant-off', assistant: 'claude-code' });
});

test('a ready assistant with no model is fine; a valid provider model is fine', () => {
  appState.value = state({ ready: ['claude-code'] });
  setProviders([provider({ assistants: ['claude-code'] })]);
  assert.equal(routineReadiness(routine()), null);
  appState.value = state({ ready: ['claude-code'] });
  assert.equal(routineReadiness(routine({ model: 'openai/gpt-6' })), null);
});
