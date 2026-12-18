import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Library } from '../src/core/library.ts';
import { Recipes } from '../src/core/recipes.ts';
import { copyIntoOwn, fingerprint, kitCopyChanges, kitKeepMine } from '../src/core/kit-copy.ts';
import { KIT_LAYER } from '../src/shared/recipes.ts';
import { tempDir } from './helpers.ts';

/**
 * A recipe of the kit copied into «Tuya» remembers which included one it came from and its
 * fingerprint per language: Recetas says «La incluida ha cambiado» when the included one changes in
 * the language being looked at, and «Quedarme con la mía» moves only that one. A switch of the
 * interface is not a change: the same recipe has the same name in `es` and `en`.
 */
const recipeText = (title: string, body: string) => `---\nname: kit-informe\ndescription: Hace un informe.\nmetadata:\n  battuta-kind: recipe\n  battuta-title: "${title}"\n---\n\n${body}\n`;

async function setup(dir: string) {
  const root = join(dir, 'kit');
  for (const [lang, title, body] of [['es', 'Informe', 'Resume el día.'], ['en', 'Report', 'Summarize the day.']] as const) {
    await mkdir(join(root, lang, 'kit-informe'), { recursive: true });
    await writeFile(join(root, lang, 'kit-informe', 'SKILL.md'), recipeText(title, body));
  }
  const user = join(dir, 'library', 'user-local');
  await mkdir(user, { recursive: true });
  let current = join(root, 'es');
  const lib = new Library({
    dir: join(dir, 'library'), historyDir: join(dir, 'history'), workDir: join(dir, 'tmp'), forbidden: [], claudeSkillsDir: join(dir, 'claude'),
    kit: () => current, projects: async () => [], newId: () => 'id',
  });
  await lib.init();
  const recipes = new Recipes({
    library: lib, userDir: lib.userDir, kit: () => current, forbidden: [], uploadDir: join(dir, 'uploads'),
    projects: async () => [], create: async () => 's', labels: () => ({ attachments: 'Adjuntos', indications: 'Indicaciones', folder: 'Carpeta', where: '', language: '' }),
  });
  return { root, src: join(root, 'es', 'kit-informe'), user, recipes, choose: (lang: 'es' | 'en') => { current = join(root, lang); } };
}

test('a copy in Spanish is not said to have changed by a switch to English; each language has its own mark', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { root, src, user, recipes, choose } = await setup(dir);
    await copyIntoOwn(src, join(user, 'skills', 'kit-informe'), user, KIT_LAYER, 'kit-informe');
    const copy = join(user, 'skills', 'kit-informe');
    assert.equal(await fingerprint(src), await fingerprint(copy), 'the copy is the included one, whole');
    assert.deepEqual(await kitCopyChanges(user, join(root, 'es'), ['kit-informe']), new Set(), 'just copied: no change');
    choose('en');
    assert.deepEqual(await kitCopyChanges(user, join(root, 'en'), ['kit-informe']), new Set(), 'another language is not a change');
    assert.equal((await recipes.list()).recipes.find((r) => r.name === 'kit-informe' && r.layerKind === 'library')!.kitChanged, undefined);

    // The included one changes in English: only English says it.
    await writeFile(join(root, 'en', 'kit-informe', 'SKILL.md'), recipeText('Report', 'Summarize the day and the week.'));
    assert.deepEqual(await kitCopyChanges(user, join(root, 'en'), ['kit-informe']), new Set(['kit-informe']));
    assert.deepEqual(await kitCopyChanges(user, join(root, 'es'), ['kit-informe']), new Set());
    assert.equal((await recipes.list()).recipes.find((r) => r.name === 'kit-informe' && r.layerKind === 'library')!.kitChanged, true);

    // «Quedarme con la mía» in English moves only English; the Spanish change is still there.
    assert.equal(await kitKeepMine(user, join(root, 'en'), 'kit-informe'), true);
    assert.deepEqual(await kitCopyChanges(user, join(root, 'en'), ['kit-informe']), new Set());
    await writeFile(join(root, 'es', 'kit-informe', 'SKILL.md'), recipeText('Informe', 'Resume el día y la semana.'));
    assert.deepEqual(await kitCopyChanges(user, join(root, 'es'), ['kit-informe']), new Set(['kit-informe']), 'the other language still waits');
    assert.equal(await readFile(join(copy, 'SKILL.md'), 'utf8'), recipeText('Informe', 'Resume el día.'), 'the copy is not touched');
  } finally { await cleanup(); }
});

test('a copy from before the marks gets its first fingerprint without warning, and every change after it is seen', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { root, user } = await setup(dir);
    // A copy made by an older Battuta: no kit-copies.json.
    await mkdir(join(user, 'skills', 'kit-informe'), { recursive: true });
    await writeFile(join(user, 'skills', 'kit-informe', 'SKILL.md'), recipeText('Informe', 'Lo mío.'));
    assert.deepEqual(await kitCopyChanges(user, join(root, 'es'), ['kit-informe']), new Set(), 'nothing is said the first time');
    await writeFile(join(root, 'es', 'kit-informe', 'SKILL.md'), recipeText('Informe', 'Resume el día y la semana.'));
    assert.deepEqual(await kitCopyChanges(user, join(root, 'es'), ['kit-informe']), new Set(['kit-informe']));
  } finally { await cleanup(); }
});

test('a copy of another layer, or of a recipe that is no longer included, has no marks', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { root, src, user } = await setup(dir);
    await copyIntoOwn(src, join(user, 'skills', 'mine'), user, 'project:/w/x', 'mine');
    assert.deepEqual(await kitCopyChanges(user, join(root, 'es'), ['mine']), new Set());
    // A baseline for one the kit no longer has: nothing to compare with, and nothing breaks.
    assert.equal(await kitKeepMine(user, join(root, 'es'), 'gone'), false);
    assert.deepEqual(await kitCopyChanges(user, join(root, 'es'), ['gone']), new Set());
  } finally { await cleanup(); }
});
