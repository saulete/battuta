import { test } from 'node:test';
import assert from 'node:assert/strict';
import { labelOf, lastModel, claudeChoices, choiceOf, favoriteRefs } from '../web/src/models.ts';
import { catalog } from '../web/src/catalog.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import type { ModelOption } from '../src/shared/api.ts';

const option = (value: string, displayName: string, description = ''): ModelOption => ({ value, displayName, description, efforts: [] });

test('header and box: with no model chosen in Battuta, the one the session runs with', () => {
  // What the process reported at init, written like the menus.
  assert.equal(labelOf(null, 'claude-haiku-5-5'), 'claude/haiku-5.5');
  // A choice made in Battuta wins over it.
  assert.equal(labelOf('ollama-cloud/gpt-oss:120b', 'claude-haiku-5-5'), 'ollama-cloud/gpt-oss:120b');
  // Without a process yet: the last answer says it.
  const items: ChatItem[] = [
    { kind: 'assistant', id: 'a#0', text: 'uno', streaming: false, model: 'claude-opus-5-5' },
    { kind: 'assistant', id: 'b#0', text: 'dos', streaming: false, model: 'claude-haiku-5-5' },
    { kind: 'assistant', id: 'c#0', text: 'tres', streaming: false },
  ];
  assert.equal(lastModel(items), 'claude-haiku-5-5');
  assert.equal(lastModel([]), null);
  assert.equal(labelOf(null, lastModel(items)), 'claude/haiku-5.5');
});

// Claude Code listed a family alias and its versioned variants under the same display
// name. One label picked any of them; the explicit ones answer 404 model_not_found.
const fableModels: ModelOption[] = [
  option('default', 'Default (recommended)', 'Opus 5.5 · The recommended model'),
  option('fable', 'Fable 5.2', 'Fable 5.2 · Most capable'),
  option('claude-fable-5-2', 'Fable 5.2', 'Fable 5.2 · Most capable'),
  option('claude-fable-5-1[1m]', 'Fable 5.1', 'Fable 5.1 · Most capable'),
];

/** The catalog as a test needs it, restored afterwards so one test never changes the next. */
const withCatalog = (models: ModelOption[], fn: () => void): void => {
  const before = catalog.value;
  catalog.value = { models, account: null };
  try { fn(); } finally { catalog.value = before; }
};

test('one label, one reference: the Fable variants give way to the alias that answers', () => {
  withCatalog(fableModels, () => {
    const fable = claudeChoices.value.filter((c) => c.label === 'claude/fable-5.2');
    assert.equal(fable.length, 1);
    assert.equal(fable[0]!.ref, 'claude/fable');
    // The variants the provider no longer serves are not offered.
    assert.ok(!claudeChoices.value.some((c) => c.ref === 'claude/claude-fable-5-2'));
    assert.ok(!claudeChoices.value.some((c) => c.ref === 'claude/claude-fable-5-1[1m]'));
  });
});

test('a session or a setting saved with a dead variant opens on the alias', () => {
  withCatalog(fableModels, () => {
    assert.equal(choiceOf('claude/claude-fable-5-2')?.ref, 'claude/fable');
    assert.equal(choiceOf('claude/claude-fable-5-1[1m]')?.ref, 'claude/fable');
    assert.equal(labelOf('claude/claude-fable-5-2'), 'claude/fable-5.2');
    assert.equal(labelOf('claude/claude-fable-5-1[1m]'), 'claude/fable-5.2');
    // What a process reports for a variant shows the same label.
    assert.equal(labelOf(null, 'claude-fable-5-1[1m]'), 'claude/fable-5.2');
    assert.equal(labelOf(null, 'claude-fable-5-2'), 'claude/fable-5.2');
  });
});

test('a Fable variant listed alone goes to the alias the provider serves', () => {
  withCatalog([option('claude-fable-5-1[1m]', 'Fable 5.1')], () => {
    // The catalog lists the variant and never the alias; `fable` is a family known to answer, so
    // the menu offers it and a setting or session holding the dead variant opens on it.
    const fable = claudeChoices.value.find((c) => c.label === 'claude/fable-5.1');
    assert.equal(fable?.ref, 'claude/fable');
    assert.equal(choiceOf('claude/claude-fable-5-1[1m]')?.ref, 'claude/fable');
    assert.equal(choiceOf('claude/fable')?.ref, 'claude/fable');
  });
});

test('a variant of a family outside the table keeps its id: no alias is invented', () => {
  withCatalog([option('claude-opus-5-5[1m]', 'Opus 5.5')], () => {
    assert.equal(choiceOf('claude/claude-opus-5-5[1m]')?.ref, 'claude/claude-opus-5-5[1m]');
    // The catalog never listed «opus»: it is not offered.
    assert.equal(choiceOf('claude/opus'), null);
  });
});

test('a pinned version the catalog never listed is not swapped for the alias', () => {
  withCatalog([option('opus', 'Opus 5.5')], () => {
    const pinned = 'claude/claude-opus-4-1-20250805';
    assert.equal(choiceOf(pinned), null);
    assert.equal(labelOf(pinned), 'claude/claude-opus-4-1-20250805');
  });
});

test('favourites read a dead variant as its alias, once', () => {
  withCatalog(fableModels, () => {
    assert.deepEqual(favoriteRefs(['claude/claude-fable-5-2', 'claude/fable', 'ollama-cloud/glm-5.3']), ['claude/fable', 'ollama-cloud/glm-5.3']);
  });
});
