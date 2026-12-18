import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchTier, suggestTierModels, tierFamilies } from '../src/core/levels/tiers.ts';

/**
 * The tier table (spec 6, phase 2): the model families each level is for, by provider group, and
 * the suggestions among the configured catalogues only. A pattern that matches nothing is ignored.
 */
test('the families of each level, by group, with the public name of the open column', () => {
  assert.deepEqual(tierFamilies('superior').map((f) => [f.group, f.label]), [
    ['anthropic', 'Claude Fable'], ['openai', 'GPT Astra'], ['google', 'Gemini Pro / Carbon'], ['open', 'GLM Flagship / Kimi Pro'],
  ]);
  assert.deepEqual(tierFamilies('advanced').map((f) => f.label), ['Claude Opus', 'GPT Sol', 'Gemini Neon', 'Qwen Max / Mistral Large / Kimi']);
  assert.deepEqual(tierFamilies('normal').map((f) => f.label), ['Claude Sonnet', 'GPT Terra', 'Gemini Flash', 'DeepSeek Flash / GLM / MiMo Pro']);
  assert.deepEqual(tierFamilies('fast').map((f) => f.label), ['Claude Haiku', 'GPT Luna', 'Gemini Flash-Lite', 'Qwen MoE / Gemma']);
});

test('a model belongs to a level by its family, not by its exact version', () => {
  const cases: [string, string][] = [
    ['claude/fable', 'superior'], ['claude/fable-5-2', 'superior'], ['claude/opus-4-1', 'advanced'], ['claude/sonnet-4-5', 'normal'], ['claude/haiku-4-5', 'fast'],
    ['openai/gpt-astra', 'superior'], ['openai/gpt-sol', 'advanced'], ['openai/gpt-terra', 'normal'], ['openai/gpt-luna', 'fast'],
    ['google/gemini-2.5-pro', 'superior'], ['google/carbon', 'superior'], ['google/gemini-neon', 'advanced'], ['google/gemini-2.5-flash', 'normal'], ['google/gemini-2.5-flash-lite', 'fast'],
    ['openrouter/glm-5-flagship', 'superior'], ['openrouter/glm-4.6', 'normal'], ['openrouter/kimi-k2', 'superior'], ['openrouter/kimi', 'advanced'],
    ['openrouter/qwen2.5-max', 'advanced'], ['openrouter/qwen-moe', 'fast'], ['openrouter/gemma-3', 'fast'], ['openrouter/deepseek-flash', 'normal'], ['openrouter/mimo-pro', 'normal'],
  ];
  for (const [ref, level] of cases) assert.equal(matchTier(level as never, ref)?.label.length ? level : null, level, `${ref} → ${level}`);
  assert.equal(matchTier('advanced', 'openai/gpt-4o'), null, 'a family that is not in the table is ignored');
});

test('suggestions: only the configured models that the assistant serves, never one of another assistant', () => {
  const refs = ['claude/opus-4-1', 'openai/gpt-sol', 'openrouter/qwen2.5-max', 'google/gemini-neon', 'openrouter/unknown'];
  const serves = (ref: string, assistant: string) => assistant === 'claude-code' ? ref.startsWith('claude/') || ref.startsWith('openai/') : ref.startsWith('openrouter/') || ref.startsWith('google/');
  assert.deepEqual(suggestTierModels('advanced', refs, serves, 'claude-code'), ['claude/opus-4-1', 'openai/gpt-sol']);
  assert.deepEqual(suggestTierModels('advanced', refs, serves, 'opencode'), ['openrouter/qwen2.5-max', 'google/gemini-neon']);
  assert.deepEqual(suggestTierModels('fast', refs, serves, 'claude-code'), [], 'nothing configured for that level is ignored');
});
