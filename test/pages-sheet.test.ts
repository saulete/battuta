import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readSheetData } from '../src/core/pages/sources/index.ts';
import { writeXlsx } from '../src/system/export/xlsx-write.ts';

const serial = (iso: string) => (Date.parse(`${iso}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86_400_000;
const enc = (s: string) => new TextEncoder().encode(s);

test('an Excel sheet: its header names the columns, dates stay calendar dates, numbers stay numbers', async () => {
  const { data } = writeXlsx([
    { name: 'Notas', rows: [['nada']] },
    { name: 'Pedidos', header: true, rows: [['fecha', 'cliente', 'importe'], [{ n: serial('2026-01-28'), fmt: 'date' }, 'Café Nara', 1234.5], [{ n: serial('2026-12-14'), fmt: 'date' }, 'Hotel Brisa', 80]] },
  ], {});
  const r = await readSheetData('ventas.xlsx', data, 'Pedidos');
  assert.ok(r.ok);
  assert.deepEqual(r.columns, [{ name: 'fecha', type: 'date' }, { name: 'cliente', type: 'text' }, { name: 'importe', type: 'number' }]);
  assert.deepEqual(r.rows, [['2026-01-28', 'Café Nara', 1234.5], ['2026-12-14', 'Hotel Brisa', 80]]);
  assert.equal(r.sheet, 'Pedidos');
  // Without a name, the first visible sheet; a name it does not have lists the ones it has.
  assert.equal((await readSheetData('ventas.xlsx', data)).ok && (await readSheetData('ventas.xlsx', data) as { sheet?: string }).sheet, 'Notas');
  assert.deepEqual(await readSheetData('ventas.xlsx', data, 'Ventas'), { ok: false, error: 'no-sheet', sheets: ['Notas', 'Pedidos'] });
});

test('a CSV with «;» reads decimal commas and grouped thousands; a mixed column is text', async () => {
  const r = await readSheetData('v.csv', enc('﻿fecha;importe;nota\n2026-03-02;1.234,5;12\n2026-03-03;7;n/a\n\n'));
  assert.ok(r.ok);
  assert.deepEqual(r.columns.map((c) => c.type), ['date', 'number', 'text']);
  assert.deepEqual(r.rows, [['2026-03-02', 1234.5, '12'], ['2026-03-03', 7, 'n/a']]);
});

test('names missing or repeated in the header still name every column', async () => {
  const r = await readSheetData('v.csv', enc('a,a,\n1,2,3\n'));
  assert.ok(r.ok);
  assert.deepEqual(r.columns.map((c) => c.name), ['a', 'a (2)', '3']);
});

test('a date that is not one, or a date with its time, is read as written', async () => {
  const r = await readSheetData('v.csv', enc('cuando\n2026-02-30\n2026-02-28 10:30\n'));
  assert.ok(r.ok);
  assert.deepEqual(r.columns[0]!.type, 'text');
  const t = await readSheetData('v.csv', enc('cuando\n2026-02-28 10:30\n2026-03-01\n'));
  assert.ok(t.ok);
  assert.deepEqual(t.rows, [['2026-02-28T10:30'], ['2026-03-01']]);
});

test('what is not a sheet, is empty, too big or broken is refused with its reason', async () => {
  assert.deepEqual(await readSheetData('nota.docx', enc('x')), { ok: false, error: 'format' });
  assert.deepEqual(await readSheetData('v.csv', enc('\n\n')), { ok: false, error: 'empty' });
  assert.deepEqual(await readSheetData('v.xlsx', enc('not a zip')), { ok: false, error: 'unreadable' });
  assert.deepEqual(await readSheetData('v.csv', new Uint8Array(20 * 1024 * 1024 + 1)), { ok: false, error: 'too-big' });
});
