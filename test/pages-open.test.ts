import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { tempDir } from './helpers.ts';
import { createPageTool, type CreatePageDeps, type KeptPage } from '../src/core/pages/index.ts';
import { ExportedFiles } from '../src/core/exported-files.ts';
import type { PageFile } from '../src/shared/pages/types.ts';

/**
 * Changing a page the user already has, from any session: `{ open }` finds it among the person's
 * own pages by its title, path or id and gives its recipe and its guide; `{ page, recipe, replace }`
 * writes it back where it lives, as a new version of the same page, never over a change by hand.
 */
let root: string;
let cleanup: () => Promise<void>;
let shop: string;
let cash: string;
let elsewhere: string;
let registry: ExportedFiles;
let mode = 'default';
const delivered: { abs: string; cwd: string; projectPath: string; caption: string }[] = [];
const pages: KeptPage[] = [];

const CSV = 'fecha;importe\n2026-03-02;150\n2026-12-14;80\n';
const recipe = (title: string, over: Record<string, unknown> = {}) => ({
  template: 'panel', title, source: { file: 'ventas.csv' }, date: 'fecha',
  tabs: [{ id: 'r', title: 'Resumen', blocks: [{ type: 'chart', title: 'Por mes', form: 'columns', by: 'month', measure: { op: 'sum', column: 'importe' } }] }],
  ...over,
});
const deps = (cwd: string, projectPath: string): CreatePageDeps => ({
  where: () => ({ cwd, projectPath, permissionMode: mode }),
  forbidden: [], trashDir: join(root, 'trash'), now: () => Date.UTC(2026, 11, 15, 7), registry,
  toTrash: async () => {},
  deliver: async (x) => { delivered.push(x); return { kept: 'kept', id: `v${delivered.length}` }; },
  pages: async () => pages,
});
const run = async (where: [string, string], args: Record<string, unknown>) => {
  const r = await createPageTool(deps(...where)).run(args);
  return typeof r === 'string' ? { text: r, isError: false } : { text: r.text, isError: !!r.isError };
};
/** A page made by create_page in `project`, kept as the person's with `id`. */
async function made(project: string, file: string, title: string, id: string) {
  const r = await run([project, project], { path: file, recipe: recipe(title) });
  assert.equal(r.isError, false, r.text);
  const abs = join(project, file);
  const bytes = await readFile(abs);
  pages.push({ id, path: abs, cwd: project, projectPath: project, caption: title, read: async () => bytes });
  return abs;
}

before(async () => {
  ({ dir: root, cleanup } = await tempDir('pages-open-'));
  shop = join(root, 'tienda');
  cash = join(root, 'caja');
  elsewhere = join(root, 'otro');
  for (const d of [shop, cash, elsewhere]) await mkdir(d, { recursive: true });
  await writeFile(join(shop, 'ventas.csv'), CSV);
  await writeFile(join(cash, 'ventas.csv'), CSV);
  registry = new ExportedFiles({ file: join(root, 'exported.json') });
  await made(shop, 'ventas.page.json', 'Ventas por mes', 'p-ventas');
  await made(shop, 'caja.page.json', 'Caja', 'p-caja-1');
  await made(cash, 'caja.page.json', 'Caja', 'p-caja-2');
});
after(async () => { await cleanup(); });

test('a session in another project finds a page by its title and gets its place, its recipe and its guide', async () => {
  const r = await run([elsewhere, elsewhere], { open: 'ventas por mes' });
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /«Ventas por mes»/);
  assert.ok(r.text.includes(join(shop, 'ventas.page.json')), 'its file, wherever it is');
  assert.match(r.text, /create_page \{ page: "p-ventas", recipe/);
  assert.match(r.text, /"form": "columns"/, 'its recipe as it is now');
  assert.match(r.text, /`highlights` \{ title\?, span\?/, 'its template\'s guide');
  // A part of the title, its file or its id find it too.
  assert.match((await run([elsewhere, elsewhere], { open: 'Ventas' })).text, /page: "p-ventas"/);
  assert.match((await run([elsewhere, elsewhere], { open: join(shop, 'ventas.page.json') })).text, /page: "p-ventas"/);
  assert.match((await run([elsewhere, elsewhere], { open: 'p-ventas' })).text, /page: "p-ventas"/);
  // Reading writes nothing: also in plan mode.
  mode = 'plan';
  assert.equal((await run([elsewhere, elsewhere], { open: 'Ventas' })).isError, false);
  mode = 'default';
});

test('two pages with the same title: it lists them with their project and asks which', async () => {
  const r = await run([elsewhere, elsewhere], { open: 'Caja' });
  assert.match(r.text, /2 pages/);
  assert.match(r.text, /«Caja» in tienda .*"p-caja-1"/);
  assert.match(r.text, /«Caja» in caja .*"p-caja-2"/);
  assert.match(r.text, /[Aa]sk the user which/);
  assert.doesNotMatch(r.text, /"form"/, 'no recipe until one is chosen');
});

test('only the person\'s own pages: another\'s file, or a name of none, is not found', async () => {
  const theirs = join(elsewhere, 'ajeno.page.json');
  await writeFile(theirs, JSON.stringify({ battuta_page: 1, recipe: recipe('Ajeno'), data: {} }));
  for (const q of [theirs, 'Ajeno', 'nada parecido']) {
    const r = await run([elsewhere, elsewhere], { open: q });
    assert.match(r.text, /no page of the user's/i, q);
    assert.doesNotMatch(r.text, /"form"/);
  }
  const w = await run([elsewhere, elsewhere], { page: 'p-ajeno', recipe: recipe('Ajeno'), replace: true });
  assert.equal(w.isError, true);
  assert.match(w.text, /no page of the user's/i);
});

test('written back where it lives, as a new version of the same page; never in plan mode, never without replace', async () => {
  const changed = recipe('Ventas por mes', { tabs: [{ id: 'r', title: 'Resumen', blocks: [{ type: 'chart', title: 'Por mes', form: 'lines', span: 'wide', by: 'month', measure: { op: 'sum', column: 'importe' } }] }] });
  mode = 'plan';
  assert.match((await run([elsewhere, elsewhere], { page: 'p-ventas', recipe: changed, replace: true })).text, /plan mode/);
  mode = 'default';
  assert.match((await run([elsewhere, elsewhere], { page: 'p-ventas', recipe: changed })).text, /replace: true/);
  const before = delivered.length;
  const r = await run([elsewhere, elsewhere], { page: 'p-ventas', recipe: changed, replace: true });
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /new version of the same page/);
  const page = JSON.parse(await readFile(join(shop, 'ventas.page.json'), 'utf8')) as PageFile;
  const block = (page.recipe.tabs[0]!.blocks![0] as { form: string; span: string });
  assert.deepEqual([block.form, block.span], ['lines', 'wide']);
  assert.equal(page.data.sheet?.rows.length, 2, 'its sheet read from where the page lives, not from the session');
  // Handed over at its own place, with its own folders: the same document in Entregables and Paneles.
  assert.equal(delivered.length, before + 1);
  assert.deepEqual(delivered.at(-1), { abs: join(shop, 'ventas.page.json'), cwd: shop, projectPath: shop, caption: 'Ventas por mes' });
  // Written by create_page again: a later change from a session still goes.
  pages[0] = { ...pages[0]!, read: async () => readFile(join(shop, 'ventas.page.json')) };
  assert.equal((await run([elsewhere, elsewhere], { page: 'p-ventas', recipe: changed, replace: true })).isError, false);
});

test('changed by hand since Battuta wrote it: it says so and writes nothing over it', async () => {
  const abs = join(cash, 'caja.page.json');
  const byHand = (await readFile(abs, 'utf8')).replace('"Caja"', '"Caja (a mano)"');
  await writeFile(abs, byHand);
  const before = delivered.length;
  const r = await run([elsewhere, elsewhere], { page: 'p-caja-2', recipe: recipe('Caja nueva'), replace: true });
  assert.equal(r.isError, true);
  assert.match(r.text, /changed by hand/);
  assert.match(r.text, /[Tt]ell the user/);
  assert.equal(await readFile(abs, 'utf8'), byHand, 'the hand\'s change stays');
  assert.equal(delivered.length, before);
  // Opening it says so before any change is made.
  assert.match((await run([elsewhere, elsewhere], { open: 'p-caja-2' })).text, /changed by hand/);
});
