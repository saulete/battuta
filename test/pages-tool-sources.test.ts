import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { tempDir } from './helpers.ts';
import { createPageTool, refreshPage, type CreatePageDeps } from '../src/core/pages/index.ts';
import { ExportedFiles } from '../src/core/exported-files.ts';
import { singleFile } from '../src/shared/pages/single-file.ts';
import type { PageFile } from '../src/shared/pages/types.ts';

let root: string;
let cleanup: () => Promise<void>;
let cwd: string;
let registry: ExportedFiles;

const VENTAS = 'fecha;cliente;importe;nota\n2026-03-02;Café Nara;150;interna\n2026-12-14;Hotel Brisa;80;interna\n';
// The ERP's export as JSON, with a field the page never shows.
const FACTURAS = JSON.stringify({ data: { items: [
  { num: 'F-1', cliente: 'Café Nara', total: '181,50', emitida: '28/11/2026', email: 'nara@example.com' },
  { num: 'F-2', cliente: 'Hotel Brisa', total: '96,80', emitida: '14/12/2026', email: 'brisa@example.com' },
] } });
const SOURCES = [
  { id: 'ventas', kind: 'file', file: 'datos/ventas.csv', date: 'fecha', label: 'Ventas', system: 'Excel', says: 'Lee las ventas.', units: { importe: { unit: 'EUR', vat: 'excluded' } } },
  { id: 'facturas', kind: 'file', file: 'datos/facturas.json', date: 'emitida', label: 'Facturas', system: 'ERP',
    rows: { at: 'data.items', columns: [{ name: 'cliente' }, { name: 'total', type: 'number', parse: 'comma' }, { name: 'emitida', type: 'date', parse: 'dmy' }, { name: 'email' }] },
    units: { total: { unit: 'EUR', vat: 'included', vat_rate: 0.21 } } },
];
const recipe = (over: Record<string, unknown> = {}) => ({
  template: 'panel', title: 'Negocio', time_zone: 'Europe/Madrid', sources: SOURCES,
  tabs: [
    { id: 'resumen', title: 'Resumen', blocks: [{ type: 'indicators', items: [
      { label: 'Ventas', measure: { source: 'ventas', op: 'sum', column: 'importe' }, format: 'money' },
      { label: 'Facturado sin IVA', measure: { source: 'facturas', op: 'sum', column: 'total', net: true }, format: 'money' },
    ] }] },
    { id: 'facturas', title: 'Facturas · ERP', source: 'facturas', blocks: [{ type: 'table', title: 'Por cliente', column: 'cliente', measures: [{ label: 'Total', measure: { op: 'sum', column: 'total' }, format: 'money' }] }] },
  ],
  ...over,
});

before(async () => {
  ({ dir: root, cleanup } = await tempDir('pages-src-'));
  cwd = join(root, 'tienda');
  await mkdir(join(cwd, 'datos'), { recursive: true });
  await writeFile(join(cwd, 'datos', 'ventas.csv'), VENTAS);
  await writeFile(join(cwd, 'datos', 'facturas.json'), FACTURAS);
  registry = new ExportedFiles({ file: join(root, 'exported.json') });
});
after(async () => { await cleanup(); });

const deps = (): CreatePageDeps => ({
  where: () => ({ cwd, projectPath: cwd, permissionMode: 'default' }),
  forbidden: [],
  trashDir: join(root, 'trash'),
  now: () => Date.UTC(2026, 11, 15, 7),
  registry,
  toTrash: async (abs) => { await rm(abs); },
  deliver: async () => ({ kept: 'kept', id: 'd1' }),
});
const run = async (args: Record<string, unknown>) => {
  const r = await createPageTool(deps()).run(args);
  return typeof r === 'string' ? { text: r, isError: false } : { text: r.text, isError: !!r.isError };
};

test('a panel of two sources keeps each one\'s rows, only the columns its recipe names', async () => {
  const r = await run({ path: 'negocio.page.json', recipe: recipe() });
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /2 row\(s\) of «ventas»/);
  assert.match(r.text, /2 row\(s\) of «facturas»/);
  assert.match(r.text, /The recipe has no problems\./);
  const page = JSON.parse(await readFile(join(cwd, 'negocio.page.json'), 'utf8')) as PageFile;
  assert.equal(page.battuta_page, 2);
  assert.equal(page.data.sheet, undefined);
  assert.deepEqual(page.data.sources!.ventas!.columns.map((c) => c.name), ['fecha', 'cliente', 'importe']);
  assert.deepEqual(page.data.sources!.facturas!.columns.map((c) => c.name), ['cliente', 'total', 'emitida']);
  assert.deepEqual(page.data.sources!.facturas!.rows[0], ['Café Nara', 181.5, '2026-11-28']);
  assert.doesNotMatch(JSON.stringify(page), /interna|example\.com/);
});

test('a source that cannot be read is refused by its id, with what came', async () => {
  const bad = SOURCES.map((s) => (s.id === 'facturas' ? { ...s, rows: { at: 'data.filas' } } : s));
  const r = await run({ path: 'mal.page.json', recipe: recipe({ sources: bad }) });
  assert.equal(r.isError, true);
  assert.match(r.text, /source «facturas»: there is no list at `rows\.at`; at the top there is: data/);
  await assert.rejects(readFile(join(cwd, 'mal.page.json')));
  const gone = await run({ path: 'mal.page.json', recipe: recipe({ sources: [{ ...SOURCES[0], file: 'datos/nada.csv' }, SOURCES[1]] }) });
  assert.match(gone.text, /source «ventas»: there is no file at `file`/);
});

test('opened again, a source that changed comes in, one that is gone keeps its last rows and is named', async () => {
  const path = join(cwd, 'negocio.page.json');
  const d = { ...deps(), keep: async () => {} };
  const row = async () => ({ id: 'd1', path, cwd, projectPath: cwd, copy: await readFile(path) });
  assert.deepEqual(await refreshPage(d, await row()), { state: 'fresh' });
  await writeFile(join(cwd, 'datos', 'ventas.csv'), `${VENTAS}2026-12-15;Café Nara;20;interna\n`);
  await rm(join(cwd, 'datos', 'facturas.json'));
  const r = await refreshPage(d, await row());
  assert.equal(r.state, 'refreshed');
  assert.deepEqual(Object.keys(r.problems ?? {}), ['facturas']);
  const page = JSON.parse(await readFile(path, 'utf8')) as PageFile;
  assert.equal(page.data.sources!.ventas!.rows.length, 3);
  assert.equal(page.data.sources!.facturas!.rows.length, 2, 'its last rows stay');
  // Nothing new, and the ERP still gone: no new version, and it is said again.
  const again = await refreshPage(d, await row());
  assert.equal(again.state, 'fresh');
  assert.deepEqual(Object.keys(again.problems ?? {}), ['facturas']);
});

test('a file that has not changed moves its day once when the page is opened on another one', async () => {
  const path = join(cwd, 'negocio.page.json');
  await writeFile(join(cwd, 'datos', 'facturas.json'), FACTURAS);
  const d = { ...deps(), now: () => Date.UTC(2026, 11, 16, 7), keep: async () => {} };
  const row = async () => ({ id: 'd1', path, cwd, projectPath: cwd, copy: await readFile(path) });
  assert.deepEqual(await refreshPage(d, await row()), { state: 'refreshed' });
  const page = JSON.parse(await readFile(path, 'utf8')) as PageFile;
  assert.deepEqual(Object.values(page.data.sources!).map((s) => s.origin.readAt.slice(0, 10)), ['2026-12-16', '2026-12-16']);
  assert.deepEqual(await refreshPage(d, await row()), { state: 'fresh' });
});

test('the downloaded file carries the rows and the names of its sources, not how each one is read', () => {
  const page: PageFile = {
    battuta_page: 2,
    recipe: { ...recipe(), sources: [{ ...SOURCES[1], call: { connector: 'erp', tool: 'list', arguments: { cuenta: 'ACME-1' } } }] } as PageFile['recipe'],
    data: { sources: {} },
  };
  const html = singleFile('<html lang="es" data-skin="warm"><title>x</title><div id="page-root"></div></html>', page, { skin: 'warm', theme: 'light', lang: 'es' });
  assert.doesNotMatch(html, /ACME-1|data\.items|"rows"/);
  assert.match(html, /"label":"Facturas"/);
});
