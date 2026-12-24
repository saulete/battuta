import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { tempDir } from './helpers.ts';
import { createPageTool, pageFrame, refreshPage, type CreatePageDeps } from '../src/core/pages/index.ts';
import { ExportedFiles } from '../src/core/exported-files.ts';
import { pageFileName, singleFile } from '../src/shared/pages/single-file.ts';
import type { PageFile } from '../src/shared/pages/types.ts';

let root: string;
let cleanup: () => Promise<void>;
let cwd: string;
let project: string;
const kept: { abs: string; caption: string }[] = [];
let registry: ExportedFiles;
let mode = 'default';

const CSV = 'fecha;cliente;importe\n2026-03-02;Café Nara;150\n2026-12-14;Hotel Brisa;80\n';
const recipe = (over: Record<string, unknown> = {}) => ({
  template: 'panel', title: 'Ventas', source: { file: 'datos/ventas.csv' }, date: 'fecha',
  tabs: [{ id: 'resumen', title: 'Resumen', blocks: [{ type: 'indicators', items: [{ label: 'Ventas', measure: { op: 'sum', column: 'importe' }, format: 'money' }] }] }],
  ...over,
});

before(async () => {
  ({ dir: root, cleanup } = await tempDir('pages-'));
  project = join(root, 'tienda');
  cwd = project;
  await mkdir(join(cwd, 'datos'), { recursive: true });
  await writeFile(join(cwd, 'datos', 'ventas.csv'), CSV);
  await writeFile(join(root, 'fuera.csv'), CSV);
  registry = new ExportedFiles({ file: join(root, 'exported.json') });
});
after(async () => { await cleanup(); });

const deps = (): CreatePageDeps => ({
  where: () => ({ cwd, projectPath: project, permissionMode: mode }),
  forbidden: [],
  trashDir: join(root, 'trash'),
  now: () => Date.UTC(2026, 11, 15, 7),
  registry,
  // As Battuta's trash does: the version replaced leaves its place.
  toTrash: async (abs) => { await rm(abs); },
  deliver: async (x) => { kept.push({ abs: x.abs, caption: x.caption }); return { kept: 'kept', id: `d${kept.length}` }; },
});
const run = async (args: Record<string, unknown>) => {
  const r = await createPageTool(deps()).run(args);
  return typeof r === 'string' ? { text: r, isError: false } : { text: r.text, isError: !!r.isError };
};

test('every template has its line and its guide for the sessions', async () => {
  const { templates } = await import('../src/shared/pages/templates/index.ts');
  const { textsOf } = await import('../src/shared/pages/templates/texts.ts');
  for (const t of templates()) assert.ok(textsOf(t.name)?.line && textsOf(t.name)?.guide, `${t.name} has its texts`);
  assert.equal(textsOf('toString'), undefined);
});

test('the description names each template in a line; its whole vocabulary comes with { guide }', async () => {
  const tool = createPageTool(deps());
  assert.match(tool.description, /`panel`: a dashboard of one or several sources/);
  assert.doesNotMatch(tool.description, /`highlights`/, 'the vocabulary is not in every session');
  assert.match(tool.description, /\{ guide: "<template>" \}/);
  const g = await run({ guide: 'panel' });
  assert.equal(g.isError, false);
  assert.match(g.text, /`highlights` \{ title\?, span\?, measure/);
  assert.match((await run({ guide: 'persona' })).text, /there is no template «persona»; the templates are: panel/);
  assert.match((await run({})).text, /`path` and `recipe`, or `guide`/);
});

test('a page is written in the session\'s folder with its sheet as data, and handed over', async () => {
  const r = await run({ path: 'panel.page.json', recipe: recipe() });
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /^shown: /);
  assert.match(r.text, /with 2 row\(s\) of datos\/ventas\.csv/);
  assert.match(r.text, /The recipe has no problems\./);
  const page = JSON.parse(await readFile(join(cwd, 'panel.page.json'), 'utf8')) as PageFile;
  assert.equal(page.battuta_page, 1);
  // Only the columns the recipe uses: «cliente» is never shown, so it is not kept.
  assert.deepEqual(page.data.sheet!.columns.map((c) => [c.name, c.type]), [['fecha', 'date'], ['importe', 'number']]);
  assert.equal(page.data.sheet!.source.readAt, '2026-12-15T07:00:00.000Z');
  assert.equal(page.data.sheet!.source.sha256, createHash('sha256').update(CSV).digest('hex'));
  // Named by its title in Entregables: the title is the line it is handed over with.
  assert.deepEqual(kept.at(-1), { abs: join(cwd, 'panel.page.json'), caption: 'Ventas' });
});

test('a recipe written wrong is still written, and each problem is said with its place', async () => {
  const r = await run({ path: 'mal.page.json', recipe: recipe({ time_zone: 'Europe/Madird', tabs: [{ id: 'a', title: 'A', blocks: [{ type: 'chart', title: 'Por zona', form: 'donut', by: 'column', column: 'zona', measure: { op: 'count' } }] }] }) });
  assert.equal(r.isError, false);
  assert.match(r.text, /2 problem\(s\) in the recipe/);
  assert.match(r.text, /- time_zone: «Europe\/Madird» is not a time zone name/);
  assert.match(r.text, /- tabs\[0\]\.blocks\[0\]\.column \(«Por zona»\): the sheet has no column «zona»/);
});

test('what leaves nothing to draw is refused, and nothing is written', async () => {
  const refused = async (args: Record<string, unknown>, said: RegExp) => {
    const r = await run(args);
    assert.equal(r.isError, true, r.text);
    assert.match(r.text, said);
  };
  await refused({ path: 'a.page.json', recipe: recipe({ template: 'persona' }) }, /`recipe\.template` must be one of: panel/);
  await refused({ path: 'a.page.json', recipe: recipe({ source: undefined }) }, /a panel needs `sources` \(or `source`/);
  await refused({ path: 'a.page.json', recipe: recipe({ source: { file: 'datos/nada.csv' } }) }, /there is no spreadsheet at `source\.file`/);
  await refused({ path: 'a.page.json', recipe: recipe({ source: { file: '../fuera.csv' } }) }, /outside this session's folder and its project/);
  await refused({ path: 'a.json', recipe: recipe() }, /must end in \.page\.json/);
  await refused({ path: '../a.page.json', recipe: recipe() }, /writes only inside this session's folder/);
  mode = 'plan';
  await refused({ path: 'a.page.json', recipe: recipe() }, /plan mode/);
  mode = 'default';
  await assert.rejects(readFile(join(cwd, 'a.page.json')));
});

test('a page is written again only over one this tool made and nobody changed', async () => {
  const again = await run({ path: 'panel.page.json', recipe: recipe() });
  assert.match(again.text, /already there/);
  const ok = await run({ path: 'panel.page.json', recipe: recipe({ title: 'Ventas 2026' }), replace: true });
  assert.equal(ok.isError, false, ok.text);
  await writeFile(join(cwd, 'ajena.page.json'), '{}');
  const theirs = await run({ path: 'ajena.page.json', recipe: recipe(), replace: true });
  assert.match(theirs.text, /was not made by create_page/);
});

test('opened again: a changed sheet makes a new version, an unchanged one nothing, a missing one the last data', async () => {
  const path = join(cwd, 'panel.page.json');
  const keeps: string[] = [];
  const d = { ...deps(), keep: async (id: string) => { keeps.push(id); } };
  const row = async () => ({ id: 'd1', path, cwd, projectPath: project, copy: await readFile(path) });
  assert.equal((await refreshPage(d, await row())).state, 'fresh');
  await writeFile(join(cwd, 'datos', 'ventas.csv'), `${CSV}2026-12-15;Café Nara;20\n`);
  assert.equal((await refreshPage(d, await row())).state, 'refreshed');
  const page = JSON.parse(await readFile(path, 'utf8')) as PageFile;
  assert.equal(page.data.sheet!.rows.length, 3);
  assert.equal(page.recipe.title, 'Ventas 2026', 'the recipe is kept as it was');
  assert.deepEqual(keeps, ['d1']);
  // Touched without a change of content: the same data.
  await utimes(join(cwd, 'datos', 'ventas.csv'), new Date(), new Date(Date.now() + 5000));
  assert.equal((await refreshPage(d, await row())).state, 'fresh');
  // Another day, the same sheet: only the day it was read moves, once.
  const next = { ...d, now: () => Date.UTC(2026, 11, 16, 7) };
  assert.equal((await refreshPage(next, await row())).state, 'refreshed');
  assert.equal((JSON.parse(await readFile(path, 'utf8')) as PageFile).data.sheet!.source.readAt, '2026-12-16T07:00:00.000Z');
  assert.equal((await refreshPage(next, await row())).state, 'fresh');
  assert.deepEqual(keeps.splice(1), ['d1']);
  // Somebody wrote the page: it is theirs, nothing is written over it.
  const before = await row();
  await writeFile(path, `${(await readFile(path, 'utf8')).slice(0, -1)} }`);
  await writeFile(join(cwd, 'datos', 'ventas.csv'), `${CSV}2026-12-16;Hotel Brisa;5\n`);
  assert.equal((await refreshPage(d, before)).state, 'page-changed');
  await rm(join(cwd, 'datos', 'ventas.csv'));
  assert.equal((await refreshPage(d, await row())).state, 'source-gone');
  assert.deepEqual(keeps, ['d1']);
});

test('a page of a template this Battuta does not know now (its app removed or not loaded): opened, drawn and refreshed, its data stays whole', async () => {
  const { validatePage } = await import('../src/shared/pages/validate.ts');
  const { readFound } = await import('../src/core/pages/open.ts');
  await writeFile(join(cwd, 'datos', 'ventas.csv'), CSV);
  assert.equal((await run({ path: 'ausente.page.json', recipe: recipe({ title: 'De una aplicación' }) })).isError, false);
  const path = join(cwd, 'ausente.page.json');
  const made = JSON.parse(await readFile(path, 'utf8')) as PageFile;
  // As an app that is gone left it: its template, with its sources and the data they gave.
  await writeFile(path, JSON.stringify({ ...made, recipe: { ...made.recipe, template: 'notas-de-otra' } }));
  const before = await readFile(path);
  await writeFile(join(cwd, 'datos', 'ventas.csv'), `${CSV}2026-12-15;Café Nara;20\n`);
  const d = { ...deps(), keep: async () => { assert.fail('nothing to keep'); } };
  assert.equal((await refreshPage(d, { id: 'd9', path, cwd, projectPath: project, copy: before }, { force: true })).state, 'fresh');
  assert.deepEqual(await readFile(path), before, 'never written again: no column lost');
  const { page, warnings } = validatePage(JSON.parse(before.toString('utf8')));
  assert.deepEqual(warnings.map((w) => w.code), ['unknown-template'], 'the box says what it cannot draw');
  assert.equal(page!.data.sheet!.rows.length, 2, 'with its data whole');
  assert.deepEqual(page!.data.sheet!.columns.map((c) => c.name), ['fecha', 'importe']);
  assert.equal(await readFound({ id: 'd9', projectPath: project, caption: 'x', read: async () => before } as never), null, 'not found by a session');
});

test('a column the page never shows travels nowhere: not in its file, its new versions or its download', async () => {
  await writeFile(join(cwd, 'datos', 'clientes.csv'), 'fecha;cliente;DNI;email;importe\n2026-03-02;Café Nara;12345678Z;nara@example.com;150\n2026-12-14;Hotel Brisa;87654321X;brisa@example.com;80\n');
  const r = await run({ path: 'privado.page.json', recipe: recipe({ source: { file: 'datos/clientes.csv' }, filters: [{ type: 'choice', column: 'cliente' }] }) });
  assert.equal(r.isError, false, r.text);
  const path = join(cwd, 'privado.page.json');
  const hidden = /DNI|email|12345678Z|nara@example\.com/;
  const file = await readFile(path, 'utf8');
  assert.doesNotMatch(file, hidden);
  const page = JSON.parse(file) as PageFile;
  assert.deepEqual(page.data.sheet!.columns.map((c) => c.name), ['fecha', 'cliente', 'importe']);
  assert.deepEqual(page.data.sheet!.rows[0], ['2026-03-02', 'Café Nara', 150]);
  // Brought up to date: the new version keeps the same columns only.
  await writeFile(join(cwd, 'datos', 'clientes.csv'), 'fecha;cliente;DNI;email;importe\n2026-03-02;Café Nara;12345678Z;nara@example.com;150\n2026-12-15;Taller Ferro;11111111H;ferro@example.com;9\n');
  const d = { ...deps(), keep: async () => {} };
  assert.equal((await refreshPage(d, { id: 'p', path, cwd, projectPath: project, copy: await readFile(path) })).state, 'refreshed');
  assert.doesNotMatch(await readFile(path, 'utf8'), /DNI|email|11111111H|ferro@example\.com/);
  // A page file that still holds the whole sheet (written by hand) is downloaded with only what it shows.
  const whole = { ...page, data: { sheet: { ...page.data.sheet!, columns: [...page.data.sheet!.columns, { name: 'DNI', type: 'text' }], rows: page.data.sheet!.rows.map((x) => [...x, '12345678Z']) } } } as PageFile;
  assert.doesNotMatch(singleFile(pageFrame('1', '').html, whole, { skin: 'warm', theme: 'light', lang: 'es' }), hidden);
});

test('the box runs only its own script, connects nowhere and stays closed on its own', () => {
  const js = 'document.title = "</script><!--";';
  const f = pageFrame(js, 'body { color: red } </style>');
  const script = /<script>([\s\S]*?)<\/script>/.exec(f.html)![1]!;
  assert.ok(!script.includes('</script'));
  const sha = createHash('sha256').update(script).digest('base64');
  assert.ok(f.csp.includes(`script-src 'sha256-${sha}'`));
  assert.ok(f.html.includes(`script-src 'sha256-${sha}'`), 'the document keeps its own policy');
  for (const part of ["default-src 'none'", "connect-src 'none'", 'sandbox allow-scripts', "frame-ancestors 'self'"]) assert.ok(f.csp.includes(part), part);
  assert.ok(!f.csp.includes('allow-same-origin'));
  assert.ok(!f.html.includes('</style> </style>'));
});

test('a downloaded page carries its data as text no title can break out of', () => {
  const shell = pageFrame('1', '').html;
  const page = { battuta_page: 1, recipe: { template: 'panel', title: 'A <b>"x"</b>', tabs: [] }, data: { sheet: undefined } } as unknown as PageFile;
  (page.recipe as { subtitle?: string }).subtitle = '</script><!--<script>alert(1)</script>';
  const html = singleFile(shell, page, { skin: 'corp', theme: 'dark', lang: 'en' });
  assert.match(html, /<html lang="en" data-skin="corp" data-theme="dark">/);
  assert.match(html, /<title>A &#60;b&#62;&#34;x&#34;&#60;\/b&#62;<\/title>/);
  const data = /<script type="application\/json" id="battuta-page-data">([\s\S]*?)<\/script>/.exec(html)![1]!;
  assert.ok(!data.includes('<'));
  assert.equal(JSON.parse(data).page.recipe.subtitle, '</script><!--<script>alert(1)</script>');
  assert.equal((html.match(/<script>/g) ?? []).length, 1, 'only the engine runs');
  // Named by its title, never «2026-12-15 ventas-page.json.html».
  assert.equal(pageFileName('Panel de ventas: 2026/12', 'x/2026-12-15 ventas-page.json'), 'Panel de ventas 2026 12.html');
  assert.equal(pageFileName({}, 'x/2026-12-15 ventas.page.json'), 'ventas.html');
  // A title that is not text (a recipe written by hand) still downloads.
  assert.match(singleFile(shell, { ...page, recipe: { ...page.recipe, title: { x: 1 } as unknown as string } }, { skin: 'warm', theme: 'light', lang: 'es' }), /<title><\/title>/);
});

test('only the templates of the applications on are offered and written: an installed app\'s waits for its module', async () => {
  // The example app's template, taken as the start takes it (test/fixtures/apps/example).
  const { addTemplates } = await import('../src/shared/pages/templates/index.ts');
  const { addTemplateTexts } = await import('../src/shared/pages/templates/texts.ts');
  const own = await import('./fixtures/apps/example/templates/index.ts');
  assert.equal(addTemplates('example', own.templates), null);
  addTemplateTexts(['example-notes'], own.texts);
  const recipe = { template: 'example-notes', title: 'Notas', tabs: [{ id: 'a', title: 'A', blocks: [{ type: 'note', text: 'Una nota' }] }] };
  const off = createPageTool({ ...deps(), appOn: (app) => app !== 'example' });
  assert.match(off.description, /`panel`/);
  assert.doesNotMatch(off.description, /`example-notes`/);
  const guide = await off.run({ guide: 'example-notes' });
  assert.equal(typeof guide === 'string' ? false : guide.isError, true);
  assert.match(typeof guide === 'string' ? guide : guide.text, /the templates are: panel\./);
  const refused = await off.run({ path: 'notas.page.json', recipe });
  assert.match(typeof refused === 'string' ? refused : refused.text, /Not written: `recipe.template` must be one of: panel/);

  const on = createPageTool({ ...deps(), appOn: () => true });
  assert.match(on.description, /`example-notes`: a page of notes of the example app/);
  const written = await on.run({ path: 'notas.page.json', recipe });
  assert.equal(typeof written, 'string', String(typeof written === 'string' ? '' : written.text));
  const file = JSON.parse(await readFile(join(cwd, 'notas.page.json'), 'utf8')) as PageFile;
  assert.equal(file.recipe.template, 'example-notes');
  assert.deepEqual(file.data, {});
});
