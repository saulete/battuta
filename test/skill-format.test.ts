import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSkill, checkSkill, validSkillName, recipeMarks, recipeDetails, withMetadata, withoutKey, newSkillText, changeSkillText, forClaudeCode, text, metadataOf } from '../src/core/skill-format.ts';

const RECIPE = [
  '---',
  'name: review-contract',
  'description: "Reviews a contract: dates, amounts and clauses"',
  'license: Apache-2.0',
  'metadata:',
  '  battuta-kind: "recipe"',
  '  author: someone',
  'allowed-tools:',
  '  - Read',
  '  - Grep',
  '---',
  '',
  '# Review',
  'Read the contract and list what matters.',
  '',
].join('\n');

test('a SKILL.md: name, description, metadata and lists of the front matter; the body after it', () => {
  const p = parseSkill(RECIPE);
  assert.equal(text(p.front.name), 'review-contract');
  assert.equal(text(p.front.description), 'Reviews a contract: dates, amounts and clauses');
  assert.deepEqual(metadataOf(p), { 'battuta-kind': 'recipe', author: 'someone' });
  assert.deepEqual(p.front['allowed-tools'], ['Read', 'Grep']);
  assert.match(p.body, /^\n# Review\nRead the contract/);
  assert.deepEqual(p.problems, []);
  assert.deepEqual(checkSkill(p, 'review-contract'), []);
});

test('block scalars, single quotes and comments; Windows line ends', () => {
  const p = parseSkill("---\r\nname: notes # a comment\r\ndescription: >\r\n  Folded into\r\n  one line\r\nother: 'it''s'\r\nkeep: |\r\n  line one\r\n  line two\r\n---\r\nbody\r\n");
  assert.equal(text(p.front.name), 'notes');
  assert.equal(text(p.front.description), 'Folded into one line');
  assert.equal(text(p.front.other), "it's");
  assert.equal(text(p.front.keep), 'line one\nline two');
  assert.equal(p.body, 'body\n');
});

test('what does not follow the standard is said, never guessed', () => {
  assert.deepEqual(parseSkill('# just markdown').problems, ['no-front-matter']);
  assert.deepEqual(checkSkill(parseSkill('---\ndescription: x\n---\n'), 'a'), ['no-name']);
  assert.deepEqual(checkSkill(parseSkill('---\nname: Bad Name\ndescription: x\n---\n'), 'bad'), ['bad-name']);
  assert.deepEqual(checkSkill(parseSkill('---\nname: one\ndescription: x\n---\n'), 'two'), ['name-not-folder']);
  assert.deepEqual(checkSkill(parseSkill('---\nname: one\n---\n'), 'one'), ['no-description']);
  assert.deepEqual(checkSkill(parseSkill(`---\nname: one\ndescription: ${'x'.repeat(1025)}\n---\n`), 'one'), ['long-description']);
  assert.ok(checkSkill(parseSkill('---\nname: one\ndescription: x\n  weird: [\n---\n'), 'one').includes('yaml-unread'));
  // A closing line that is not exactly «---» is not the end of the front matter.
  assert.equal(text(parseSkill('---\nname: a\n----\ndescription: b\n---\nbody').front.description), 'b');
});

test('skill names: lower case, digits and single hyphens, up to 64', () => {
  for (const ok of ['a', 'pdf', 'review-contract', 'modelo-303', 'x'.repeat(64)]) assert.equal(validSkillName(ok), true, ok);
  for (const bad of ['', 'A', 'two words', '-a', 'a-', 'a--b', 'gestoría', 'a_b', 'x'.repeat(65), '../x']) assert.equal(validSkillName(bad), false, bad);
});

test('recipes are marked in metadata (E2); the model may use them on its own only when allowed', () => {
  assert.deepEqual(recipeMarks(parseSkill(RECIPE)), { recipe: true, modelMayUse: false });
  assert.deepEqual(recipeMarks(parseSkill(RECIPE.replace('  author: someone', '  battuta-model-invocation: "allowed"'))), { recipe: true, modelMayUse: true });
  assert.deepEqual(recipeMarks(parseSkill('---\nname: a\ndescription: b\n---\n')), { recipe: false, modelMayUse: true });
});

test('Claude Code\'s bridge adds disable-model-invocation to a recipe only; the stored text stays standard', () => {
  const out = forClaudeCode(RECIPE);
  assert.match(out, /\ndisable-model-invocation: true\n---\n/);
  assert.equal(out.replace('disable-model-invocation: true\n', ''), RECIPE);
  const plain = '---\nname: a\ndescription: b\n---\nbody\n';
  assert.equal(forClaudeCode(plain), plain);
  // Already there (written by hand): replaced, not repeated.
  const twice = forClaudeCode(RECIPE.replace('license: Apache-2.0', 'disable-model-invocation: false'));
  assert.equal(twice.match(/disable-model-invocation/g)?.length, 1);
  assert.match(twice, /disable-model-invocation: true/);
});

test('a new skill is written in the standard form; a change keeps the rest of its front matter', () => {
  const t = newSkillText({ name: 'weekly-report', description: 'Writes the "weekly" report', instructions: '  Do it.\n' });
  assert.equal(t, '---\nname: weekly-report\ndescription: "Writes the \\"weekly\\" report"\n---\n\nDo it.\n');
  assert.equal(text(parseSkill(t).front.description), 'Writes the "weekly" report');
  const changed = changeSkillText(RECIPE, { description: 'New: line', instructions: 'New body' });
  const p = parseSkill(changed);
  assert.equal(text(p.front.description), 'New: line');
  assert.deepEqual(metadataOf(p), { 'battuta-kind': 'recipe', author: 'someone' });
  assert.equal(text(p.front.license), 'Apache-2.0');
  assert.equal(p.body.trim(), 'New body');
  // A multi-line description is replaced whole.
  const folded = changeSkillText('---\nname: a\ndescription: >\n  one\n  two\nlicense: MIT\n---\nx', { description: 'd', instructions: 'y' });
  assert.equal(folded, '---\nname: a\ndescription: "d"\nlicense: MIT\n---\n\ny\n');
});

test('a recipe\'s other marks: its title, files required, and a skill only the user launches (a hint for Recetas)', () => {
  const marked = parseSkill('---\nname: a\ndescription: b\nmetadata:\n  battuta-kind: "recipe"\n  battuta-title: "Revisar un contrato"\n  battuta-attachments: "required"\n---\n');
  assert.deepEqual(recipeDetails(marked), { title: 'Revisar un contrato', needsFiles: true, manualOnly: false });
  assert.deepEqual(recipeDetails(parseSkill('---\nname: a\ndescription: b\ndisable-model-invocation: true\n---\n')), { needsFiles: false, manualOnly: true });
  assert.deepEqual(recipeDetails(parseSkill('---\nname: a\ndescription: b\n---\n')), { needsFiles: false, manualOnly: false });
});

test('metadata marks are set and cleared in place; every other line of the front matter stays', () => {
  const plain = '---\nname: a\ndescription: "b"\nlicense: MIT\n---\n\nBody\n';
  const on = withMetadata(plain, { 'battuta-kind': 'recipe', 'battuta-title': 'Título "x"' });
  assert.equal(on, '---\nname: a\ndescription: "b"\nmetadata:\n  battuta-kind: "recipe"\n  battuta-title: "Título \\"x\\""\nlicense: MIT\n---\n\nBody\n');
  assert.deepEqual(metadataOf(parseSkill(on)), { 'battuta-kind': 'recipe', 'battuta-title': 'Título "x"' });
  // Others' metadata is kept; a null clears a mark; the last one gone takes the block with it.
  const mixed = withMetadata(RECIPE, { 'battuta-model-invocation': 'allowed' });
  assert.deepEqual(metadataOf(parseSkill(mixed)), { 'battuta-kind': 'recipe', author: 'someone', 'battuta-model-invocation': 'allowed' });
  assert.equal(text(parseSkill(mixed).front.license), 'Apache-2.0');
  assert.deepEqual(parseSkill(mixed).front['allowed-tools'], ['Read', 'Grep']);
  assert.deepEqual(metadataOf(parseSkill(withMetadata(mixed, { 'battuta-model-invocation': null }))), { 'battuta-kind': 'recipe', author: 'someone' });
  assert.equal(withMetadata(on, { 'battuta-kind': null, 'battuta-title': null }), plain);
  // Nothing to change: the text as it was.
  assert.equal(withMetadata(RECIPE, { 'battuta-kind': 'recipe' }), RECIPE);
});

test('one top-level key leaves the front matter, every other line kept', () => {
  const t = '---\nname: a\ndisable-model-invocation: true\ndescription: "b"\n---\n\nBody\n';
  assert.equal(withoutKey(t, 'disable-model-invocation'), '---\nname: a\ndescription: "b"\n---\n\nBody\n');
  assert.equal(withoutKey(t, 'nope'), t);
});
