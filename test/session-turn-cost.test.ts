import { test } from 'node:test';
import assert from 'node:assert/strict';
import { turnCost, tokensOf, type TurnCostInput } from '../src/core/session-runtime/index.ts';

const usage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 100, cacheCreationTokens: 1 };
/** A turn of `assistant`, whose provider is the model's prefix (or Claude's), with these results. */
const input = (o: Partial<Omit<TurnCostInput, 'result'>> & { result?: Partial<TurnCostInput['result']> } = {}): TurnCostInput => ({
  assistant: 'claude-code',
  model: 'claude-opus',
  modelRefs: false,
  providerOf: (m) => (m?.includes('/') ? m.slice(0, m.indexOf('/')) : 'claude'),
  ...o,
  result: { turnCostUsd: 0.25, usage, ...o.result },
});

test('a Claude turn with a price: the SDK figure, as Claude\'s, with all its tokens', () => {
  assert.deepEqual(turnCost(input()), { model: 'claude-opus', provider: 'claude', source: 'claude', cost: 0.25, tokens: 116 });
});

test('no figure and no source: «none», and nothing is charged', () => {
  const c = turnCost(input({ result: { turnCostUsd: null } }));
  assert.equal(c.source, 'none');
  assert.equal(c.cost, null);
});

test('a flat-rate provider charges nothing per turn: «plan», never Claude\'s own', () => {
  const flatRate = (p: string) => p === 'zai' || p === 'claude';
  const flat = turnCost(input({ assistant: 'opencode', model: 'zai/glm', flatRate, result: { costSource: 'provider' } }));
  assert.deepEqual([flat.source, flat.cost, flat.provider], ['plan', null, 'zai']);
  // Claude is never a flat rate here, whatever the provider rules say.
  assert.equal(turnCost(input({ flatRate })).source, 'claude');
});

test('an engine that says its model as a ref keeps the turn\'s first one; one that says the turn\'s own as it starts gives it', () => {
  assert.equal(turnCost(input({ assistant: 'opencode', modelRefs: true, model: 'b/two', turnModel: 'a/one', result: { costSource: 'provider' } })).provider, 'a');
  assert.equal(turnCost(input({ assistant: 'opencode', modelRefs: true, model: 'b/two', turnModel: null, result: { costSource: 'provider' } })).model, 'b/two');
  assert.equal(turnCost(input({ model: 'claude-opus', turnModel: 'claude-haiku' })).model, 'claude-opus');
  // Whatever the assistant, by what its engine says.
  assert.equal(turnCost(input({ assistant: 'tercero' as never, modelRefs: true, model: 'b/two', turnModel: 'a/one' })).model, 'a/one');
  assert.equal(turnCost(input({ assistant: 'opencode', modelRefs: false, model: 'b/two', turnModel: 'a/one' })).model, 'b/two');
});

test('a 0 from a provider that may not price the model is «no price known», unless local or without tokens', () => {
  const zero = { costSource: 'provider' as const, turnCostUsd: 0 };
  assert.equal(turnCost(input({ assistant: 'opencode', model: 'deepseek/v4', result: zero })).source, 'none');
  assert.equal(turnCost(input({ assistant: 'opencode', model: 'ollama/x', localProvider: (p) => p === 'ollama', result: zero })).source, 'provider');
  assert.equal(turnCost(input({ assistant: 'opencode', model: 'opencode/free', result: zero })).source, 'provider', 'its own provider\'s free model');
  assert.equal(turnCost(input({ assistant: 'opencode', model: 'deepseek/v4', result: { ...zero, usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 } } })).source, 'provider');
  assert.equal(turnCost(input({ assistant: 'opencode', model: 'deepseek/v4', result: zero })).cost, null);
});

test('tokensOf: null without usage', () => {
  assert.equal(tokensOf(null), null);
  assert.equal(tokensOf(usage), 116);
});
