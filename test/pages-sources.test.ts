import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mapRows } from '../src/core/pages/sources/index.ts';
import { sourceData, sourcesOf } from '../src/shared/pages/sources/index.ts';
import { validateRecipe } from '../src/shared/pages/validate.ts';
import type { PageData, SourceData } from '../src/shared/pages/types.ts';

/** A GA4-shaped answer: dimensions and metrics as lists inside each row. */
const GA = JSON.stringify({
  rows: [
    { dimensionValues: [{ value: '202601' }, { value: 'Directo' }], metricValues: [{ value: '1200' }, { value: '30' }] },
    { dimensionValues: [{ value: '202602' }, { value: 'Directo' }], metricValues: [{ value: '1350' }, { value: '41' }] },
  ],
});

test('a JSON answer becomes rows by the paths the recipe names, each value parsed as said', () => {
  const r = mapRows(GA, {
    at: 'rows',
    columns: [
      { name: 'mes', at: 'dimensionValues.0.value', type: 'date', parse: 'yyyymm' },
      { name: 'canal', at: 'dimensionValues.1.value' },
      { name: 'sesiones', at: 'metricValues.0.value', type: 'number' },
    ],
  }, { format: 'json', zone: 'Europe/Madrid' });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.columns, [{ name: 'mes', type: 'date' }, { name: 'canal', type: 'text' }, { name: 'sesiones', type: 'number' }]);
  assert.deepEqual(r.rows, [['2026-01-01', 'Directo', 1200], ['2026-02-01', 'Directo', 1350]]);
});

test('without columns, a list of objects is typed as a sheet is', () => {
  const r = mapRows(JSON.stringify([{ fecha: '2026-03-02', importe: 150, cliente: 'Café Nara' }, { fecha: '2026-03-03', importe: '7', cliente: 'Hotel Brisa' }]), {}, { format: 'json' });
  assert.ok(r.ok);
  assert.deepEqual(r.columns, [{ name: 'fecha', type: 'date' }, { name: 'importe', type: 'number' }, { name: 'cliente', type: 'text' }]);
  assert.deepEqual(r.rows[1], ['2026-03-03', 7, 'Hotel Brisa']);
});

test('dates come in many shapes: a day, a month, seconds and milliseconds read in the source\'s zone, day first', () => {
  const r = mapRows(JSON.stringify([{ a: '20261214', b: 1797289200, c: 1797289200000, d: '14/12/2026', e: '2026-12-14T23:30:00Z' }]), {
    columns: [
      { name: 'a', type: 'date', parse: 'yyyymmdd' },
      { name: 'b', type: 'date', parse: 'unix' },
      { name: 'c', type: 'date', parse: 'unix_ms' },
      { name: 'd', type: 'date', parse: 'dmy' },
      { name: 'e', type: 'date', parse: 'iso' },
    ],
  }, { format: 'json', zone: 'Europe/Madrid' });
  assert.ok(r.ok, JSON.stringify(r));
  // 1797289200 is 2026-12-14T23:00:00Z: already the 15th in Madrid. An instant with its zone, too.
  assert.deepEqual(r.rows[0], ['2026-12-14', '2026-12-15T00:00', '2026-12-15T00:00', '2026-12-14', '2026-12-15T00:30']);
});

test('a comma decimal is read when asked; a value that cannot be read is empty, and a column that never can is said', () => {
  const ok = mapRows(JSON.stringify([{ n: '1.234,5' }, { n: null }, {}]), { columns: [{ name: 'n', type: 'number', parse: 'comma' }] }, { format: 'json' });
  assert.ok(ok.ok);
  assert.deepEqual(ok.rows, [[1234.5], [null], [null]]);
  const bad = mapRows(JSON.stringify([{ n: 'mucho' }, { n: 'poco' }]), { columns: [{ name: 'n', type: 'number' }] }, { format: 'json' });
  assert.equal(bad.ok, false);
  assert.equal(!bad.ok && bad.error, 'bad-column');
  assert.equal(!bad.ok && bad.column, 'n');
});

test('what is not a list where the recipe says, or not JSON, is said with a piece of what came', () => {
  const nolist = mapRows(GA, { at: 'filas' }, { format: 'json' });
  assert.deepEqual(nolist.ok === false && [nolist.error, nolist.keys], ['no-list', ['rows']]);
  const notjson = mapRows('<html>Inicia sesión</html>', {}, { format: 'json' });
  assert.equal(notjson.ok === false && notjson.error, 'not-json');
  assert.match(notjson.ok === false ? notjson.sample ?? '' : '', /Inicia sesión/);
  const empty = mapRows('[]', {}, { format: 'json' });
  assert.equal(empty.ok === false && empty.error, 'empty');
});

test('a CSV printed by a program is read as a sheet', () => {
  const r = mapRows('numero,total,emitida\nF-1,121,2026-11-28\nF-2,242,2026-12-14\n', {}, { format: 'csv' });
  assert.ok(r.ok);
  assert.deepEqual(r.columns.map((c) => c.type), ['text', 'number', 'date']);
});

test('more rows than a page keeps is refused, never cut in silence', () => {
  const many = JSON.stringify(Array.from({ length: 50_001 }, (_, i) => ({ i })));
  const r = mapRows(many, {}, { format: 'json' });
  assert.equal(r.ok === false && r.error, 'too-big');
});

test('text with markup stays text: nothing in the data is read as anything else', () => {
  const r = mapRows(JSON.stringify([{ t: '</script><!--<script>alert(1)</script>' }]), {}, { format: 'json' });
  assert.ok(r.ok);
  assert.equal(r.rows[0]![0], '</script><!--<script>alert(1)</script>');
});

const ventas: SourceData = {
  origin: { kind: 'file', file: 'ventas.xlsx', readAt: '2026-12-15T07:00:00Z', modified: '2026-12-15T06:59:00Z', size: 1, sha256: 'a'.repeat(64) },
  columns: [{ name: 'fecha', type: 'date' }, { name: 'importe', type: 'number' }],
  rows: [['2026-03-02', 150]],
};

test('an old page of one sheet is read as one source', () => {
  const recipe = { template: 'panel', title: 'V', source: { file: 'ventas.xlsx', sheet: 'Pedidos' }, date: 'fecha', tabs: [] };
  assert.deepEqual(sourcesOf(recipe), [{ id: 'sheet', kind: 'file', file: 'ventas.xlsx', sheet: 'Pedidos', date: 'fecha' }]);
  const data: PageData = { sheet: { source: { file: 'ventas.xlsx', readAt: 'r', modified: 'm', size: 1, sha256: 's' }, columns: ventas.columns, rows: ventas.rows } };
  assert.deepEqual(sourceData(data, 'sheet')?.rows, ventas.rows);
  assert.equal(sourceData(data, 'sheet')?.origin.file, 'ventas.xlsx');
});

const panel = (sources: unknown, tabs: unknown[] = [{ id: 'r', title: 'R', blocks: [] }]) => ({ template: 'panel', title: 'P', sources, tabs });

test('each source is checked: its id, its kind, its date, its units and its zone', () => {
  const data: PageData = { sources: { ventas } };
  assert.deepEqual(validateRecipe(panel([{ id: 'ventas', kind: 'file', file: 'ventas.xlsx', date: 'fecha', label: 'Ventas', system: 'Excel', says: 'Lee la hoja de ventas.', units: { importe: { unit: 'EUR', vat: 'excluded' } } }]), data), []);
  const w = validateRecipe(panel([
    { id: 'ventas', kind: 'file', file: 'ventas.xlsx', date: 'importe', time_zone: 'Europe/Madird', units: { importe: { unit: 'euros', vat: 'si' }, nada: { unit: 'EUR' } } },
    { id: 'ventas', kind: 'carta', file: 'x' },
    { kind: 'file', file: 'y' },
  ]), data);
  const at = w.map((x) => `${x.at} ${x.code}`);
  for (const want of [
    'sources[0].date not-date-column',
    'sources[0].time_zone bad-time-zone',
    'sources[0].units.importe.unit bad-value',
    'sources[0].units.importe.vat bad-value',
    'sources[0].units.nada unknown-column',
    'sources[1].id duplicate-source',
    'sources[1].kind bad-value',
    'sources[2].id missing-field',
  ]) assert.ok(at.includes(want), `${want} in:\n${at.join('\n')}`);
});

test('a source without its data says so at its place, and a recipe cannot have both an old and a new source', () => {
  const w = validateRecipe(panel([{ id: 'web', kind: 'file', file: 'web.csv' }]), { sources: {} });
  assert.deepEqual(w.map((x) => [x.at, x.code]), [['sources[0]', 'no-data']]);
  const both = validateRecipe({ ...panel([{ id: 'ventas', kind: 'file', file: 'ventas.xlsx' }]), source: { file: 'v.csv' }, date: 'fecha' }, { sources: { ventas } });
  assert.ok(both.some((x) => x.at === 'source' && x.code === 'two-sources'), JSON.stringify(both));
});

test('VAT included without a rate cannot be taken off later, and is said where it is declared only when a block asks for it', () => {
  const w = validateRecipe(panel([{ id: 'ventas', kind: 'file', file: 'v', units: { importe: { unit: 'EUR', vat: 'included', vat_rate: 2 } } }]), { sources: { ventas } });
  assert.deepEqual(w.map((x) => [x.at, x.code]), [['sources[0].units.importe.vat_rate', 'bad-value']]);
});
