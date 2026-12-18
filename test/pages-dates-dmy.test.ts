import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mapRows, readSheetData } from '../src/core/pages/sources/index.ts';
import { dayFirstFor } from '../src/shared/pages/sources/typed.ts';
import { sourceLines } from '../web/src/page-engine/origin.ts';
import { pagesT } from '../web/src/page-engine/i18n.ts';
import type { PageFile } from '../src/shared/pages/types.ts';

/**
 * Dates as a Spanish export writes them (`17/10/2026`, `17-10-2026`, `17/10/26`): a day above 12 says
 * the order; a column that never says it is read day first where the language or the zone is
 * European, month first elsewhere, and its source says which. All the data is invented.
 */
const enc = (s: string) => new TextEncoder().encode(s);

test('a CSV of dd/mm/aaaa, dd-mm-aaaa or dd/mm/aa is a column of dates', async () => {
  for (const [csv, first] of [
    ['fecha;tickets\n17/10/2026;50\n01/11/2026;61\n', '2026-10-17'],
    ['fecha,tickets\n17-10-2026,50\n01-11-2026,61\n', '2026-10-17'],
    ['fecha;tickets\n17/10/26;50\n1/11/26;61\n', '2026-10-17'],
  ] as const) {
    const r = await readSheetData('caja.csv', enc(csv), undefined, { dayFirst: false });
    assert.ok(r.ok, csv);
    assert.equal(r.columns[0]!.type, 'date', csv);
    assert.deepEqual(r.rows.map((x) => x[0]), [first, '2026-11-01'], csv);
    // The order was told by the data: nothing assumed, nothing to say.
    assert.equal(r.dateOrder, undefined, csv);
  }
});

test('a month first column (a day above 12 in second place) is read so; one that says both is text', async () => {
  const us = await readSheetData('us.csv', enc('day,n\n10/17/2026,1\n11/01/2026,2\n'), undefined, { dayFirst: true });
  assert.ok(us.ok);
  assert.deepEqual(us.rows.map((x) => x[0]), ['2026-10-17', '2026-11-01']);
  const both = await readSheetData('x.csv', enc('d,n\n13/01/2026,1\n01/13/2026,2\n'));
  assert.ok(both.ok);
  assert.equal(both.columns[0]!.type, 'text');
  const wrong = await readSheetData('x.csv', enc('d,n\n31/02/2026,1\n'));
  assert.ok(wrong.ok);
  assert.equal(wrong.columns[0]!.type, 'text');
});

test('a column that never says its order: day first in Europe or in Spanish, said either way', async () => {
  const csv = enc('fecha;tickets\n05/06/2026;50\n06/06/2026 09:30;61\n');
  const eu = await readSheetData('caja.csv', csv, undefined, { dayFirst: true });
  assert.ok(eu.ok);
  assert.deepEqual(eu.rows.map((x) => x[0]), ['2026-06-05', '2026-06-06T09:30']);
  assert.deepEqual(eu.dateOrder, [{ column: 'fecha', order: 'dmy' }]);
  const us = await readSheetData('caja.csv', csv, undefined, { dayFirst: false });
  assert.ok(us.ok);
  assert.deepEqual(us.rows.map((x) => x[0]), ['2026-05-06', '2026-06-06T09:30']);
  assert.deepEqual(us.dateOrder, [{ column: 'fecha', order: 'mdy' }]);
  // A program's CSV is read the same way.
  const p = mapRows('fecha,n\n05/06/2026,1\n', {}, { format: 'csv', dayFirst: true });
  assert.ok(p.ok);
  assert.deepEqual(p.rows, [['2026-06-05', 1]]);
});

test('day first: Battuta in Spanish, or a zone in Europe', () => {
  assert.equal(dayFirstFor('es', 'America/New_York'), true);
  assert.equal(dayFirstFor('en', 'Europe/London'), true);
  assert.equal(dayFirstFor('en', 'Atlantic/Canary'), true);
  assert.equal(dayFirstFor('en', 'America/New_York'), false);
  assert.equal(dayFirstFor('en', undefined), false);
});

test('the source says the order it took, in the reader\'s language', () => {
  const page = {
    battuta_page: 2,
    recipe: { template: 'panel', title: 'Caja', sources: [{ id: 'caja', kind: 'file', file: 'caja.csv', label: 'Caja' }], tabs: [] },
    data: { sources: { caja: { origin: { kind: 'file', file: 'caja.csv', readAt: '2026-12-16T09:00:00Z', modified: '2026-12-16T09:00:00Z' }, columns: [{ name: 'fecha', type: 'date' }], rows: [['2026-06-05']], dateOrder: [{ column: 'fecha', order: 'dmy' }] } } },
  } as unknown as PageFile;
  assert.equal(sourceLines(page, pagesT('es'))[0]!.note, 'Fechas de «fecha» leídas como día/mes');
  assert.equal(sourceLines(page, pagesT('en'))[0]!.note, 'Dates in «fecha» read as day/month');
});
