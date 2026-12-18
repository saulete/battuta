import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fillDates, maxAgeOf } from '../src/shared/pages/sources/index.ts';
import { validateRecipe } from '../src/shared/pages/validate.ts';
import type { PageData, SourceData } from '../src/shared/pages/types.ts';

// 15 Dec 2026, 23:30 UTC: already the 16th in Madrid.
const NOW = Date.UTC(2026, 11, 15, 23, 30);

test('dates in a call\'s arguments are filled in the page\'s zone, as text or as a number', () => {
  const args = {
    dateRanges: [{ startDate: '{{today-90d}}', endDate: '{{today}}' }],
    desde: '{{year_start-1y|yyyymmdd}}',
    mes: '{{month_start}}',
    unix: '{{today|unix}}',
    texto: 'del {{year_start}} al {{ today }}',
    nada: 'sin fechas',
    n: 3,
  };
  assert.deepEqual(fillDates(args, NOW, 'Europe/Madrid'), {
    dateRanges: [{ startDate: '2026-09-17', endDate: '2026-12-16' }],
    desde: '20250101',
    mes: '2026-12-01',
    unix: Date.UTC(2026, 11, 16) / 1000,
    texto: 'del 2026-01-01 al 2026-12-16',
    nada: 'sin fechas',
    n: 3,
  });
  assert.deepEqual(fillDates({ d: '{{today}}' }, NOW), { d: '2026-12-15' }, 'without a zone, UTC');
  assert.deepEqual(fillDates({ d: '{{today-1m}}' }, Date.UTC(2026, 2, 31, 12), 'UTC'), { d: '2026-02-28' }, 'a month back from the 31st is the last day of that month');
});

test('a source is read again after its max_age (an hour unless said), never more often than every five minutes', () => {
  assert.equal(maxAgeOf({ id: 'a', kind: 'connector' }), 60);
  assert.equal(maxAgeOf({ id: 'a', kind: 'connector', max_age: 1 }), 5);
  assert.equal(maxAgeOf({ id: 'a', kind: 'connector', max_age: 240 }), 240);
});

const web: SourceData = {
  origin: { kind: 'connector', connector: 'ga', tool: 'run_report', readAt: '2026-12-15T06:00:00Z' },
  columns: [{ name: 'fecha', type: 'date' }, { name: 'sesiones', type: 'number' }],
  rows: [['2026-12-01', 10]],
};
const data: PageData = { sources: { web } };
const recipe = (source: Record<string, unknown>) => ({
  template: 'panel', title: 'Web', sources: [{ id: 'web', kind: 'connector', date: 'fecha', ...source }],
  tabs: [{ id: 'web', title: 'Web', blocks: [{ type: 'indicators', items: [{ label: 'Sesiones', measure: { op: 'sum', column: 'sesiones' } }] }] }],
});

test('a connector source names its connector and tool; its arguments never carry a key and its dates are of the known ones', () => {
  const ok = validateRecipe(recipe({ call: { connector: 'ga', tool: 'run_report', arguments: { property: 'properties/1', dateRanges: [{ startDate: '{{today-90d}}', endDate: '{{today}}' }] } }, rows: { at: 'rows' }, max_age: 30 }), data);
  assert.deepEqual(ok, []);
  const w = validateRecipe(recipe({
    call: { connector: 'ga', tool: 7, arguments: { api_key: 'x', filtro: { accessToken: 'y' }, desde: '{{ayer}}', hasta: '{{today+2w}}' }, extra: 1 },
    max_age: 'una hora',
  }), data);
  assert.deepEqual(w.map((x) => `${x.at} ${x.code}`).sort(), [
    'sources[0].call.arguments.api_key key-argument',
    'sources[0].call.arguments.desde bad-placeholder',
    'sources[0].call.arguments.filtro.accessToken key-argument',
    'sources[0].call.arguments.hasta bad-placeholder',
    'sources[0].call.extra unknown-field',
    'sources[0].call.tool bad-type',
    'sources[0].max_age bad-type',
  ]);
  const none = validateRecipe(recipe({ file: 'x.csv' }), data);
  assert.deepEqual(none.map((x) => `${x.at} ${x.code}`).sort(), ['sources[0].call missing-field', 'sources[0].file unknown-field']);
});
