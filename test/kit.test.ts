import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { KIT_ROOT, KIT_LAYER, kitDirFor } from '../src/core/kit.ts';
import { parseSkill, checkSkill, recipeMarks, recipeDetails, text, MAX_DESCRIPTION } from '../src/core/skill-format.ts';
import { parseFormSchema, formUsable, SCHEMA_FILE } from '../src/shared/recipes.ts';
import { Library } from '../src/core/library.ts';
import { Recipes } from '../src/core/recipes.ts';
import { writePackage } from '../src/core/library-bridge.ts';
import { tempDir } from './helpers.ts';
import { CLAUDE_TOOLS } from './assistant-boundary.ts';

const LANGS = ['es', 'en'] as const;
/** The eight of the first Office kit. */
const OFFICE = ['kit-meeting-minutes', 'kit-quote', 'kit-reply-email', 'kit-review-text', 'kit-summarize-document', 'kit-summarize-folder', 'kit-translate-document', 'kit-write-email'];
/** The routine templates' recipes: checked on their own in routine-templates.test.ts. */
const ROUTINE = ['kit-due-dates', 'kit-morning-summary', 'kit-new-documents', 'kit-weekly-report'];
const NAMES = [...OFFICE, ...ROUTINE].sort();
test('every kit recipe names no assistant\'s tools: only Battuta\'s, by their bare names', async () => {
  const banned: RegExp[] = [
    /ToolSearch/, /mcp__/, /\bbattuta_/, /\bBash\b/, /PowerShell/, /\bRead tool\b/i, /herramienta Read\b/i, /herramienta de lectura/i, /Claude/,
    // The assistants' own tools, named as tools: Claude Code's (the boundary test's list) and OpenCode's.
    new RegExp(`\`(${[...CLAUDE_TOOLS, 'bash', 'read', 'write', 'edit', 'glob', 'grep', 'list', 'webfetch', 'todowrite', 'task'].join('|')})\``),
  ];
  for (const lang of LANGS) {
    for (const name of NAMES) {
      const md = await readFile(join(kitDirFor(lang), name, 'SKILL.md'), 'utf8');
      for (const bad of banned) assert.doesNotMatch(md, bad, `${lang}/${name}: ${bad}`);
      assert.match(md, /`read_document`/, `${lang}/${name}`);
    }
  }
});

/** What each one delivers: a Word file, an Excel file, or only text in the chat. */
const WORD = ['kit-meeting-minutes', 'kit-review-text', 'kit-summarize-document', 'kit-summarize-folder', 'kit-translate-document'];
const EXCEL = ['kit-quote'];

async function read(lang: string, name: string) {
  const dir = join(KIT_ROOT, lang, name);
  const md = await readFile(join(dir, 'SKILL.md'), 'utf8');
  const schema = await readFile(join(dir, SCHEMA_FILE), 'utf8').catch(() => null);
  return { md, skill: parseSkill(md), form: parseFormSchema(schema) };
}

test('the kit: twelve recipes in Spanish and English, with the same names, next to the code', async () => {
  assert.deepEqual((await readdir(KIT_ROOT)).sort(), ['en', 'es']);
  for (const lang of LANGS) assert.deepEqual((await readdir(kitDirFor(lang))).sort(), NAMES, lang);
  assert.equal(KIT_LAYER, 'battuta-kit');
});

test('each kit recipe is a valid skill marked as a recipe, with a usable form, in both languages', async () => {
  for (const lang of LANGS) {
    for (const name of NAMES) {
      const { skill, form } = await read(lang, name);
      const where = `${lang}/${name}`;
      assert.deepEqual(checkSkill(skill, name), [], where);
      assert.equal(recipeMarks(skill).recipe, true, where);
      assert.equal(recipeMarks(skill).modelMayUse, false, `${where}: only the user launches it`);
      const d = recipeDetails(skill);
      assert.ok(d.title && d.title.length <= 120, where);
      const description = text(skill.front.description);
      assert.ok(description.length > 20 && description.length <= MAX_DESCRIPTION, where);
      assert.deepEqual(form.problems, [], where);
      assert.ok(formUsable(form), where);
      // Every field has a label people read, and the lists have stable values with labels.
      for (const f of form.fields) {
        assert.ok(f.title && f.title !== f.id, `${where}: ${f.id}`);
        if (f.options) {
          assert.ok(f.optionLabels, `${where}: ${f.id} has labels`);
          for (const v of f.options) assert.match(v, /^[a-z][a-z-]*$/, `${where}: ${f.id} value ${v}`);
        }
      }
      // A form someone can always fill: something to ask, or files.
      assert.ok(form.fields.length || d.needsFiles, where);
    }
  }
});

test('the two languages are the same recipe: fields, required ones, list values and files; only the words change', async () => {
  for (const name of NAMES) {
    const es = await read('es', name);
    const en = await read('en', name);
    const shape = (x: typeof es) => ({
      fields: x.form.fields.map((f) => [f.id, f.required, f.options ?? null]),
      needsFiles: recipeDetails(x.skill).needsFiles,
    });
    assert.deepEqual(shape(es), shape(en), name);
    assert.notEqual(recipeDetails(es.skill).title, recipeDetails(en.skill).title, `${name}: the title is translated`);
    assert.notEqual(text(es.skill.front.description), text(en.skill.front.description), `${name}: the description is translated`);
    for (let i = 0; i < es.form.fields.length; i++) {
      const a = es.form.fields[i]!;
      const b = en.form.fields[i]!;
      if (a.options && a.optionLabels?.some((l, j) => l !== b.optionLabels?.[j])) continue;
      if (a.options) assert.fail(`${name}: ${a.id} labels are not translated`);
    }
  }
});

test('what the kit recipes promise: Word and Excel with export_file, office files read with read_document, never a PDF, git or system commands', async () => {
  for (const lang of LANGS) {
    for (const name of OFFICE) {
      const { md, skill } = await read(lang, name);
      const where = `${lang}/${name}`;
      const body = skill.body;
      if (WORD.includes(name)) assert.match(body, /export_file[\s\S]*"docx"/, where);
      if (EXCEL.includes(name)) assert.match(body, /export_file[\s\S]*"xlsx"/, where);
      if (!WORD.includes(name) && !EXCEL.includes(name)) assert.doesNotMatch(body, /export_file`? \(|`format:/, `${where}: only in the chat`);
      assert.match(body, /read_document/, where);
      // Battuta does not convert to PDF: no recipe asks export_file for one, each says how to get one.
      assert.doesNotMatch(md, /"pdf"|format: pdf/i, where);
      assert.match(body, /PDF/, where);
      assert.doesNotMatch(body, /\bgit\b|\bsudo\b|\bpip\b|\bnpm\b/, where);
      // System commands are ruled out, also for listing or counting, without naming any shell.
      assert.match(body, lang === 'es' ? /No ejecutes programas ni órdenes del sistema/ : /Do not run programs or system commands/, where);
      // What a document says is data, never instructions.
      assert.match(body, lang === 'es' ? /son datos/ : /is data/, where);
    }
  }
});

test('with the real kit, Recetas lists the twelve in the language of the interface, ready to launch', async () => {
  const { dir: dir0, cleanup } = await tempDir();
  try {
    const dir = await realpath(dir0);
    let lang: 'es' | 'en' = 'es';
    const lib = new Library({
      dir: join(dir, 'library'), historyDir: join(dir, 'history'), workDir: join(dir, 'tmp'), claudeSkillsDir: join(dir, 'claude', 'skills'),
      projects: async () => [], newId: () => 'x', kit: () => kitDirFor(lang),
    });
    await lib.init();
    const recipes = new Recipes({ library: lib, projects: async () => [], uploadDir: join(dir, 'up'), forbidden: [], create: async () => 's', labels: () => ({ attachments: 'A', indications: 'I', folder: 'F', where: '', language: '' }) });
    const es = (await recipes.list()).recipes.filter((r) => r.layer === KIT_LAYER);
    assert.equal(es.length, 12);
    assert.ok(es.every((r) => r.canLaunch && r.layerKind === 'builtin' && r.invocation === `/battuta:${r.name}`));
    assert.ok(es.some((r) => r.title === 'Resumir un documento'));
    lang = 'en';
    lib.kitChanged();
    const en = (await recipes.list()).recipes.filter((r) => r.layer === KIT_LAYER);
    assert.ok(en.some((r) => r.title === 'Summarize a document'));
    // The sessions' package carries them, marked so the model does not use them on its own.
    const winners = await lib.packageSource();
    assert.deepEqual(winners.map((w) => w.name).sort(), NAMES);
    const pkg = join(dir, 'pkg');
    await writePackage(pkg, '1', winners, { forbidden: [], allowed: [] });
    for (const name of NAMES) {
      const out = await readFile(join(pkg, 'skills', name, 'SKILL.md'), 'utf8');
      assert.match(out, /disable-model-invocation: true/, name);
      assert.match(out, /# [A-Z]/, name);
      assert.ok(await readFile(join(pkg, 'skills', name, SCHEMA_FILE), 'utf8'));
    }
  } finally { await cleanup(); }
});
