import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalClaudeModel, canonicalRef, modelAlias } from '../src/shared/models.ts';
import type { ModelOption } from '../src/shared/api.ts';

const option = (value: string, displayName: string): ModelOption => ({ value, displayName, description: '', efforts: [] });

// What Claude Code listed on 12 Nov: the family alias works, the versioned ids and the
// [1m] variants answer 404 model_not_found.
const models: ModelOption[] = [
  option('default', 'Default (recommended)'),
  option('fable', 'Fable 5.2'),
  option('claude-fable-5-2', 'Fable 5.2'),
  option('claude-fable-5-1[1m]', 'Fable 5.1'),
  option('opus', 'Opus 5.5'),
  option('claude-opus-5-5[1m]', 'Opus 5.5'),
];

test('a Claude id tells its family: the alias the provider serves', () => {
  assert.equal(modelAlias('fable'), 'fable');
  assert.equal(modelAlias('opus'), 'opus');
  assert.equal(modelAlias('claude-fable-5-2'), 'fable');
  assert.equal(modelAlias('claude-fable-5-1[1m]'), 'fable');
  assert.equal(modelAlias('claude-opus-4-1-20250805'), 'opus');
  assert.equal(modelAlias('claude-haiku-4-5@20251001'), 'haiku');
  // Not a Claude family id: no alias to fall back to.
  assert.equal(modelAlias('claude-3-5-sonnet-20241022'), null);
  assert.equal(modelAlias('claude-opus'), 'opus');
});

test('an explicit variant becomes the alias of its family', () => {
  assert.equal(canonicalClaudeModel('claude-fable-5-2', models), 'fable');
  assert.equal(canonicalClaudeModel('claude-fable-5-1[1m]', models), 'fable');
  assert.equal(canonicalClaudeModel('claude-opus-5-5[1m]', models), 'opus');
  // An alias stays as it is.
  assert.equal(canonicalClaudeModel('fable', models), 'fable');
  assert.equal(canonicalClaudeModel('opus', models), 'opus');
  assert.equal(canonicalClaudeModel('default', models), 'default');
});

test('no alias is invented when the catalog never listed it', () => {
  assert.equal(canonicalClaudeModel('claude-mystery-9-9', models), 'claude-mystery-9-9');
  // Only an alias the catalog never listed: left alone, the provider decides.
  assert.equal(canonicalClaudeModel('sonnet', []), 'sonnet');
  // The catalog knows the family only through a pinned variant: no alias is made up for it.
  const pinned = [option('claude-sonnet-4-5-20250929', 'Sonnet 4.5')];
  assert.equal(canonicalClaudeModel('claude-sonnet-4-5-20250929', pinned), 'claude-sonnet-4-5-20250929');
  // A pinned id the catalog does not list stays, even when the family's alias is there: it may be a
  // model that works, and swapping it would change model and cost behind the user's back.
  assert.equal(canonicalClaudeModel('claude-opus-4-1-20250805', models), 'claude-opus-4-1-20250805');
});

// The catalog on this machine on 12 Nov: Fable reaches Battuta only as the `[1m]`
// variant, and that is what answers 404; the alias is not in the list.
const onlyVariant: ModelOption[] = [
  option('default', 'Default (recommended)'),
  option('opus', 'Opus 5.5'),
  option('claude-fable-5-1[1m]', 'Fable 5.1'),
  option('sonnet', 'Sonnet 4.5'),
  option('haiku', 'Haiku 4.5'),
];

test('a family that serves the alias alone is swapped even when the catalog omits it', () => {
  assert.equal(canonicalClaudeModel('claude-fable-5-1[1m]', onlyVariant), 'fable');
  assert.equal(canonicalRef('claude/claude-fable-5-1[1m]', onlyVariant), 'claude/fable');
  // The alias, when it does come, stays; and with no catalog at all (a cold start) nothing moves.
  assert.equal(canonicalClaudeModel('fable', onlyVariant), 'fable');
  assert.equal(canonicalClaudeModel('claude-fable-5-1[1m]', []), 'claude-fable-5-1[1m]');
  // A family outside the table keeps the conservative rule: no alias is invented for it.
  const opusOnly = [option('claude-opus-5-5[1m]', 'Opus 5.5')];
  assert.equal(canonicalClaudeModel('claude-opus-5-5[1m]', opusOnly), 'claude-opus-5-5[1m]');
  // A dated id is another model: never swapped for the alias.
  const dated = [...onlyVariant, option('claude-fable-5-1-20251001', 'Fable 5.1 dated')];
  assert.equal(canonicalClaudeModel('claude-fable-5-1-20251001', dated), 'claude-fable-5-1-20251001');
  // A variant the catalog never offered is left alone.
  assert.equal(canonicalClaudeModel('claude-fable-9-9', onlyVariant), 'claude-fable-9-9');
});

test('a whole reference only rewrites Claude’s model part', () => {
  assert.equal(canonicalRef('claude/claude-fable-5-2', models), 'claude/fable');
  assert.equal(canonicalRef('claude/claude-sonnet-4-5-20250929', [option('claude-sonnet-4-5-20250929', 'Sonnet 4.5')]), 'claude/claude-sonnet-4-5-20250929');
  assert.equal(canonicalRef('ollama-cloud/glm-5.3', models), 'ollama-cloud/glm-5.3');
});

test('older Claude ids and anything that is not a family id stay as they are', () => {
  assert.equal(canonicalClaudeModel('claude-3-5-sonnet-20241022', models), 'claude-3-5-sonnet-20241022');
  assert.equal(canonicalClaudeModel('some-custom-thing', models), 'some-custom-thing');
});
