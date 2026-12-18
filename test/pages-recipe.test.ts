import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validatePage, validateRecipe, warningsAt } from '../src/shared/pages/validate.ts';
import { warningText } from '../src/shared/pages/warning-text.ts';
import { change } from '../src/shared/pages/templates/panel/query.ts';
import { PanelQuery } from '../src/shared/pages/templates/panel/panel-query.ts';
import { pageFormat } from '../src/shared/pages/templates/panel/format.ts';
import type { PageData, SheetData } from '../src/shared/pages/types.ts';

const sheet: SheetData = {
  source: { file: 'ventas.xlsx', readAt: '2026-12-15T07:00:00Z', modified: '2026-12-15T06:59:00Z', size: 10, sha256: 'a'.repeat(64) },
  columns: [{ name: 'fecha', type: 'date' }, { name: 'cliente', type: 'text' }, { name: 'importe', type: 'number' }],
  rows: [
    ['2025-03-10', 'Café Nara', 100], ['2025-12-20', 'Café Nara', 999], ['2025-12-10', 'Hotel Brisa', 50],
    ['2026-03-02', 'Café Nara', 150], ['2026-06-15', 'Hotel Brisa', 400], ['2026-12-14', 'Café Nara', 80],
  ],
};
const data: PageData = { sheet };
const panel = (over: Record<string, unknown> = {}, blocks: unknown[] = []) => ({
  template: 'panel', title: 'Ventas', source: { file: 'ventas.xlsx' }, date: 'fecha',
  tabs: [{ id: 'resumen', title: 'Resumen', blocks }], ...over,
});

test('a good panel recipe has no warnings', () => {
  const r = panel({ filters: [{ type: 'choice', column: 'cliente', label: 'Cliente' }, { type: 'months' }], time_zone: 'Europe/Madrid' }, [
    { type: 'indicators', items: [{ label: 'Ventas', measure: { op: 'sum', column: 'importe' }, format: 'money' }, { label: 'Pedidos', measure: { op: 'count' } }] },
    { type: 'chart', title: 'Por mes', form: 'columns', by: 'month', measure: { op: 'sum', column: 'importe' }, compare: true },
    { type: 'table', title: 'Clientes', column: 'cliente', measures: [{ label: 'Ventas', measure: { op: 'sum', column: 'importe' }, bar: true }], share: true },
    { type: 'highlights', measure: { op: 'sum', column: 'importe' }, column: 'cliente' },
    { type: 'text', text: '**Hola**' },
  ]);
  assert.deepEqual(validateRecipe(r, data), []);
});

test('a block written wrong is warned at its place, with its title, and the rest stays', () => {
  const w = validateRecipe(panel({}, [
    { type: 'chart', title: 'Por zona', form: 'donut', by: 'column', column: 'zona', measure: { op: 'sum', column: 'cliente' }, colour: 'red' },
    { type: 'grafico' },
    { type: 'text', text: 'bien' },
  ]), data);
  const at = (p: string) => w.filter((x) => x.at === p).map((x) => x.code);
  assert.deepEqual(at('tabs[0].blocks[0].column'), ['unknown-column']);
  assert.deepEqual(at('tabs[0].blocks[0].measure.column'), ['not-number-column']);
  assert.deepEqual(at('tabs[0].blocks[0].colour'), ['unknown-field']);
  assert.deepEqual(at('tabs[0].blocks[1].type'), ['unknown-block']);
  assert.equal(warningsAt(w, 'tabs[0].blocks[2]').length, 0);
  assert.equal(warningsAt(w, 'tabs[0].blocks[0]').length, 3);
  const said = warningText(w.find((x) => x.code === 'unknown-column')!);
  assert.match(said, /^tabs\[0\]\.blocks\[0\]\.column \(«Por zona»\): the sheet has no column «zona»; its columns are: fecha, cliente, importe$/);
});

test('a form that cannot show that grouping is said', () => {
  const w = validateRecipe(panel({}, [{ type: 'chart', title: 'Días', form: 'calendar', by: 'month', measure: { op: 'count' } }]), data);
  assert.deepEqual(w.map((x) => [x.at, x.code]), [['tabs[0].blocks[0].by', 'bad-value']]);
});

test('a time zone written wrong is said, never read as UTC', () => {
  const w = validateRecipe(panel({ time_zone: 'Europe/Madird' }), data);
  assert.deepEqual(w.map((x) => [x.at, x.code]), [['time_zone', 'bad-time-zone']]);
});

test('the common part is checked apart from the panel: a template that brings its own data needs no source', () => {
  const w = validateRecipe({ template: 'persona', title: 'Ana', tabs: [] }, {});
  assert.deepEqual(w.map((x) => x.code), ['unknown-template']);
  // Without a sheet, the panel says it once at its source, not once per column.
  const noSheet = validateRecipe(panel({}, [{ type: 'chart', title: 'x', form: 'columns', by: 'month', measure: { op: 'sum', column: 'importe' } }]), {});
  assert.deepEqual(noSheet.map((x) => x.code), ['no-sheet']);
});

test('a page fits inside a tab of another, its tabs a second level; a third level is refused', () => {
  const inner = panel({ title: 'Dentro' }, [{ type: 'text', text: 'x' }]);
  assert.deepEqual(validateRecipe(panel({ tabs: [{ id: 'a', title: 'A', page: inner }] }), data), []);
  const deeper = panel({ tabs: [{ id: 'a', title: 'A', page: panel({ tabs: [{ id: 'b', title: 'B', page: inner }] }) }] });
  assert.deepEqual(validateRecipe(deeper, data).map((x) => [x.at, x.code]), [['tabs[0].page.tabs[0].page', 'too-deep']]);
  const both = validateRecipe(panel({ tabs: [{ id: 'a', title: 'A', blocks: [], page: inner }, { id: 'a', title: 'B', blocks: [] }] }), data);
  assert.deepEqual(both.map((x) => [x.at, x.code]), [['tabs[0]', 'tab-content'], ['tabs[1].id', 'duplicate-tab']]);
});

test('a file that is not a page, or of a newer format, is said', () => {
  assert.equal(validatePage({ hello: 1 }).page, null);
  const newer = validatePage({ battuta_page: 9, recipe: panel(), data });
  assert.equal(newer.warnings[0]!.code, 'newer-format');
});

const all = { choice: {}, from: 1, to: 12 };
const sum = { op: 'sum' as const, column: 'importe' };

test('the period is the latest year, compared with the year before up to the same day', () => {
  const q = new PanelQuery(panel(), data);
  assert.deepEqual(q.period(), { year: 2026, last: '2026-12-14', cut: '12-14', running: 12 });
  assert.equal(q.value(sum, all), 630);
  // 20 December 2025 is after the cut: not compared with a year that has not reached it.
  assert.equal(q.value(sum, all, 'previous'), 150);
  assert.deepEqual(q.byMonth(sum, { ...all, from: 3, to: 6 }), [150, null, null, 400]);
  assert.equal(change(630, 150), 3.2);
  assert.equal(change(1, 0), null);
});

test('filters by a column and by months; a filter that leaves nothing measures nothing', () => {
  const q = new PanelQuery(panel(), data);
  assert.deepEqual(q.values('cliente'), ['Café Nara', 'Hotel Brisa']);
  assert.equal(q.value(sum, { choice: { cliente: 'Hotel Brisa' }, from: 1, to: 12 }), 400);
  assert.equal(q.value(sum, { choice: { cliente: 'Nadie' }, from: 1, to: 12 }), null);
  assert.equal(q.value({ op: 'count' }, { choice: {}, from: 7, to: 11 }), null);
  assert.deepEqual(q.byColumn(sum, 'cliente', all).map((g) => g.key), ['Hotel Brisa', 'Café Nara']);
});

test('every day up to the last one, Monday first in the weekdays', () => {
  const q = new PanelQuery(panel(), data);
  const days = q.byDay(sum, { choice: {}, from: 12, to: 12 });
  assert.equal(days.length, 14);
  assert.deepEqual(days.at(-1), { date: '2026-12-14', value: 80 });
  assert.equal(days[0]!.value, null);
  // 2 March, 15 June and 14 December 2026 are Mondays; nothing on Tuesday.
  assert.deepEqual(q.byWeekday(sum, all).slice(0, 2), [630, null]);
});

test('figures are written in the reader\'s language and never part from their sign', () => {
  const es = pageFormat('es');
  assert.equal(es.value(4136, 'money'), '4.136 €');
  assert.equal(es.value(2.21, 'money'), '2,21 €');
  assert.equal(es.change(0.162), '+16,2 %');
  assert.equal(es.value(0.826, 'percent'), '82,6 %');
  assert.match(es.axis(60_000, 'money'), /^60 mil €$/);
  const en = pageFormat('en');
  assert.equal(en.value(4136, 'money'), '€4,136');
  assert.equal(en.change(-0.078), '-7.8%');
});

test('each built-in template says the application it belongs to, a module that needs Páginas; Battuta never reads it from the name', async () => {
  const { templates, appOfTemplate, addTemplates } = await import('../src/shared/pages/templates/index.ts');
  const { BUILT_IN_PAGE_APPS } = await import('../src/shared/pages/template.ts');
  const { moduleDef } = await import('../src/shared/modules.ts');
  for (const t of templates()) {
    assert.ok((BUILT_IN_PAGE_APPS as readonly string[]).includes(t.app), `${t.name}: ${t.app}`);
    assert.ok(moduleDef(t.app)?.requires?.includes('pages'), `${t.app} is a module on pages`);
  }
  assert.equal(appOfTemplate('panel'), 'dashboards');
  assert.equal(appOfTemplate('example-notes'), null, 'an installed app\'s template is known once its app is taken');
  // Taken as Battuta takes it at start: its module and its templates come with it, as its own.
  const { prepareApps } = await import('../src/wiring/apps.ts');
  const example = (await import('node:url')).fileURLToPath(new URL('./fixtures/apps/example', import.meta.url));
  await prepareApps({ env: { BATTUTA_APP_PATHS: example }, extensionApps: [], outside: [], extensionRoutes: [] });
  const own = await import('./fixtures/apps/example/templates/index.ts');
  assert.equal(addTemplates('example', own.templates), null);
  assert.equal(appOfTemplate('example-notes'), 'example');
  assert.ok(moduleDef('example')?.app, 'its module, from its manifest');
  assert.equal(appOfTemplate('panels'), null, 'a name like a template is not one');
  assert.equal(appOfTemplate(undefined), null);
});
