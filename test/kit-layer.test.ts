import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { Library } from '../src/core/library.ts';
import { Recipes, RecipeError } from '../src/core/recipes.ts';
import { KIT_LAYER } from '../src/core/kit.ts';
import type { Routine } from '../src/core/routines.ts';
import { tempDir } from './helpers.ts';

let ids = 0;
const md = (name: string, title: string, extra = '') => `---\nname: ${name}\ndescription: "${title}. Use when the user launches it from Recetas."\nmetadata:\n  battuta-kind: recipe\n  battuta-title: "${title}"\n${extra}---\n\n# ${title}\n\nDo it.\n`;
const schema = (label: string, labels: [string, string]) => JSON.stringify({
  type: 'object',
  properties: { length: { type: 'string', title: label, oneOf: [{ const: 'brief', title: labels[0] }, { const: 'detailed', title: labels[1] }] } },
  required: ['length'],
});

/** A kit of one recipe in two languages, a Library and Recetas over it, with the language and Recetas switchable. */
async function setup(dir0: string) {
  const dir = await realpath(dir0);
  const kit = join(dir, 'kit');
  for (const [lang, title, label, labels] of [['es', 'Resumir un documento', 'Extensión', ['Breve', 'Detallado']], ['en', 'Summarize a document', 'Length', ['Brief', 'Detailed']]] as const) {
    await mkdir(join(kit, lang, 'kit-summarize-document'), { recursive: true });
    await writeFile(join(kit, lang, 'kit-summarize-document', 'SKILL.md'), md('kit-summarize-document', title));
    await writeFile(join(kit, lang, 'kit-summarize-document', 'inputs.schema.json'), schema(label, [...labels]));
  }
  const shop = join(dir, 'shop');
  await mkdir(shop, { recursive: true });
  const state = { lang: 'es' as 'es' | 'en', on: true };
  const lib = new Library({
    dir: join(dir, 'home', 'library'), historyDir: join(dir, 'home', 'library-history'), workDir: join(dir, 'home', 'tmp'), forbidden: [],
    claudeSkillsDir: join(dir, 'claude', 'skills'), projects: async () => [{ path: shop, name: 'Tienda' }], newId: () => `id${++ids}`,
    kit: () => (state.on ? join(kit, state.lang) : null),
  });
  await lib.init();
  const created: { text: string }[] = [];
  const recipes = new Recipes({
    library: lib, projects: async () => [{ path: shop, name: 'Tienda' }], uploadDir: join(dir, 'home', 'attachments', 'new'), forbidden: [],
    create: async (o) => { created.push(o); return `s${created.length}`; },
    labels: () => ({ attachments: 'Adjuntos', indications: 'Indicaciones', folder: '(carpeta)', where: '', language: '' }),
  });
  return { dir, kit, shop, state, lib, recipes, created, own: join(dir, 'home', 'library', 'user-local', 'skills') };
}

const routine = (shop: string, values: Record<string, string>): Routine => ({ id: 'r', name: 'r', projectPath: shop, kind: 'ai', schedule: '0 9 * * *', missed: 'once', notify: 'problems', paused: false, createdAt: 0, lastCheck: 0, rev: 0, recipe: { layer: KIT_LAYER, name: 'kit-summarize-document', values } });

test('the kit: a read-only layer in the language of the interface, in Recetas, in the sessions\' package, gone with Recetas off', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await setup(dir);
    const v = await s.lib.view();
    const layer = v.layers.find((l) => l.id === KIT_LAYER)!;
    assert.deepEqual([layer.kind, layer.writable, layer.pieces.map((p) => [p.name, p.title, p.invocation, p.recipe])], ['builtin', false, [['kit-summarize-document', 'Resumir un documento', '/battuta:kit-summarize-document', true]]]);
    const list = (await s.recipes.list()).recipes;
    const r = list.find((x) => x.layer === KIT_LAYER)!;
    assert.deepEqual([r.layerKind, r.title, r.canLaunch, r.writable, r.replaced, r.fields[0]!.optionLabels], ['builtin', 'Resumir un documento', true, false, undefined, ['Breve', 'Detallado']]);
    assert.deepEqual((await s.lib.packageSource()).map((w) => [w.name, w.layer]), [['kit-summarize-document', KIT_LAYER]]);
    assert.match((await s.lib.pieceText(KIT_LAYER, 'skill', 'kit-summarize-document'))!, /# Resumir un documento/);

    // The language changes: the kit follows, and the sessions' packages are made again.
    let changed = 0;
    s.lib.onChange((w) => { if (w === 'pieces') changed++; });
    s.state.lang = 'en';
    s.lib.kitChanged();
    assert.equal(changed, 1);
    assert.equal((await s.recipes.list()).recipes.find((x) => x.layer === KIT_LAYER)!.title, 'Summarize a document');
    assert.match((await s.lib.pieceText(KIT_LAYER, 'skill', 'kit-summarize-document'))!, /# Summarize a document/);

    // Recetas off: no layer, nothing in the package.
    s.state.on = false;
    s.lib.kitChanged();
    assert.equal((await s.lib.view()).layers.some((l) => l.id === KIT_LAYER), false);
    assert.equal((await s.recipes.list()).recipes.some((x) => x.layer === KIT_LAYER), false);
    assert.deepEqual(await s.lib.packageSource(), []);
  } finally { await cleanup(); }
});

test('the kit is never written: no save, removal, switch or change through it', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await setup(dir);
    const before = await readFile(join(s.kit, 'es', 'kit-summarize-document', 'SKILL.md'), 'utf8');
    await assert.rejects(s.lib.setModelMayUse('kit-summarize-document', true));
    await assert.rejects(s.lib.remove('skill', 'kit-summarize-document'));
    await assert.rejects(s.lib.setEnabled('skill', 'kit-summarize-document', false));
    assert.equal(await readFile(join(s.kit, 'es', 'kit-summarize-document', 'SKILL.md'), 'utf8'), before);
  } finally { await cleanup(); }
});

test('«Hacer mi copia»: the kit\'s recipe in «Tuya», in the language of now, editable; it then wins and the kit says «Usas tu copia»', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await setup(dir);
    await s.lib.copyToOwn(KIT_LAYER, 'kit-summarize-document');
    assert.match(await readFile(join(s.own, 'kit-summarize-document', 'SKILL.md'), 'utf8'), /Resumir un documento/);
    assert.ok(await readFile(join(s.own, 'kit-summarize-document', 'inputs.schema.json'), 'utf8'));
    await assert.rejects(s.lib.copyToOwn(KIT_LAYER, 'kit-summarize-document'), /exists/);
    const list = (await s.recipes.list()).recipes;
    const kit = list.find((x) => x.layer === KIT_LAYER)!;
    const mine = list.find((x) => x.layer === 'user-local')!;
    assert.deepEqual([kit.replaced, kit.canLaunch], ['copy', false]);
    assert.deepEqual([mine.canLaunch, mine.writable, mine.title], [true, true, 'Resumir un documento']);
    assert.deepEqual((await s.lib.packageSource()).map((w) => [w.name, w.layer]), [['kit-summarize-document', 'user-local']]);
    // A change through propose_recipe works on the copy, never on the kit.
    const p = await s.lib.propose('x', { name: 'kit-summarize-document', description: 'Mine', instructions: 'Mine.', title: 'Mío', fields: [{ id: 'length', title: 'Extensión', options: [{ value: 'brief', label: 'Corto' }, { value: 'detailed', label: 'Largo' }] }] }, 'recipe');
    assert.ok(typeof p !== 'string' && p.draft.replaces);
    // The copy stays in Spanish when the interface goes to English: it is the person's.
    s.state.lang = 'en';
    s.lib.kitChanged();
    assert.equal((await s.recipes.list()).recipes.find((x) => x.layer === 'user-local')!.title, 'Resumir un documento');
  } finally { await cleanup(); }
});

test('a plain skill of «Tuya» with the kit\'s name: the kit stays listed with its own warning, never «Usas tu copia», and is never copied over it', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await setup(dir);
    await s.lib.save({ name: 'kit-summarize-document', description: 'My own skill', instructions: 'Mine.' });
    const list = (await s.recipes.list()).recipes;
    const kit = list.find((x) => x.layer === KIT_LAYER)!;
    assert.deepEqual([kit.replaced, kit.canLaunch], ['taken', false]);
    assert.equal(list.some((x) => x.layer === 'user-local'), false, 'a plain skill is not a recipe');
    // The person's skill keeps working: it is the one in the package.
    assert.deepEqual((await s.lib.packageSource()).map((w) => [w.name, w.layer]), [['kit-summarize-document', 'user-local']]);
    await assert.rejects(s.lib.copyToOwn(KIT_LAYER, 'kit-summarize-document'), /exists/);
    assert.match(await readFile(join(s.own, 'kit-summarize-document', 'SKILL.md'), 'utf8'), /Mine\./);
    // A routine on the kit's recipe waits for review, never runs the other skill with form values.
    assert.deepEqual(await s.recipes.checkRun(routine(s.shop, { length: 'brief' })), { error: 'recipe-name-taken' });
    await assert.rejects(s.recipes.launch({ layer: KIT_LAYER, name: 'kit-summarize-document', projectPath: s.shop, permissionMode: 'default', values: { length: 'brief' } }), (e: unknown) => e instanceof RecipeError && e.message === 'cannot-launch');
  } finally { await cleanup(); }
});

test('a routine on a kit recipe keeps working when the language changes, and runs the person\'s copy once there is one', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await setup(dir);
    const r = routine(s.shop, { length: 'brief' });
    assert.equal(await s.recipes.checkRun(r), null);
    assert.equal(await s.recipes.runText(r, s.shop), '/battuta:kit-summarize-document Extensión: Breve');
    s.state.lang = 'en';
    s.lib.kitChanged();
    assert.equal(await s.recipes.checkRun(r), null, 'the value is stable');
    assert.equal(await s.recipes.runText(r, s.shop), '/battuta:kit-summarize-document Length: Brief', 'the label is the recipe\'s own');
    // A value the list no longer has: the run waits for review, it never takes another.
    assert.deepEqual(await s.recipes.checkRun(routine(s.shop, { length: 'Breve' })), { error: 'recipe-missing', missing: ['Length'] });
    // A copy made in English, used with the interface in Spanish: the copy's own labels.
    await s.lib.copyToOwn(KIT_LAYER, 'kit-summarize-document');
    s.state.lang = 'es';
    s.lib.kitChanged();
    assert.equal(await s.recipes.checkRun(r), null);
    assert.equal(await s.recipes.runText(r, s.shop), '/battuta:kit-summarize-document Length: Brief');
  } finally { await cleanup(); }
});

test('a copy of a kit recipe changed through propose_recipe keeps its optional fields optional', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await setup(dir);
    // The kit's form here: one required list; add an optional field to the copy by hand-written schema.
    await s.lib.copyToOwn(KIT_LAYER, 'kit-summarize-document');
    const said = await s.lib.forSession('kit-summarize-document');
    const form = JSON.parse(said.slice(said.indexOf('{"title"'))) as { fields: { id: string; required?: boolean }[] };
    const p = await s.lib.propose('x', { name: 'kit-summarize-document', description: 'Mine', instructions: 'Mine.', fields: [...form.fields, { id: 'focus', title: 'En qué fijarte', required: false }] }, 'recipe');
    assert.ok(typeof p !== 'string');
    await s.lib.accept(p.id);
    const fields = (await s.lib.recipeForm('user-local', 'kit-summarize-document'))!.fields;
    assert.deepEqual(fields.map((f) => [f.id, f.required]), [['length', true], ['focus', false]]);
    // read_skill says which ones are optional.
    assert.match(await s.lib.forSession('kit-summarize-document'), /"id":"focus"[^}]*"required":false/);
  } finally { await cleanup(); }
});

test('a copy or a plain skill turned off does not take the kit recipe\'s place', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await setup(dir);
    await s.lib.copyToOwn(KIT_LAYER, 'kit-summarize-document');
    await s.lib.setEnabled('skill', 'kit-summarize-document', false);
    const kit = (await s.recipes.list()).recipes.find((x) => x.layer === KIT_LAYER)!;
    assert.deepEqual([kit.replaced, kit.canLaunch], [undefined, true]);
    assert.deepEqual((await s.lib.packageSource()).map((w) => w.layer), [KIT_LAYER]);
  } finally { await cleanup(); }
});

test('a routine or a session that names a kit recipe without its layer finds it; propose_recipe never takes a kit name from scratch', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = await setup(dir);
    const r: Routine = { ...routine(s.shop, { length: 'brief' }), recipe: { name: 'kit-summarize-document', values: { length: 'brief' } } };
    assert.equal(await s.recipes.checkRun(r), null);
    assert.match(await s.lib.forSession(), /Included in Battuta[\s\S]*kit-summarize-document/);
    assert.equal(await s.lib.propose('x', { name: 'kit-summarize-document', description: 'Mine', instructions: 'Mine.' }, 'recipe'), 'kit-name');
    assert.equal(await s.lib.propose('x', { name: 'kit-summarize-document', description: 'Mine', instructions: 'Mine.' }), 'kit-name');
  } finally { await cleanup(); }
});
