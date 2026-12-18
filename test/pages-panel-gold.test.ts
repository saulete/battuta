import './web-dom.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { settle } from './web-dom.ts';
import { GOLD_CASES } from './panel-gold-cases.ts';
import type { PageFile } from '../src/shared/pages/types.ts';

/**
 * A panel written before periods, comparisons and series computes and draws exactly as it did: the
 * figures of every block (with no filter, with months, with a column chosen) and the whole box of
 * every tab, kept in `fixtures/pages/panel-gold.json`. `BATTUTA_GOLD_WRITE=1` writes it again; that
 * is done only when a change of what an old panel shows is wanted, and said in its pull request.
 */

const { PageApp } = await import('../web/src/page-engine/PageApp.tsx');
const { pagesT } = await import('../web/src/page-engine/i18n.ts');
const { validatePage } = await import('../src/shared/pages/validate.ts');
const { PanelQuery, AGE_BUCKETS } = await import('../src/shared/pages/templates/panel/index.ts');
const { render, h: hp } = await import('preact');
const { act } = await import('preact/test-utils');
type VNode = import('preact').VNode;
const h = hp as unknown as (type: unknown, props: unknown, ...children: unknown[]) => VNode;
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any -- recipes read as written, whatever their shape

const FILE = new URL('./fixtures/pages/panel-gold.json', import.meta.url);

/** Every figure the blocks of a panel ask its query for, under one choice of filters. */
function figures(page: PageFile, chosen: { choice: Record<string, string | null>; from: number; to: number }): unknown {
  const q = new PanelQuery(page.recipe, page.data);
  const out: unknown[] = [];
  for (const tab of page.recipe.tabs as Any[]) {
    const t: string | undefined = typeof tab.source === 'string' ? tab.source : undefined;
    if (tab.count) out.push(['count', tab.id, q.value(tab.count, chosen, 'current', t)]);
    for (const b of (tab.blocks ?? []) as Any[]) {
      const one = (m: Any) => [q.value(m, chosen, 'current', t), q.value(m, chosen, 'previous', t), q.byMonth(m, chosen, 'current', t), q.byMonth(m, chosen, 'previous', t)];
      if (b.type === 'indicators') out.push([b.type, b.items.map((it: Any) => [one(it.measure), it.of ? q.value(it.of.measure, chosen, 'current', t) : null])]);
      if (b.type === 'funnel') out.push([b.type, b.steps.map((s: Any) => q.value(s.measure, chosen, 'current', t))]);
      if (b.type === 'highlights') out.push([b.type, one(b.measure), b.column ? [q.byColumn(b.measure, b.column, chosen, 'current', t), q.byColumn(b.measure, b.column, chosen, 'previous', t)] : null]);
      if (b.type === 'table') {
        const first = b.measures[0].measure;
        const groups = q.byColumn(first, b.column, chosen, 'current', t);
        out.push([b.type, b.title, groups, q.byColumn(first, b.column, chosen, 'previous', t),
          b.measures.map((m: Any) => groups.map((g) => q.valueAt(m.measure, b.column, g.key, chosen, 'current', t)))]);
      }
      if (b.type === 'rows') out.push([b.type, b.title, q.q(q.sourceOf({ op: 'count', ...(b.source ? { source: b.source } : {}) } as never, t))?.listed(chosen, b.where).length ?? null]);
      if (b.type !== 'chart') continue;
      for (const m of (b.series ? b.series.map((x: Any) => x.measure) : [b.measure]) as Any[]) {
        if (b.by === 'month') out.push(['chart', b.title, q.byMonth(m, chosen, 'current', t), q.byMonth(m, chosen, 'previous', t)]);
        if (b.by === 'weekday') out.push(['chart', b.title, q.byWeekday(m, chosen, 'current', t), q.byWeekday(m, chosen, 'previous', t)]);
        if (b.by === 'day') out.push(['chart', b.title, q.byDay(m, chosen, t)]);
        if (b.by === 'column') out.push(['chart', b.title, q.byColumn(m, b.column, chosen, 'current', t), q.byColumn(m, b.column, chosen, 'previous', t)]);
        if (b.by === 'age') out.push(['chart', b.title, q.byAge(m as never, b.column, b.buckets ?? [...AGE_BUCKETS], chosen, t)]);
      }
    }
  }
  return out;
}

/** The choices the figures are kept under: none, some months, and the first value of each column filtered. */
function choices(page: PageFile): { name: string; chosen: { choice: Record<string, string | null>; from: number; to: number } }[] {
  const q = new PanelQuery(page.recipe, page.data);
  const last = Number(q.period()?.last.slice(5, 7) ?? 12);
  const out = [{ name: 'all', chosen: { choice: {}, from: 1, to: last } }, { name: 'months 2–6', chosen: { choice: {}, from: 2, to: 6 } }];
  for (const f of (page.recipe.filters ?? []) as Any[]) {
    if (f.type !== 'choice') continue;
    const v = q.values(f.column)[0];
    if (v !== undefined) out.push({ name: `${f.column}=${v}`, chosen: { choice: { [f.column]: v }, from: 1, to: last } });
  }
  return out;
}

/** The box of every tab as drawn, then the first tab with its first column filter on and «Desde» on February. */
async function drawings(page: PageFile): Promise<Record<string, string>> {
  document.body.innerHTML = '';
  const root = document.createElement('div');
  document.body.append(root);
  const { page: ok, warnings } = validatePage(page);
  await act(() => { render(h(PageApp, { page: ok, warnings, tr: pagesT('es'), lang: 'es' }), root); });
  await settle();
  const out: Record<string, string> = {};
  const tabs = (page.recipe.tabs as Any[]).map((t) => t.id as string);
  for (const id of tabs) {
    const button = root.querySelector(`[role="tab"][id$="-${id}"]`) as HTMLElement | null;
    if (button) { await act(() => { button.click(); }); await settle(); }
    out[id] = root.innerHTML;
  }
  const first = root.querySelector(`[role="tab"][id$="-${tabs[0]}"]`) as HTMLElement | null;
  if (first) { await act(() => { first.click(); }); await settle(); }
  for (const s of Array.from(root.querySelectorAll<HTMLSelectElement>('.ds-filter-bar select'))) {
    const label = root.querySelector(`label[for="${s.id}"]`)?.textContent ?? '';
    const pick = label === 'Desde' ? '2' : label === 'Hasta' ? null : s.options[1]?.value;
    if (!pick) continue;
    s.value = pick;
    await act(() => { s.dispatchEvent(new Event('change', { bubbles: true })); });
  }
  await settle();
  out.filtered = root.innerHTML;
  await act(() => { render(null, root); });
  return out;
}

const gold: Record<string, unknown> = {};
for (const c of GOLD_CASES) {
  test(`an old panel computes and draws as it did: ${c.name}`, async () => {
    const page = c.page();
    const now = {
      warnings: validatePage(page).warnings,
      figures: Object.fromEntries(choices(page).map((x) => [x.name, figures(page, x.chosen)])),
      drawings: await drawings(page),
    };
    // Numbers through JSON, as they are kept.
    const got = JSON.parse(JSON.stringify(now)) as Any;
    if (process.env.BATTUTA_GOLD_WRITE === '1') { gold[c.name] = got; return; }
    const want = (JSON.parse(readFileSync(FILE, 'utf8')) as Any)[c.name];
    assert.ok(want, `no golden copy for «${c.name}»: write it with BATTUTA_GOLD_WRITE=1`);
    assert.deepEqual(got.warnings, want.warnings);
    assert.deepEqual(got.figures, want.figures);
    for (const k of Object.keys(want.drawings)) assert.equal(got.drawings[k], want.drawings[k], `the «${k}» tab of «${c.name}» is drawn as before`);
  });
}

test('the golden copy is written when asked', { skip: process.env.BATTUTA_GOLD_WRITE !== '1' }, () => {
  // A case to a line: small enough to keep, and a change shows as the case it is in.
  writeFileSync(FILE, `{\n${Object.entries(gold).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n')}\n}\n`);
});
