import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { UsageView } from '../src/shared/usage.ts';

/**
 * Uso (spec 6): the figures in sight are compact, and the whole count is in the title of the
 * total, every daily bar and every row. Drawn in jsdom against a fake server; made-up numbers.
 */
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Usage } = await import('../web/src/screens/Usage.tsx');
appState.value = stateOf({ lang: 'es' });

const box = document.createElement('div');
document.body.append(box);
afterEach(async () => { await act(async () => { render(null, box); }); server.calls.length = 0; });

const compact = (n: number) => new Intl.NumberFormat('es', { notation: 'compact', maximumFractionDigits: 1 }).format(n);

const view = (over: Partial<UsageView> = {}): UsageView => ({
  range: 'week', from: 0,
  totals: { costUsd: 3.47, tokens: 1_077_310, turns: 12, unpriced: 0, plan: 0, untokened: 0 },
  byProject: [{ key: '/w/battuta', costUsd: 3.47, tokens: 1_077_310, turns: 12, unpriced: 0, plan: 0, untokened: 0 }],
  bySession: [{ key: 's1', costUsd: 3.47, tokens: 1_077_310, turns: 12, unpriced: 0, plan: 0, untokened: 0 }],
  byProvider: [{ key: 'claude', costUsd: 3.47, tokens: 1_077_310, turns: 12, unpriced: 0, plan: 0, untokened: 0 }, { key: 'openrouter', costUsd: 0, tokens: 222_222, turns: 2, unpriced: 0, plan: 0, untokened: 0 }],
  byAssistant: [], choices: [],
  outside: { tokens: 1_234_567, sessions: 2 },
  bySubagent: [{ key: 'Explore', tokens: 98_765, runs: 3 }],
  series: [
    { at: Date.UTC(2026, 10, 10), tokens: 512_345, costUsd: 1.2, turns: 4, usage: { inputTokens: 100_000, outputTokens: 12_345, cacheReadTokens: 390_000, cacheCreationTokens: 10_000, reasoningTokens: 4_000 }, unknown: 0 },
    { at: Date.UTC(2026, 10, 11), tokens: 564_965, costUsd: 2.27, turns: 8, usage: { inputTokens: 100_000, outputTokens: 14_965, cacheReadTokens: 440_000, cacheCreationTokens: 10_000 }, unknown: 0 },
  ],
  limits: [],
  ...over,
});

async function open() {
  server.routes['GET /api/usage'] = view();
  await act(async () => { render(h(Usage, {}), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}

test('Uso keeps the compact figure in sight and the exact count in the title', async () => {
  await open();
  const titled = (sel: string) => [...box.querySelectorAll(sel)].map((x) => x.getAttribute('title'));

  // The total: «1,1 M» in sight, the whole count a hover away.
  const total = [...box.querySelectorAll('.us-stat .us-big')].find((x) => x.textContent === compact(1_077_310));
  assert.ok(total, 'the total, compact');
  assert.equal(total?.getAttribute('title'), '1.077.310 tokens');

  // Each day, a column: the exact count and its cost in the title, and the chart's name for a screen reader.
  const cols = [...box.querySelectorAll('.us-days .tkcols-col')];
  assert.equal(cols.length, 2);
  assert.match(cols[0]!.getAttribute('title')!, /512\.345 tokens · 1,20\s\$/, 'the day’s cost is back');
  assert.match(box.querySelector('.us-days .tkcols-plot')!.getAttribute('aria-label')!, /1\.077\.310 tokens/);
  assert.equal(box.querySelector('.us-days .tkcols-total')?.getAttribute('title'), '1.077.310 tokens');
  assert.ok(cols[0]!.querySelector('.tkcols-rz'), 'the reasoning slice of the day that reports it');
  assert.equal(cols[1]!.querySelector('.tkcols-rz'), null, 'and none on the day that does not');
  const legend = [...box.querySelectorAll('.us-days .tkcols-legend .tkcols-item')].map((x) => x.textContent ?? '');
  assert.ok(legend.some((x) => x.includes('Entrada')), 'the legend names the parts');
  assert.ok(legend.some((x) => x.includes('Razonamiento')), 'and the reasoning');

  // Every row: the project's, the session's, the provider's and the subagent's.
  assert.deepEqual([...new Set(titled('.us-proj .meta.num[title]'))], ['1.077.310 tokens']);
  assert.deepEqual([...new Set(titled('.us-two .us-ses .meta.num[title]'))], ['1.077.310 tokens']);
  const all = titled('[title$=" tokens"]');
  for (const exact of ['1.077.310 tokens', '222.222 tokens', '98.765 tokens', '1.234.567 tokens']) {
    assert.ok(all.includes(exact), `${exact} is somewhere in a title`);
  }
  // A session's name, cut with «…» in its row, is whole in its tooltip.
  assert.deepEqual(titled('.us-two .us-ses .us-ses-name'), ['s1']);
  // The outside line says it whole too, under its compact sentence.
  assert.equal(box.querySelector('p.meta[title]')?.getAttribute('title'), '1.234.567 tokens');
});

test('the compact figures stay compact in English too', async () => {
  appState.value = stateOf({ lang: 'en' });
  await open();
  const total = [...box.querySelectorAll('.us-stat .us-big')].find((x) => x.textContent === '1.1M');
  assert.ok(total, 'the compact figure with no space');
  assert.equal(total!.getAttribute('title'), '1,077,310 tokens');
  appState.value = stateOf({ lang: 'es' });
});

test('the usage indicator turns amber at 80% and shows ! at the limit', async () => {
  const { limits } = await import('../web/src/usage.ts');
  const { Topbar } = await import('../web/src/shell/Topbar.tsx');
  const five = (utilization: number, status: 'allowed' | 'allowed_warning' | 'rejected' = 'allowed') =>
    [{ type: 'five_hour', status, utilization, resetsAt: Date.now() + 3_600_000, at: Date.now() }];
  const draw = async () => {
    await act(async () => { render(h(Topbar, { onOpenGuide: () => {}, onOpenPalette: () => {} }), box); });
    await act(async () => { await settle(); });
    return box.querySelector<HTMLButtonElement>('.bt-topbar-usage')!;
  };
  try {
    limits.value = five(0.79);
    let usage = await draw();
    assert.ok(!usage.classList.contains('ds-topbar-indicator--warn'), '79 %: plain');
    assert.equal(usage.querySelector('.ds-topbar-count--alert'), null);
    assert.equal(usage.getAttribute('aria-label'), 'Uso · límite de 5 h: 79 %');

    limits.value = five(0.8, 'allowed_warning');
    usage = await draw();
    assert.ok(usage.classList.contains('ds-topbar-indicator--warn'), '80 %: amber');
    assert.equal(usage.querySelector('.ds-topbar-count--alert'), null, 'not at the limit yet: no «!»');

    limits.value = five(1, 'rejected');
    usage = await draw();
    assert.ok(usage.classList.contains('ds-topbar-indicator--warn'), 'at the limit: still amber');
    assert.equal(usage.querySelector('.ds-topbar-count--alert')?.textContent, '!', 'and a «!»');
    assert.equal(usage.getAttribute('aria-label'), 'Uso · límite de 5 h alcanzado', 'said in its name');
  } finally {
    limits.value = [];
  }
});

test('Uso, opened from a project, asks for that folder and leaves out the list of every project', async () => {
  const { projects } = await import('../web/src/sessions.ts');
  const { routeQuery, t } = await import('../web/src/store.ts');
  projects.value = [{ id: 'p1', path: '/w/tienda', name: 'tienda', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: Date.now() }];
  routeQuery.value = new URLSearchParams({ project: 'p1' });
  server.routes['GET /api/usage'] = view({ byProject: [{ key: '/w/tienda', costUsd: 1, tokens: 10, turns: 1, unpriced: 0, plan: 0, untokened: 0 }] });
  await act(async () => { render(h(Usage, {}), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  assert.equal(server.to('GET /api/usage').at(-1)?.query.get('project'), '/w/tienda', 'that project’s turns');
  const select = box.querySelector<HTMLSelectElement>(`select[aria-label="${t.value('usage.projectLabel')}"]`);
  assert.equal(select?.value, 'p1', 'the selector says which project, by its id');
  assert.ok(!(box.textContent ?? '').includes(t.value('usage.byProject')), 'one project: no list of every project');
  routeQuery.value = new URLSearchParams();
  projects.value = [];
});

test('a flat-rate row says «Cuota fija» in its cell, and the whole sentence in its title', async () => {
  const { t } = await import('../web/src/store.ts');
  const flat = { costUsd: 0, tokens: 1_000, turns: 3, unpriced: 0, plan: 3, untokened: 0 };
  server.routes['GET /api/usage'] = view({ byProject: [{ key: '/w/battuta', ...flat }, { key: '/w/tienda', ...flat }], bySession: [{ key: 's1', ...flat }] });
  await act(async () => { render(h(Usage, {}), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  const cells = [...box.querySelectorAll('.us-proj .meta.num, .us-two .us-ses .meta.num')].filter((x) => x.textContent === t.value('cost.planShort'));
  assert.equal(cells.length, 3, 'the short words in the two projects and the session');
  for (const c of cells) assert.equal(c.getAttribute('title'), t.value('cost.plan'), 'the whole sentence a hover away');
  assert.ok(!(box.textContent ?? '').includes(t.value('cost.plan')), 'never the long sentence in a narrow cell');
});
