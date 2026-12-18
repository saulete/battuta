import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findModels, findModelTool, fitModelEffort, type ModelQueryDeps } from '../src/core/model-choice/index.ts';
import { SessionProposals, proposeSessionTool } from '../src/core/session-proposals.ts';
import type { AssistantId } from '../src/shared/assistants.ts';

const serves = (ref: string, a: AssistantId): boolean =>
  ref.startsWith('claude/') ? a === 'claude-code'
    : ref.startsWith('openrouter/') ? true
      : ref.startsWith('openai/') ? a === 'opencode'
        : ref.startsWith('deepseek/') ? true
          : false;
const levels = (ref: string): readonly string[] | null => ref.includes('deepseek-chat') || ref.includes('deepseek-r1') ? ['low', 'high'] : ref.startsWith('claude/') ? ['low', 'medium', 'high'] : null;
const deps = (favorites: string[], model?: string, byAssistant?: ModelQueryDeps['defaults']['byAssistant'], catalog: string[] = [], levelRefs?: ModelQueryDeps['levelRefs']): ModelQueryDeps => ({ favorites, defaults: { ...(model ? { model } : {}), ...(byAssistant ? { byAssistant } : {}) }, catalog, ...(levelRefs ? { levelRefs } : {}), serves, levels });

test('a loose name: favourites and defaults first; one default wins a tie; the catalog always asks', () => {
  const one = findModels('deepseek', null, deps(['deepseek/deepseek-chat'], undefined, undefined, ['deepseek/deepseek-r1']));
  assert.equal(one.chosen?.ref, 'deepseek/deepseek-chat');
  assert.equal(one.candidates[0]?.source, 'favorite');
  assert.ok(!one.candidates.some((c) => c.ref === 'deepseek/deepseek-r1'), 'the catalog is not read when a favourite has it');

  const tie = findModels('deepseek', null, deps(['deepseek/deepseek-chat', 'openrouter/deepseek/deepseek-r1']));
  assert.equal(tie.chosen, null);
  assert.equal(tie.reason, 'ambiguous');
  assert.deepEqual(tie.candidates.map((c) => c.ref), ['deepseek/deepseek-chat', 'openrouter/deepseek/deepseek-r1']);

  const def = findModels('deepseek', null, deps(['deepseek/deepseek-chat', 'openrouter/deepseek/deepseek-r1'], 'openrouter/deepseek/deepseek-r1'));
  assert.equal(def.chosen?.ref, 'openrouter/deepseek/deepseek-r1', 'one of them is a default: it wins');

  const catalog = findModels('deepseek', null, deps([], undefined, undefined, ['deepseek/deepseek-chat']));
  assert.equal(catalog.chosen, null, 'the cached catalog always asks');
  assert.equal(catalog.reason, 'ambiguous');
  assert.equal(catalog.candidates[0]?.source, 'catalog');
});

test('an assistant that does not serve the model is said, never changed for another', () => {
  const q = findModels('claude', 'opencode', deps(['claude/opus'], 'claude/opus'));
  assert.deepEqual([q.candidates.length, q.chosen, q.reason], [0, null, 'assistant-model']);
});

test('the effort is fitted to the nearest level the model takes', () => {
  assert.equal(fitModelEffort('max', ['low', 'high']), 'high');
  assert.equal(fitModelEffort('low', ['low', 'high']), 'low');
  assert.equal(fitModelEffort('medium', undefined), 'medium');
  assert.equal(fitModelEffort('high', []), null);
});

test('a model the levels name is a candidate of its own, after the favourites and the defaults', () => {
  const q = findModels('glm', null, deps(['deepseek/deepseek-chat'], 'claude/opus', undefined, [], [{ ref: 'openrouter/glm', level: 'advanced' }]));
  assert.deepEqual(q.candidates.map((c) => [c.ref, c.source, c.level]), [['openrouter/glm', 'level', 'advanced']]);
  assert.equal(q.chosen?.ref, 'openrouter/glm', 'the only candidate is chosen');
  const both = findModels('glm', null, deps([], 'openrouter/glm', undefined, [], [{ ref: 'openrouter/glm', level: 'advanced' }]));
  assert.equal(both.candidates[0]?.source, 'default', 'a default wins over a level');
});

test('find_model lists the candidates and their source for any assistant', async () => {
  const tool = findModelTool((name, assistant) => findModels(name, assistant ?? null, deps([], undefined, undefined, ['deepseek/deepseek-chat', 'openrouter/deepseek/deepseek-r1'])));
  const text = await tool.run({ name: 'deepseek' }) as string;
  assert.match(text, /deepseek\/deepseek-chat \(cached catalog;/);
  assert.match(text, /openrouter\/deepseek\/deepseek-r1 \(cached catalog;/);
  assert.match(text, /None is chosen/);
});

test('find_model keeps favourites before the catalog', async () => {
  const tool = findModelTool((name, assistant) => findModels(name, assistant ?? null, deps(['deepseek/deepseek-chat'], undefined, undefined, ['deepseek/deepseek-r1'])));
  const text = await tool.run({ name: 'deepseek' }) as string;
  assert.match(text, /deepseek\/deepseek-chat \(favorite;/);
  assert.doesNotMatch(text, /deepseek-r1/);
});

test('propose_session resolves a loose name, its assistant and its effort; a tie goes to the card', async () => {
  const s = new SessionProposals({ newId: (() => { let n = 0; return () => `p${++n}`; })() });
  const tool = proposeSessionTool(
    s, 'coord',
    () => ({ projectPath: '/p', open: true, routine: false, assistant: 'claude-code' }),
    () => {},
    (name, assistant) => findModels(name, assistant ?? null, deps(['deepseek/deepseek-chat'], undefined, undefined, [])),
    serves,
  );
  assert.equal(typeof (await tool.run({ prompt: 'Haz esto', model: 'deepseek', effort: 'max' })), 'string');
  const draft = s.list()[0]!.draft;
  assert.equal(draft.model, 'deepseek/deepseek-chat');
  assert.equal(draft.assistant, 'claude-code');
  assert.equal(draft.effort, 'high', 'the nearest level the model takes');

  const tie = new SessionProposals({ newId: (() => { let n = 0; return () => `q${++n}`; })() });
  const tieTool = proposeSessionTool(
    tie, 'coord',
    () => ({ projectPath: '/p', open: true, routine: false, assistant: 'claude-code' }),
    () => {},
    (name, assistant) => findModels(name, assistant ?? null, deps(['deepseek/deepseek-chat', 'openrouter/deepseek/deepseek-r1'])),
    serves,
  );
  await tieTool.run({ prompt: 'Haz esto', model: 'deepseek' });
  assert.equal(tie.list()[0]!.draft.model, undefined);
  assert.deepEqual(tie.list()[0]!.draft.modelCandidates?.map((c) => c.ref), ['deepseek/deepseek-chat', 'openrouter/deepseek/deepseek-r1']);

  const bad = await tool.run({ prompt: 'Haz esto', model: 'claude/opus', assistant: 'opencode' }) as { isError?: boolean };
  assert.equal(bad.isError, true);
  assert.equal(s.list().length, 1, 'nothing proposed');
});
