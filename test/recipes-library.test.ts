import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, readdir, access, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { Library } from '../src/core/library.ts';
import { recipeTools } from '../src/core/library-tools.ts';
import { parseSkill, metadataOf, forClaudeCode } from '../src/core/skill-format.ts';
import { tempDir } from './helpers.ts';

const exists = (p: string) => access(p).then(() => true, () => false);
const skill = (name: string, description: string, extra = '') => `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\nDo ${name}.\n`;
let ids = 0;

async function setup(dir: string) {
  const project = join(dir, 'shop');
  await mkdir(join(project, '.claude', 'skills', 'deploy'), { recursive: true });
  // A skill only the user launches: Recetas shows it as a hint.
  await writeFile(join(project, '.claude', 'skills', 'deploy', 'SKILL.md'), skill('deploy', 'Deploys the shop', 'disable-model-invocation: true\n'));
  const claudeSkills = join(dir, 'claude', 'skills');
  await mkdir(claudeSkills, { recursive: true });
  await writeFile(join(dir, 'claude', 'settings.json'), '{"secret": true}');
  const lib = new Library({
    dir: join(dir, 'home', 'library'), historyDir: join(dir, 'home', 'library-history'), workDir: join(dir, 'home', 'tmp', 'library'), forbidden: [join(dir, 'claude', 'settings.json'), join(dir, 'secrets'), join(dir, 'home', 'token')],
    claudeSkillsDir: claudeSkills, projects: async () => [{ path: project, name: 'Tienda' }], newId: () => `id${++ids}`,
  });
  await lib.init();
  return { lib, project, claudeSkills, own: join(dir, 'home', 'library', 'user-local', 'skills') };
}

const RECIPE = {
  name: 'revisar-contrato', title: 'Revisar un contrato', description: 'Reviews a contract. Use when the user launches it from Recetas.',
  instructions: '# Revisar\n\nUse the values after the command.',
  fields: [{ id: 'cliente', title: 'Cliente' }, { id: 'tipo', title: 'Tipo de contrato', options: ['Arrendamiento', 'Servicios'] }],
  needsFiles: true,
};

test('propose_recipe checks the standard\'s name and description and the form; nothing is written until saved', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib, own } = await setup(dir);
    const noted: unknown[] = [];
    const [tool] = recipeTools(lib, 's1', (_id, input) => noted.push(input));
    assert.equal(tool!.name, 'propose_recipe');
    const call = (args: Record<string, unknown>) => tool!.run(args);
    const err = async (args: Record<string, unknown>) => { const r = await call(args); assert.ok(typeof r !== 'string' && r.isError, JSON.stringify(args)); return (r as { text: string }).text; };
    // The standard's name: lower case, digits and single hyphens, at most 64; a path never.
    for (const name of ['../x', 'Bad', 'a--b', '-a', 'x'.repeat(65), 'skills/x']) assert.match(await err({ ...RECIPE, name }), /`name`/);
    assert.match(await err({ ...RECIPE, description: ' ' }), /`description` is empty/);
    assert.match(await err({ ...RECIPE, description: 'x'.repeat(1025) }), /over 1024/);
    assert.match(await err({ ...RECIPE, fields: [{ id: '1', title: 'x' }] }), /field `id`/);
    assert.match(await err({ ...RECIPE, fields: [{ id: 'a', title: 'x' }, { id: 'a', title: 'y' }] }), /same `id`/);
    assert.match(await err({ ...RECIPE, fields: [{ id: 'a', title: 'x', options: [] }] }), /options/);
    assert.match(await err({ ...RECIPE, fields: 'nope' }), /not valid/);
    assert.equal(noted.length, 0);
    const ok = await call(RECIPE);
    assert.equal(typeof ok, 'string');
    assert.equal(noted.length, 1);
    const v = await lib.view();
    assert.equal(v.proposals.length, 1);
    assert.deepEqual(v.proposals[0]!.draft.recipe, { title: 'Revisar un contrato', fields: RECIPE.fields, needsFiles: true, modelMayUse: false });
    assert.deepEqual(await readdir(own), [], 'nothing written yet');
  } finally { await cleanup(); }
});

test('a saved recipe: standard SKILL.md marked in metadata, its form as JSON Schema beside it, read back as the form', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib, own } = await setup(dir);
    const p = await lib.propose('s1', RECIPE, 'recipe');
    assert.ok(typeof p !== 'string');
    await lib.accept(p.id);
    const md = await readFile(join(own, 'revisar-contrato', 'SKILL.md'), 'utf8');
    const parsed = parseSkill(md);
    assert.deepEqual(metadataOf(parsed), { 'battuta-kind': 'recipe', 'battuta-attachments': 'required', 'battuta-title': 'Revisar un contrato' });
    assert.equal(parsed.front['disable-model-invocation'], undefined, 'the stored file stays standard');
    assert.match(forClaudeCode(md), /disable-model-invocation: true/, 'the bridge adds Claude Code\'s own marker');
    const schema = JSON.parse(await readFile(join(own, 'revisar-contrato', 'inputs.schema.json'), 'utf8'));
    assert.deepEqual(schema.required, ['cliente', 'tipo']);
    assert.deepEqual(schema.properties.tipo, { type: 'string', title: 'Tipo de contrato', enum: ['Arrendamiento', 'Servicios'] });
    const form = await lib.recipeForm('user-local', 'revisar-contrato');
    assert.deepEqual(form, { fields: [{ id: 'cliente', title: 'Cliente', required: true }, { id: 'tipo', title: 'Tipo de contrato', required: true, options: ['Arrendamiento', 'Servicios'] }], needsFiles: true, problems: [] });
    const piece = (await lib.view()).layers[0]!.pieces[0]!;
    assert.deepEqual([piece.recipe, piece.modelMayUse, piece.title, piece.needsFiles], [true, false, 'Revisar un contrato', true]);
    // read_skill hands a session the form too, so a change starts from it.
    assert.match(await lib.forSession('revisar-contrato'), /recipe \(change it with propose_recipe\)[\s\S]*"cliente"/);

    // A change without fields: the form goes; the old version is copied first.
    const c = await lib.propose('s1', { ...RECIPE, fields: [], needsFiles: false, modelMayUse: true }, 'recipe');
    assert.ok(typeof c !== 'string' && c.draft.replaces);
    // The card gets the form as it is now, to show what goes.
    assert.deepEqual(c.draft.before?.recipe, { title: 'Revisar un contrato', needsFiles: true, fields: RECIPE.fields });
    await lib.accept(c.id);
    assert.equal(await exists(join(own, 'revisar-contrato', 'inputs.schema.json')), false);
    assert.deepEqual(metadataOf(parseSkill(await readFile(join(own, 'revisar-contrato', 'SKILL.md'), 'utf8'))), { 'battuta-kind': 'recipe', 'battuta-model-invocation': 'allowed', 'battuta-title': 'Revisar un contrato' });
    const kept = await readdir(join(dir, 'home', 'library-history', 'user-local', 'skills', 'revisar-contrato'));
    assert.equal(kept.length, 1);
    assert.ok(await exists(join(dir, 'home', 'library-history', 'user-local', 'skills', 'revisar-contrato', kept[0]!, 'inputs.schema.json')));
    // The switch «Claude también puede usarla por su cuenta», written in place.
    await lib.setModelMayUse('revisar-contrato', false);
    assert.equal((await lib.view()).layers[0]!.pieces[0]!.modelMayUse, false);
    await assert.rejects(lib.setModelMayUse('nope', true), /not-found/);
  } finally { await cleanup(); }
});

test('the form is read safely: a linked inputs.schema.json is never followed; a hint skill of a project has its form too', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib, own, project } = await setup(dir);
    await lib.save({ name: 'informe', description: 'Weekly report', instructions: 'Write it.', recipe: { fields: [], needsFiles: false, modelMayUse: false } });
    await symlink(join(dir, 'claude', 'settings.json'), join(own, 'informe', 'inputs.schema.json'));
    assert.deepEqual(await lib.recipeForm('user-local', 'informe'), { fields: [], needsFiles: false, problems: ['schema-unreadable'] });
    const hint = (await lib.view()).layers.find((l) => l.kind === 'project')!.pieces[0]!;
    assert.deepEqual([hint.name, hint.recipe, hint.manualOnly], ['deploy', false, true]);
    assert.deepEqual(await lib.recipeForm(`project:${project}`, 'deploy'), { fields: [], needsFiles: false, problems: [] });
    // Only layers and skills the view lists.
    assert.equal(await lib.recipeForm(`project:${join(dir, 'other')}`, 'deploy'), null);
    assert.equal(await lib.recipeForm('user-local', '../claude'), null);
  } finally { await cleanup(); }
});

test('«Hacer mi copia»: a read-only layer\'s skill copied into «Tuya», never over one there nor through a link to a forbidden place', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib, own, project, claudeSkills } = await setup(dir);
    await lib.copyToOwn(`project:${project}`, 'deploy');
    const copied = await readFile(join(own, 'deploy', 'SKILL.md'), 'utf8');
    assert.match(copied, /Deploys the shop/);
    // A hint becomes a recipe of «Tuya», in the standard form: the bridge adds Claude Code's key.
    assert.doesNotMatch(copied, /disable-model-invocation/);
    assert.deepEqual(metadataOf(parseSkill(copied)), { 'battuta-kind': 'recipe' });
    const mine = (await lib.view()).layers[0]!.pieces.find((p) => p.name === 'deploy')!;
    assert.deepEqual([mine.recipe, mine.manualOnly], [true, undefined]);
    await assert.rejects(lib.copyToOwn(`project:${project}`, 'deploy'), /exists/);
    await assert.rejects(lib.copyToOwn('user-local', 'deploy'), /not-found/);
    await assert.rejects(lib.copyToOwn('claude-user', 'nope'), /not-found/);
    await assert.rejects(lib.copyToOwn(`project:${join(dir, 'other')}`, 'deploy'), /not-found/);
    // A skill folder in ~/.claude/skills linked to a forbidden place is refused.
    await mkdir(join(dir, 'secrets', 'keys'), { recursive: true });
    await writeFile(join(dir, 'secrets', 'keys', 'SKILL.md'), skill('keys', 'x'));
    await symlink(join(dir, 'secrets', 'keys'), join(claudeSkills, 'keys'), 'dir');
    await assert.rejects(lib.copyToOwn('claude-user', 'keys'), /unsafe/);
    assert.equal(await exists(join(own, 'keys')), false);
  } finally { await cleanup(); }
});

test('a recipe with stable values under labels: saved as oneOf, and read_skill gives value and label back so a change keeps them', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib, own } = await setup(dir);
    const tone = { id: 'tone', title: 'Tono', options: [{ value: 'formal', label: 'Formal' }, { value: 'friendly', label: 'Cercano' }] };
    const p = await lib.propose('s1', { ...RECIPE, fields: [tone] }, 'recipe');
    assert.ok(typeof p !== 'string');
    await lib.accept(p.id);
    const schema = JSON.parse(await readFile(join(own, 'revisar-contrato', 'inputs.schema.json'), 'utf8'));
    assert.deepEqual(schema.properties.tone.oneOf, [{ const: 'formal', title: 'Formal' }, { const: 'friendly', title: 'Cercano' }]);
    const form = await lib.recipeForm('user-local', 'revisar-contrato');
    assert.deepEqual(form?.fields[0], { id: 'tone', title: 'Tono', required: true, options: ['formal', 'friendly'], optionLabels: ['Formal', 'Cercano'] });
    assert.match(await lib.forSession('revisar-contrato'), /"options":\[\{"value":"formal","label":"Formal"\},\{"value":"friendly","label":"Cercano"\}\]/);
    // A change proposed with what read_skill gave: the values stay.
    const c = await lib.propose('s1', { ...RECIPE, fields: [{ ...tone, options: [{ value: 'formal', label: 'Formal' }, { value: 'friendly', label: 'Amable' }] }] }, 'recipe');
    assert.ok(typeof c !== 'string');
    assert.deepEqual(c.draft.before?.recipe?.fields, [tone]);
    await lib.accept(c.id);
    assert.deepEqual((await lib.recipeForm('user-local', 'revisar-contrato'))?.fields[0]?.options, ['formal', 'friendly']);
  } finally { await cleanup(); }
});
