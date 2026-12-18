import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { UsageView, UsageRow, LimitView } from '../src/shared/usage.ts';

/**
 * Uso with more than one assistant: the selectors and «Por asistente» only when the data has
 * more than one; the providers of the assistant chosen; the plan limits as Claude Code's, gone when
 * another assistant is chosen; and a cost or a token count that is not known said so, never a zero.
 */
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, routeQuery, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Usage } = await import('../web/src/screens/Usage.tsx');
appState.value = stateOf({ lang: 'es' });

const box = document.createElement('div');
document.body.append(box);
afterEach(async () => { await act(async () => { render(null, box); }); server.calls.length = 0; routeQuery.value = new URLSearchParams(); appState.value = stateOf({ lang: 'es' }); });

const row = (key: string, o: Partial<UsageRow> = {}): UsageRow => ({ key, costUsd: 1, tokens: 1000, turns: 2, unpriced: 0, plan: 0, untokened: 0, ...o });
const limit: LimitView = { type: 'five_hour', status: 'allowed', resetsAt: null, utilization: 0.4, at: 0 };
const view = (over: Partial<UsageView> = {}): UsageView => ({
  range: 'week', from: 0, totals: { costUsd: 1, tokens: 1000, turns: 2, unpriced: 0, plan: 0, untokened: 0 },
  byProject: [row('/w/x')], bySession: [row('s1')], byProvider: [row('claude')], byAssistant: [row('claude-code')],
  choices: [{ assistant: 'claude-code', provider: 'claude' }],
  outside: { tokens: 0, sessions: 0 }, bySubagent: [], series: [], limits: [limit], ...over,
});
const two: Partial<UsageView> = {
  byAssistant: [row('claude-code'), row('opencode', { costUsd: 0, unpriced: 2 })],
  byProvider: [row('claude'), row('openrouter'), row('opencode', { costUsd: 0 })],
  choices: [{ assistant: 'claude-code', provider: 'claude' }, { assistant: 'claude-code', provider: 'openrouter' }, { assistant: 'opencode', provider: 'opencode' }, { assistant: 'opencode', provider: 'openrouter' }],
};

async function open(v: UsageView) {
  server.routes['GET /api/usage'] = v;
  await act(async () => { render(h(Usage, {}), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
const text = () => box.textContent ?? '';
const options = (sel: string) => [...box.querySelectorAll<HTMLOptionElement>(`${sel} option`)].map((o) => o.textContent);

test('short questions are their own list, one row per caller, and not sessions to open', async () => {
  await open(view({ byShort: [row('mail'), row('automation', { costUsd: 0, plan: 1 })] }));
  const section = [...box.querySelectorAll('section.us-list')].find((s) => s.textContent?.includes(t.value('usage.shortQuestions')));
  assert.ok(section, 'the list is there');
  assert.ok(section!.textContent!.includes('mail'), 'each caller by name');
  assert.ok(section!.textContent!.includes('automation'));
  assert.ok(section!.textContent!.includes(t.value('usage.shortNote')), 'it says they are not sessions');
  assert.equal(section!.querySelector('button'), null, 'nothing to open');
});

test('with one assistant nothing new shows: no selector, no list by assistant; the limits are Claude Code\'s', async () => {
  await open(view());
  assert.equal(box.querySelector('.us-assistant'), null);
  assert.equal(box.querySelector('.us-provider'), null, 'one provider: nothing to choose');
  await open(view({ choices: [{ assistant: 'claude-code', provider: 'claude' }, { assistant: 'claude-code', provider: 'openrouter' }], byProvider: [row('claude'), row('openrouter')] }));
  assert.equal(box.querySelector('.us-provider'), null, 'one assistant on two providers: still nothing new (its list by provider was already there)');
  assert.ok(!text().includes(t.value('usage.byAssistant')));
  assert.ok(text().includes('Límites del plan de Claude Code'), 'the limits say whose they are');
  assert.ok(!text().includes('Claude Code ·'), 'no assistant tag on the sessions');
});

test('with two assistants: the selectors, «Por asistente», and the sessions say whose they are', async () => {
  const { sessions } = await import('../web/src/sessions.ts');
  sessions.value = [{ id: 's1', name: 'Una', assistant: 'opencode', projectPath: '/w/x' } as never];
  await open(view(two));
  assert.deepEqual(options('.us-assistant'), ['Todos los asistentes', 'Claude Code', 'OpenCode']);
  assert.deepEqual(options('.us-provider'), ['Todos los proveedores', 'claude', 'opencode', 'openrouter']);
  assert.ok(text().includes(t.value('usage.byAssistant')));
  assert.ok(box.querySelector('.us-two .us-ses')?.textContent?.includes('OpenCode'), 'the session row names its assistant');
  sessions.value = [];
});

test('one assistant chosen: asked by the address, its providers only, and the plan limits gone with another one', async () => {
  routeQuery.value = new URLSearchParams({ assistant: 'opencode' });
  await open(view({ ...two, limits: [limit] }));
  assert.equal(server.to('GET /api/usage').at(-1)?.query.get('assistant'), 'opencode');
  assert.equal(box.querySelector<HTMLSelectElement>('.us-assistant')?.value, 'opencode');
  assert.deepEqual(options('.us-provider'), ['Todos los proveedores', 'opencode', 'openrouter'], 'the providers of OpenCode');
  assert.ok(!text().includes('Límites del plan'), 'OpenCode has no plan limits: not shown, not empty');
  assert.equal(box.querySelector('.us-stat.bad, .us-limit'), null);
});

test('a provider in the address with one assistant still has its selector, to take it away', async () => {
  routeQuery.value = new URLSearchParams({ provider: 'openrouter' });
  await open(view({ choices: [{ assistant: 'claude-code', provider: 'claude' }, { assistant: 'claude-code', provider: 'openrouter' }] }));
  assert.equal(box.querySelector<HTMLSelectElement>('.us-provider')?.value, 'openrouter');
  assert.equal(box.querySelector('.us-assistant'), null);
});

test('a provider chosen goes in the address, with the assistant kept', async () => {
  routeQuery.value = new URLSearchParams({ assistant: 'opencode', provider: 'openrouter' });
  await open(view(two));
  const q = server.to('GET /api/usage').at(-1)?.query;
  assert.equal(q?.get('assistant'), 'opencode');
  assert.equal(q?.get('provider'), 'openrouter');
  assert.equal(box.querySelector<HTMLSelectElement>('.us-provider')?.value, 'openrouter');
});

test('what has no known price or no tokens is said, never a zero', async () => {
  await open(view({
    ...two,
    totals: { costUsd: 12.4, tokens: 5000, turns: 12, unpriced: 7, plan: 0, untokened: 3 },
    bySession: [row('s1', { costUsd: 0, unpriced: 2, turns: 2 }), row('s2', { costUsd: 0.5, unpriced: 1, turns: 3 }), row('s3', { tokens: 0, untokened: 2, turns: 2, costUsd: 0, unpriced: 2 })],
  }));
  assert.ok(text().includes('+ 7 turnos sin precio conocido'), 'the total says what it leaves out');
  assert.ok(text().includes('3 turnos sin tokens informados'));
  const rows = [...box.querySelectorAll('.us-two .us-ses')];
  assert.ok(rows[0]!.textContent!.includes('sin precio conocido'), 'no turn with a price: no «0 $»');
  assert.ok(!rows[0]!.textContent!.includes('0,00'));
  assert.ok(rows[1]!.querySelector('[title*="sin precio"]'), 'some without: the figure says so');
  const tok = rows[2]!.querySelector('.num');
  assert.equal(tok?.querySelector('[aria-hidden="true"]')?.textContent, '—', 'no tokens reported: a dash');
  assert.equal(tok?.querySelector('.sr-only')?.textContent, 'El asistente no informa de tokens', 'said in words to a screen reader');
});

test('the same in English, one turn', async () => {
  appState.value = stateOf({ lang: 'en' });
  await open(view({ ...two, totals: { costUsd: 1, tokens: 5, turns: 2, unpriced: 1, plan: 0, untokened: 1 } }));
  assert.ok(text().includes('+ 1 turn with no known price'));
  assert.ok(text().includes('1 turn with no tokens reported'));
  assert.ok(text().includes('Claude Code plan limits'));
});

test('an assistant chosen that the period does not have stays in the selector, so the filter shows', async () => {
  routeQuery.value = new URLSearchParams({ assistant: 'opencode' });
  await open(view());
  assert.equal(box.querySelector<HTMLSelectElement>('.us-assistant')?.value, 'opencode');
  assert.ok(options('.us-assistant').includes('OpenCode'));
});

test('totals with nothing priced or no tokens at all say so, not 0', async () => {
  await open(view({ ...two, totals: { costUsd: 0, tokens: 0, turns: 3, unpriced: 3, plan: 0, untokened: 3 } }));
  const big = [...box.querySelectorAll('.us-stat .us-big')].map((x) => x.textContent);
  assert.ok(big.includes('sin precio conocido'));
  assert.ok(big.some((x) => x?.includes('—')));
  assert.ok(!big.includes('0,00 $') && !big.includes('0'));
  await act(async () => { render(null, box); });
  await open(view({ ...two, totals: { costUsd: 0, tokens: 10, turns: 2, unpriced: 0, plan: 2, untokened: 0 } }));
  assert.ok([...box.querySelectorAll('.us-stat .us-big')].some((x) => x.textContent === t.value('cost.plan')), 'all flat rate: «cuota fija»');
});

test('changing the assistant keeps the project and drops a provider that may not be its', async () => {
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [{ id: 'p1', path: '/w/x', name: 'x', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: Date.now() }];
  routeQuery.value = new URLSearchParams({ project: 'p1', provider: 'openrouter' });
  await open(view(two));
  const sel = box.querySelector<HTMLSelectElement>('.us-assistant')!;
  sel.value = 'opencode';
  await act(async () => { sel.dispatchEvent(new Event('change')); });
  const q = new URLSearchParams(location.hash.split('?')[1]);
  assert.equal(q.get('project'), 'p1');
  assert.equal(q.get('assistant'), 'opencode');
  assert.equal(q.get('provider'), null);
  projects.value = [];
  // The address back, its change heard before the next test sets its own.
  location.hash = '#/usage';
  await act(async () => { await settle(); });
});

test('the plan limits show with Claude\'s account chosen and not with another provider', async () => {
  routeQuery.value = new URLSearchParams({ provider: 'claude' });
  await open(view(two));
  assert.ok(text().includes('Límites del plan de Claude Code'));
  await act(async () => { render(null, box); });
  routeQuery.value = new URLSearchParams({ provider: 'openrouter' });
  await open(view(two));
  assert.ok(!text().includes('Límites del plan'));
});

test('with another assistant, the outside sessions and the subagents are named as Claude Code\'s; a single assistant chosen has no list by assistant', async () => {
  await open(view({ ...two, outside: { tokens: 10, sessions: 1 }, bySubagent: [{ key: 'Explore', tokens: 5, runs: 1 }] }));
  assert.ok([...box.querySelectorAll('.lbl')].some((x) => x.textContent === 'Claude Code · Por subagente'));
  assert.ok((box.querySelector('p.meta[title]')?.textContent ?? '').startsWith('Claude Code · '));
  await act(async () => { render(null, box); });
  routeQuery.value = new URLSearchParams({ assistant: 'opencode' });
  await open(view({ ...two, byAssistant: [row('opencode')] }));
  assert.ok(!text().includes(t.value('usage.byAssistant')), 'one row would only repeat the totals');
});

test('a row mixing priced, flat-rate and unpriced turns says all three', async () => {
  await open(view({ ...two, bySession: [row('s1', { costUsd: 0.5, turns: 4, plan: 1, unpriced: 1 })] }));
  const cell = box.querySelector('.us-two .us-ses .num:last-child');
  assert.match(cell?.textContent ?? '', /0,50\s\$ \+ 1 sin precio/);
  assert.match(cell?.getAttribute('title') ?? '', /cuota fija/, 'the flat-rate turns, in its title');
});
