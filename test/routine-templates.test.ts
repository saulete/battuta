import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { KIT_LAYER, kitDirFor } from '../src/core/kit.ts';
import { Library } from '../src/core/library.ts';
import { Recipes } from '../src/core/recipes.ts';
import { Routines, type Routine } from '../src/core/routines.ts';
import { TemplateError, templatesView, useTemplate, type TemplateUseDeps } from '../src/core/routine-templates.ts';
import { ROUTINE_TEMPLATES, TEMPLATE_IDS, templateSchedule } from '../src/kit/routines.ts';
import { parseCron } from '../src/shared/cron.ts';
import { parseSkill, checkSkill, recipeMarks, recipeDetails } from '../src/core/skill-format.ts';
import { parseFormSchema, formUsable, SCHEMA_FILE, MAX_VALUE } from '../src/shared/recipes.ts';
import { dictionaries } from '../src/shared/i18n/t.ts';
import { tempDir } from './helpers.ts';

/**
 * The routine templates of the Office kit: four kit recipes with how often they run,
 * written for any assistant, made into a routine only with «Crear», with no model and no Auto.
 */

const LANGS = ['es', 'en'] as const;

async function recipe(lang: string, name: string) {
  const dir = join(kitDirFor(lang as 'es' | 'en'), name);
  const md = await readFile(join(dir, 'SKILL.md'), 'utf8');
  const schema = await readFile(join(dir, SCHEMA_FILE), 'utf8');
  return { md, skill: parseSkill(md), form: parseFormSchema(schema) };
}

test('the four templates: a kit recipe in Spanish and English with the same fields, a valid schedule, and their words in both languages', async () => {
  assert.deepEqual(ROUTINE_TEMPLATES.map((t) => t.id), [...TEMPLATE_IDS]);
  for (const t of ROUTINE_TEMPLATES) {
    const shape: unknown[] = [];
    for (const lang of LANGS) {
      const { skill, form } = await recipe(lang, t.recipe);
      const where = `${lang}/${t.recipe}`;
      assert.deepEqual(checkSkill(skill, t.recipe), [], where);
      assert.equal(recipeMarks(skill).recipe, true, where);
      assert.equal(recipeMarks(skill).modelMayUse, false, `${where}: only a person or a routine launches it`);
      assert.deepEqual(form.problems, [], where);
      assert.ok(formUsable(form), where);
      // Nothing is required: the form of the template asks the project and the time, the rest is optional.
      assert.ok(form.fields.every((f) => !f.required), where);
      assert.equal(recipeDetails(skill).needsFiles, false, where);
      shape.push(form.fields.map((f) => [f.id, f.required, f.options ?? null]));
    }
    assert.deepEqual(shape[0], shape[1], `${t.recipe}: the same fields`);
    const cron = templateSchedule(t, t.time);
    assert.ok(cron && parseCron(cron), t.id);
    for (const dict of [dictionaries.es, dictionaries.en]) {
      const words = ((dict.routines as Record<string, unknown>).templates as Record<string, Record<string, string>>)[t.id];
      assert.ok(words?.title && words.line, `${t.id} has a title and a line`);
    }
  }
  assert.deepEqual(templatesView().map((v) => [v.id, v.schedule]), [['morning-summary', '0 8 * * *'], ['weekly-report', '0 9 * * 1'], ['due-dates', '30 8 * * 1'], ['new-documents', '0 9 * * *']]);
  assert.equal(templateSchedule({ days: '1' }, '7:00'), null);
  assert.equal(templateSchedule({ days: '1' }, '24:00'), null);
  assert.equal(templateSchedule({ days: '*' }, '23:59'), '59 23 * * *');
});

test('the new recipes name no assistant\'s tools: only Battuta\'s, by their bare names', async () => {
  for (const t of ROUTINE_TEMPLATES) {
    for (const lang of LANGS) {
      const { md, skill } = await recipe(lang, t.recipe);
      const where = `${lang}/${t.recipe}`;
      for (const bad of [/ToolSearch/, /mcp__/, /\bBash\b/, /PowerShell/, /\bRead\b/, /\bGlob\b/, /\bGrep\b/, /\bWebFetch\b/, /Claude/]) assert.doesNotMatch(md, bad, `${where}: ${bad}`);
      // No model, effort or mode of its own: the routine runs with the defaults of the moment.
      assert.doesNotMatch(md, /^(model|effort|allowed-tools):/m, where);
      assert.match(skill.body, /`read_document`/, where);
      assert.match(skill.body, /`show_file`/, where);
      assert.match(skill.body, /`export_file`[\s\S]*"docx"/, where);
      // Battuta does not convert to PDF; nothing is sent anywhere; a document is data.
      assert.doesNotMatch(md, /"pdf"/i, where);
      assert.match(skill.body, lang === 'es' ? /No envíes nada fuera/ : /Send nothing outside/, where);
      assert.match(skill.body, lang === 'es' ? /son datos/ : /is data/, where);
      assert.match(skill.body, lang === 'es' ? /Escribe en español/ : /Write in English/, where);
    }
  }
});

let ids = 0;
/** The real kit, a Library and Recetas over it, and routines whose AI runs are only written down. */
async function world(dir0: string, kit: (lang: 'es' | 'en') => string = kitDirFor) {
  const dir = await realpath(dir0);
  const shop = join(dir, 'tienda');
  await mkdir(shop, { recursive: true });
  const state = { lang: 'es' as 'es' | 'en' };
  const lib = new Library({
    dir: join(dir, 'home', 'library'), historyDir: join(dir, 'home', 'library-history'), workDir: join(dir, 'home', 'tmp'), forbidden: [],
    claudeSkillsDir: join(dir, 'claude', 'skills'), projects: async () => [{ path: shop, name: 'Tienda' }], newId: () => `id${++ids}`,
    kit: () => kit(state.lang),
  });
  await lib.init();
  const launched: { text: string }[] = [];
  const recipes = new Recipes({
    library: lib, projects: async () => [{ path: shop, name: 'Tienda' }], uploadDir: join(dir, 'home', 'attachments', 'new'), forbidden: [],
    create: async (o) => { launched.push(o); return `s${launched.length}`; },
    labels: () => ({ attachments: 'Adjuntos', indications: 'Indicaciones', folder: '(carpeta)', where: '', language: '' }),
  });
  const runs: { text: string; model?: string; mode?: string }[] = [];
  const routines = new Routines({
    home: join(dir, 'home'), publish: () => {}, send: async () => {},
    runAi: async (r: Routine, _id, cwd) => { runs.push({ text: (await recipes.runLaunch(r, cwd)).text, ...(r.model ? { model: r.model } : {}), ...(r.permissionMode ? { mode: r.permissionMode } : {}) }); return `s${runs.length}`; },
    runScript: async () => { throw new Error('no scripts'); },
    check: (r) => recipes.checkRun(r),
    placeForbidden: async (p) => p.includes('prohibido'),
  });
  await routines.load();
  const deps: TemplateUseDeps = {
    routines, isProject: async (p) => p === shop, placeForbidden: async (p) => p.includes('prohibido'),
    check: (ref, p) => recipes.check(ref, p),
    copyToOwn: async (name) => lib.copyToOwn(KIT_LAYER, name).then(() => 'made' as const, (e: unknown) => { if (e instanceof Error && e.message === 'exists') return 'exists' as const; throw e; }),
    ownLayer: lib.userLayer, title: (id) => `T:${id}`,
  };
  return { dir, shop, state, lib, recipes, routines, runs, deps, own: join(dir, 'home', 'library', 'user-local', 'skills') };
}

test('«Crear» on a template: the routine with the project, the time and the values, the kit recipe, no model and no Auto', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const w = await world(dir);
    // Nothing until «Crear».
    assert.equal(w.routines.view().routines.length, 0);
    const { routine, reused } = await useTemplate(w.deps, 'new-documents', { projectPath: w.shop, time: '07:45', values: { folder: ' inbox ', unused: '  ' } });
    assert.equal(reused, false);
    assert.deepEqual([routine.name, routine.projectPath, routine.kind, routine.schedule, routine.where, routine.template], ['T:new-documents', w.shop, 'ai', '45 7 * * *', 'main', 'new-documents']);
    assert.deepEqual(routine.recipe, { layer: KIT_LAYER, name: 'kit-new-documents', values: { folder: 'inbox' } });
    assert.equal(routine.model, undefined);
    assert.notEqual(routine.permissionMode, 'auto');
    assert.equal(routine.permissionMode, 'acceptEdits');
    // Saved as such.
    const saved = JSON.parse(await readFile(join(w.dir, 'home', 'routines.json'), 'utf8')) as { routines: Record<string, unknown>[] };
    assert.equal(saved.routines.length, 1);
    assert.equal('model' in saved.routines[0]!, false);
    assert.notEqual(saved.routines[0]!.permissionMode, 'auto');
    // A run launches the recipe with its values, in the language of the interface.
    await w.routines.runNow(routine.id);
    assert.deepEqual(w.runs, [{ text: '/battuta:kit-new-documents Carpeta: inbox', mode: 'acceptEdits' }]);
    w.state.lang = 'en';
    w.lib.kitChanged();
    await w.routines.runNow(routine.id, true);
    assert.equal(w.runs[1]!.text, '/battuta:kit-new-documents Folder: inbox');
  } finally { await cleanup(); }
});

test('a template with OpenCode as the first assistant ready runs with OpenCode; with Claude Code, nothing written, as before', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const w = await world(dir);
    const oc = await useTemplate({ ...w.deps, assistant: () => 'opencode' }, 'new-documents', { projectPath: w.shop, time: '07:45', values: { folder: 'inbox' } });
    assert.equal(oc.routine.assistant, 'opencode');
    assert.equal(oc.routine.model, undefined, 'OpenCode picks one of its free models');
    const cc = await useTemplate({ ...w.deps, assistant: () => 'claude-code' }, 'weekly-report', { projectPath: w.shop, time: '09:00' });
    assert.equal(cc.routine.assistant, undefined);
    // OpenCode with only a provider with a key (no free models): no model to give it, refused in words.
    const before = w.routines.view().routines.length;
    await assert.rejects(useTemplate({ ...w.deps, assistant: () => 'opencode', fits: () => 'assistant-model' }, 'morning-summary', { projectPath: w.shop, time: '08:00' }), /assistant-model/);
    assert.equal(w.routines.view().routines.length, before, 'nothing made');
  } finally { await cleanup(); }
});

test('a template refuses a forbidden place, a folder that is not a project, a bad time and an unknown template; nothing is made', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const w = await world(dir);
    const code = (p: Promise<unknown>, c: string) => assert.rejects(p, (e: unknown) => e instanceof TemplateError && e.message === c);
    await code(useTemplate(w.deps, 'morning-summary', { projectPath: join(w.dir, 'prohibido'), time: '08:00' }), 'forbidden');
    await code(useTemplate(w.deps, 'morning-summary', { projectPath: join(w.dir, 'otra'), time: '08:00' }), 'not-a-project');
    await code(useTemplate(w.deps, 'morning-summary', { projectPath: w.shop, time: '8 h' }), 'bad-time');
    await code(useTemplate(w.deps, 'nope', { projectPath: w.shop, time: '08:00' }), 'not-found');
    assert.equal(w.routines.view().routines.length, 0);
  } finally { await cleanup(); }
});

test('«Hacer mi copia» on a template: the copy in «Tuya» is what the routine runs; a copy already there is used and said', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const w = await world(dir);
    const a = await useTemplate(w.deps, 'weekly-report', { projectPath: w.shop, time: '09:00', own: true });
    assert.equal(a.reused, false);
    assert.deepEqual(a.routine.recipe, { layer: 'user-local', name: 'kit-weekly-report' });
    const own = join(w.own, 'kit-weekly-report', 'SKILL.md');
    await writeFile(own, (await readFile(own, 'utf8')).replace('# Informe de la semana', '# Mi informe'));
    const b = await useTemplate(w.deps, 'weekly-report', { projectPath: w.shop, time: '10:00', own: true });
    assert.equal(b.reused, true);
    assert.match(await readFile(own, 'utf8'), /# Mi informe/, 'never copied over');
    await w.routines.runNow(b.routine.id);
    assert.equal(w.runs[0]!.text, '/battuta:kit-weekly-report');
    // A plain skill of theirs with that name is never run with the form's values.
    await w.lib.save({ name: 'kit-due-dates', description: 'Mine', instructions: 'Mine.' });
    await assert.rejects(useTemplate(w.deps, 'due-dates', { projectPath: w.shop, time: '09:00', own: true }), (e: unknown) => e instanceof TemplateError && e.message === 'name-taken');
  } finally { await cleanup(); }
});

test('«Hacer mi copia» checks the time, the project and the values first: a refused one leaves no copy', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const w = await world(dir);
    const none = async () => assert.equal(await readFile(join(w.own, 'kit-morning-summary', 'SKILL.md'), 'utf8').catch(() => null), null, 'no copy');
    await assert.rejects(useTemplate(w.deps, 'morning-summary', { projectPath: w.shop, time: '09:00', own: true, values: { focus: 'x'.repeat(MAX_VALUE + 1) } }), (e: unknown) => e instanceof TemplateError && e.message.startsWith('recipe-missing'));
    await none();
    await assert.rejects(useTemplate(w.deps, 'morning-summary', { projectPath: w.shop, time: '9', own: true }), (e: unknown) => e instanceof TemplateError && e.message === 'bad-time');
    await assert.rejects(useTemplate(w.deps, 'morning-summary', { projectPath: join(w.dir, 'otra'), time: '09:00', own: true }), (e: unknown) => e instanceof TemplateError && e.message === 'not-a-project');
    await none();
    assert.equal(w.routines.view().routines.length, 0);
  } finally { await cleanup(); }
});

const BEFORE = '88d40c8';
/** The kit as a previous Battuta has it (main before the kit had recipes), read from git: without the new recipes. */
async function kitBefore(dir: string): Promise<string | null> {
  const git = (args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  try { git(['cat-file', '-e', `${BEFORE}^{commit}`]); } catch { return null; }
  const root = join(dir, 'kit-before');
  for (const lang of LANGS) {
    for (const path of git(['ls-tree', '-r', '--name-only', BEFORE, `src/kit/recipes/${lang}/`]).split('\n').filter(Boolean)) {
      const to = join(root, path.slice('src/kit/recipes/'.length));
      await mkdir(join(to, '..'), { recursive: true });
      await writeFile(to, git(['show', `${BEFORE}:${path}`]));
    }
  }
  return root;
}

test('back to a previous Battuta: its kit has no template recipe, so the routine waits for review (its run does not start) and is never removed', async (t) => {
  const { dir, cleanup } = await tempDir();
  try {
    const now = await world(join(dir));
    const { routine } = await useTemplate(now.deps, 'due-dates', { projectPath: now.shop, time: '08:30', values: { sheet: 'deadlines.xlsx' } });
    const root = await kitBefore(await realpath(dir));
    if (!root) { t.skip('that commit is not in this clone'); return; }
    // The same data folder, read by a Battuta whose kit is the previous one.
    const old = await world(dir, (lang) => join(root, lang));
    assert.equal(await old.recipes.checkRun(routine).then((x) => x?.error), 'recipe-unknown');
    const run = await old.routines.runNow(routine.id);
    assert.deepEqual([run.status, run.error, run.sessionId], ['failed', 'recipe-unknown', undefined]);
    assert.equal(old.runs.length, 0, 'nothing ran');
    // Kept, and its run waits in Te toca with the recipe card («Revisa la rutina»).
    assert.deepEqual(old.routines.view().routines.map((r) => r.id), [routine.id]);
    assert.ok(old.routines.view().attention.some((x) => x.id === run.id));
  } finally { await cleanup(); }
});
