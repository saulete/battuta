import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { tempDir } from './helpers.ts';
import { createPageTool, refreshPage, type CreatePageDeps } from '../src/core/pages/index.ts';
import { readSources, type Approvals, type ConnectorCalls } from '../src/core/pages/sources/index.ts';

type Deps = { connectors: ConnectorCalls; approvals: Approvals };
import { ExportedFiles } from '../src/core/exported-files.ts';
import type { PageFile } from '../src/shared/pages/types.ts';

/** What Google Analytics' `run_report` answers: dimensions and metrics as lists in each row. */
const report = (rows: [string, number][]) => JSON.stringify({
  dimensionHeaders: [{ name: 'date' }], metricHeaders: [{ name: 'sessions', type: 'TYPE_INTEGER' }],
  rows: rows.map(([d, n]) => ({ dimensionValues: [{ value: d }], metricValues: [{ value: String(n) }] })),
  rowCount: rows.length,
});

const SOURCE = {
  id: 'web', kind: 'connector', label: 'Web', system: 'Analytics', says: 'Lee las sesiones de cada día de tu web en Google Analytics.', date: 'fecha',
  call: { connector: 'analytics', tool: 'run_report', arguments: { property_id: '123', date_ranges: [{ start_date: '{{today-30d}}', end_date: '{{today}}' }], dimensions: ['date'], metrics: ['sessions'] } },
  rows: { at: 'rows', columns: [{ name: 'fecha', at: 'dimensionValues.0.value', type: 'date', parse: 'yyyymmdd' }, { name: 'sesiones', at: 'metricValues.0.value', type: 'number' }] },
};
const recipe = (source: Record<string, unknown> = SOURCE) => ({
  template: 'panel', title: 'Web', time_zone: 'Europe/Madrid', sources: [source],
  tabs: [{ id: 'web', title: 'Web · Analytics', blocks: [{ type: 'indicators', items: [{ label: 'Sesiones', measure: { op: 'sum', column: 'sesiones' } }] }] }],
});

/** A grant that answers every source: an approval kept before the test. */
const ANY = '*';

/** A fake of the person's connectors: one read-only tool, the grants it keeps, and every call and card. */
function fake(o: { answer?: () => string | Promise<string>; readOnly?: boolean; card?: 'allow' | 'deny' | 'cancelled' | null; refused?: boolean } = {}) {
  const grants = new Set<string>();
  const calls: Record<string, unknown>[] = [];
  const cards: string[] = [];
  const connectors: ConnectorCalls = {
    describe: async (_w, connector, tool) => (connector === 'analytics' && tool === 'run_report' ? { readOnly: o.readOnly ?? true } : null),
    call: async (_w, _c, _t, input, signal) => {
      calls.push(input);
      if (o.answer) {
        const text = await Promise.race([o.answer(), new Promise<never>((_, no) => signal.addEventListener('abort', () => no(new Error('aborted'))))]);
        return { ok: true, text };
      }
      return { ok: true, text: report([['20261201', 40], ['20261202', 55]]) };
    },
  };
  const approvals: Approvals = {
    approval: (_w, _c, print) => (o.refused ? 'no' : grants.has(print) || grants.has(ANY) ? 'yes' : 'ask'),
    approve: async (_w, _c, print) => { grants.add(print); },
    ...(o.card === null ? {} : { card: async (asked) => { cards.push(...asked.flatMap((x) => x.sources.map((n) => n.says))); return o.card ?? 'allow'; } }),
  };
  const d: Deps = { connectors, approvals };
  return { d, grants, calls, cards };
}

let root: string;
let cleanup: () => Promise<void>;
let cwd: string;
let registry: ExportedFiles;
before(async () => {
  ({ dir: root, cleanup } = await tempDir('pages-conn-'));
  cwd = join(root, 'tienda');
  await mkdir(cwd, { recursive: true });
  registry = new ExportedFiles({ file: join(root, 'exported.json') });
  base = { forbidden: [], trashDir: join(root, 'trash'), now: () => NOW };
});
after(async () => { await cleanup(); });

const NOW = Date.UTC(2026, 11, 15, 7);
const w = () => ({ cwd, projectPath: cwd });
let base: { forbidden: string[]; trashDir: string; now: () => number };

test('a connector source is approved once on a card that says what it reads, with its dates filled in the page\'s zone', async () => {
  const f = fake();
  const r = await readSources({ ...base, ...f.d }, w(), recipe());
  assert.deepEqual(r.problems, {});
  assert.deepEqual(f.cards, ['Lee las sesiones de cada día de tu web en Google Analytics.']);
  assert.deepEqual((f.calls[0] as { date_ranges: unknown }).date_ranges, [{ start_date: '2026-11-15', end_date: '2026-12-15' }]);
  const web = r.data.sources!.web!;
  assert.deepEqual(web.columns, [{ name: 'fecha', type: 'date' }, { name: 'sesiones', type: 'number' }]);
  assert.deepEqual(web.rows, [['2026-12-01', 40], ['2026-12-02', 55]]);
  assert.equal(web.origin.kind, 'connector');
  assert.equal(web.origin.connector, 'analytics');
  // Approved: read again with no card. The tool is what is approved: other arguments, its name or another tool.
  await readSources({ ...base, ...f.d }, w(), recipe(), {}, { force: true });
  assert.equal(f.cards.length, 1);
  await readSources({ ...base, ...f.d }, w(), recipe({ ...SOURCE, label: 'Otra', call: { ...SOURCE.call, arguments: { ...SOURCE.call.arguments, property_id: '999' } } }));
  assert.equal(f.cards.length, 1, 'other arguments of the same tool ask nothing');
  assert.equal((f.calls.at(-1) as { property_id: string }).property_id, '999');
});

test('nothing runs that is not approved: a no on the card, a person\'s no, a tool that changes things, or no one to ask', async () => {
  const no = fake({ card: 'deny' });
  assert.equal((await readSources({ ...base, ...no.d }, w(), recipe())).problems.web?.error, 'denied');
  assert.equal(no.calls.length, 0);
  const refused = fake({ refused: true });
  assert.equal((await readSources({ ...base, ...refused.d }, w(), recipe())).problems.web?.error, 'denied');
  assert.equal(refused.cards.length, 0);
  const writes = fake({ readOnly: false });
  assert.equal((await readSources({ ...base, ...writes.d }, w(), recipe())).problems.web?.error, 'not-read-only');
  assert.equal(writes.cards.length + writes.calls.length, 0, 'not even asked');
  const nobody = fake({ card: null });
  assert.equal((await readSources({ ...base, ...nobody.d }, w(), recipe())).problems.web?.error, 'not-approved');
  assert.equal(nobody.calls.length, 0);
  const other = fake();
  assert.equal((await readSources({ ...base, ...other.d }, w(), recipe({ ...SOURCE, call: { connector: 'analytics', tool: 'borrar' } }))).problems.web?.error, 'no-tool');
  assert.equal((await readSources(base, w(), recipe())).problems.web?.error, 'no-connectors');
});

test('opened again, a source is read only after its max_age; asked now, always; the same answer makes no new version', async () => {
  const f = fake();
  const first = await readSources({ ...base, ...f.d }, w(), recipe());
  const asked = new Map<string, number>();
  const at = (min: number) => ({ ...base, now: () => NOW + min * 60_000, ...f.d });
  const young = await readSources(at(30), w(), recipe(), first.data, { asked, page: 'p' });
  assert.equal(f.calls.length, 1, 'under an hour: not asked');
  assert.equal(young.changed, false);
  const same = await readSources(at(61), w(), recipe(), first.data, { asked, page: 'p' });
  assert.equal(f.calls.length, 2);
  assert.equal(same.changed, false, 'the same answer: no new version');
  await readSources(at(90), w(), recipe(), first.data, { asked, page: 'p' });
  assert.equal(f.calls.length, 2, 'asked 29 minutes ago: not asked again');
  await readSources(at(91), w(), recipe(), first.data, { asked, page: 'p', force: true });
  assert.equal(f.calls.length, 3, '«Poner al día ahora» asks whatever its age');
});

test('on another day a source is read again and its day moves, even with the same answer: «today» is never the day before', async () => {
  const f = fake();
  const first = await readSources({ ...base, ...f.d }, w(), recipe());
  const asked = new Map<string, number>();
  const at = (iso: string) => ({ ...base, now: () => Date.parse(iso), ...f.d });
  // 23:30 in Madrid: still its day, and the same answer changes nothing.
  const night = await readSources(at('2026-12-15T22:30:00Z'), w(), recipe(), first.data, { asked, page: 'p' });
  assert.equal(night.changed, false);
  assert.equal(f.calls.length, 2);
  // 00:10 in Madrid, 40 minutes after it was asked: another day.
  const next = await readSources(at('2026-12-15T23:10:00Z'), w(), recipe(), night.data, { asked, page: 'p' });
  assert.equal(f.calls.length, 3, 'asked, though its max_age has not passed');
  assert.equal(next.changed, true);
  assert.equal(next.data.sources!.web!.origin.readAt, '2026-12-15T23:10:00.000Z');
  assert.deepEqual(next.data.sources!.web!.rows, first.data.sources!.web!.rows);
  // Once a day: the rest of it goes by its max_age and its answer, as always.
  assert.equal((await readSources(at('2026-12-15T23:40:00Z'), w(), recipe(), next.data, { asked, page: 'p' })).changed, false);
  assert.equal(f.calls.length, 3);
  assert.equal((await readSources(at('2026-12-16T10:00:00Z'), w(), recipe(), next.data, { asked, page: 'p' })).changed, false);
  assert.equal(f.calls.length, 4);
  // One that fails on the new day keeps the day it has: its rows are of then.
  const bad = fake({ answer: () => 'Internal error' });
  bad.grants.add(ANY);
  const failed = await readSources({ ...at('2026-12-17T10:00:00Z'), ...bad.d }, w(), recipe(), next.data, { asked, page: 'p' });
  assert.equal(failed.problems.web?.error, 'not-json');
  assert.equal(failed.data.sources!.web!.origin.readAt, '2026-12-15T23:10:00.000Z');
});

test('the day is the source\'s own: midnight in Madrid is not another day for one counted in Los Angeles', async () => {
  const f = fake();
  const la = recipe({ ...SOURCE, time_zone: 'America/Los_Angeles' });
  const first = await readSources({ ...base, ...f.d }, w(), la);
  assert.equal((await readSources({ ...base, now: () => Date.parse('2026-12-16T01:00:00Z'), ...f.d }, w(), la, first.data)).changed, true, 'read on the 14th there, now the 15th');
  const again = await readSources({ ...base, now: () => Date.parse('2026-12-15T18:00:00Z'), ...f.d }, w(), la);
  assert.equal((await readSources({ ...base, now: () => Date.parse('2026-12-15T23:30:00Z'), ...f.d }, w(), la, again.data)).changed, false);
});

test('a connector that fails, answers wrong or does not answer keeps the source\'s last rows and says why', async () => {
  const ok = fake();
  const first = await readSources({ ...base, ...ok.d }, w(), recipe());
  for (const [answer, error] of [[() => 'Internal error', 'not-json'], [() => JSON.stringify({ error: 'quota' }), 'no-list']] as const) {
    const f = fake({ answer });
    f.grants.add(ANY);
    const r = await readSources({ ...base, ...f.d }, w(), recipe(), first.data, { force: true });
    assert.equal(r.problems.web?.error, error);
    assert.deepEqual(r.data.sources!.web!.rows, first.data.sources!.web!.rows, 'its last rows stay');
  }
  const failing: Deps = { connectors: { ...ok.d.connectors, call: async () => ({ ok: false, error: 'quota exceeded' }) }, approvals: { ...ok.d.approvals, approval: () => 'yes' } };
  const r = await readSources({ ...base, ...failing }, w(), recipe(), first.data, { force: true });
  assert.deepEqual(r.problems.web, { error: 'call-failed', detail: 'quota exceeded' });
});

test('create_page reads a connector source through its card, and a page opened later reads it with no card and no session', async () => {
  const f = fake();
  const deps = (d: Deps): CreatePageDeps => ({
    ...base, where: () => ({ cwd, projectPath: cwd, permissionMode: 'default' }), registry,
    toTrash: async () => {}, deliver: async () => ({ kept: 'kept', id: 'd1' }), ...d,
  });
  const made = await createPageTool(deps(f.d)).run({ path: 'web.page.json', recipe: recipe() });
  const text = typeof made === 'string' ? made : made.text;
  assert.match(text, /2 row\(s\) of «web»/);
  assert.equal(f.cards.length, 1);
  const path = join(cwd, 'web.page.json');
  const page = JSON.parse(await readFile(path, 'utf8')) as PageFile;
  assert.equal(page.battuta_page, 2);
  // Opened two hours later, from Entregables: the connector is asked again, with no card.
  const { card: _card, ...noCard } = f.d.approvals;
  const later = { ...base, now: () => NOW + 2 * 3600_000, connectors: f.d.connectors, approvals: noCard, registry, keep: async () => {} };
  const r = await refreshPage(later, { id: 'd1', path, cwd, projectPath: cwd, copy: await readFile(path) });
  assert.equal(f.calls.length, 2);
  assert.equal(f.cards.length, 1);
  assert.equal(r.state, 'fresh', 'the same answer: nothing new');
  const denied = await createPageTool(deps(fake({ card: 'deny' }).d)).run({ path: 'no.page.json', recipe: recipe() });
  assert.match(typeof denied === 'string' ? denied : denied.text, /source «web»: the person said no to it/);
});

test('try_source reads one source and shows its columns and first rows or, when no rows came out, what the connector answered; it writes nothing', async () => {
  const f = fake();
  const deps: CreatePageDeps = {
    ...base, where: () => ({ cwd, projectPath: cwd, permissionMode: 'plan' }), registry,
    toTrash: async () => {}, ...f.d,
  };
  const { rows: _rows, ...raw } = SOURCE;
  const seen = await createPageTool(deps).run({ try_source: raw, recipe: { time_zone: 'Europe/Madrid' } });
  const text = typeof seen === 'string' ? seen : seen.text;
  // Google's answer has its list under `rows`: the session sees where, and the answer itself.
  assert.match(text, /there is no list at `rows\.at`; at the top there is: dimensionHeaders, metricHeaders, rows, rowCount/);
  assert.match(text, /What it answered:\n\[External content from source «web»[^\n]*\n\{"dimensionHeaders"/);
  assert.equal(f.cards.length, 1, 'the card, even in plan mode: it only reads');
  // The rows written after it read the same thing: approved already, no second card.
  const typed = await createPageTool(deps).run({ try_source: SOURCE });
  assert.match(typeof typed === 'string' ? typed : typed.text, /columns: fecha \(date\), sesiones \(number\)/);
  assert.equal(f.cards.length, 1);
  const unsaid = await createPageTool(deps).run({ try_source: { ...SOURCE, says: '' } });
  assert.match(typeof unsaid === 'string' ? unsaid : unsaid.text, /give it `label` and `says`/);
  const bad = fake({ answer: () => 'Internal error' });
  bad.grants.add(ANY);
  const failed = await createPageTool({ ...deps, ...bad.d }).run({ try_source: SOURCE });
  assert.match(typeof failed === 'string' ? failed : failed.text, /it is not JSON[\s\S]*What it answered[\s\S]*Internal error/);
});

test('a connector that answers no rows has no data for the period, which is no failure; a path written wrong at first still is', async () => {
  const f = fake();
  const first = await readSources({ ...base, ...f.d }, w(), recipe());
  // Google leaves `rows` out when the period has none.
  const none = fake({ answer: () => JSON.stringify({ dimensionHeaders: [{ name: 'date' }], metricHeaders: [{ name: 'sessions' }], rowCount: 0 }) });
  none.grants.add(ANY);
  const r = await readSources({ ...base, ...none.d }, w(), recipe(), first.data, { force: true });
  assert.deepEqual(r.problems, {});
  assert.equal(r.changed, true);
  assert.deepEqual(r.data.sources!.web!.rows, []);
  assert.deepEqual(r.data.sources!.web!.columns, [{ name: 'fecha', type: 'date' }, { name: 'sesiones', type: 'number' }]);
  const listed = fake({ answer: () => JSON.stringify({ rows: [] }) });
  listed.grants.add(ANY);
  assert.deepEqual((await readSources({ ...base, ...listed.d }, w(), recipe())).problems, {}, 'an empty list, even the first time');
  const typo = fake({ answer: () => JSON.stringify({ rowCount: 0 }) });
  typo.grants.add(ANY);
  assert.equal((await readSources({ ...base, ...typo.d }, w(), recipe())).problems.web?.error, 'no-list', 'never read before: a missing list is still said');
});
