import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, stubModule, summaryOf, text, EMPTY_STATE_ROUTES, type Call } from './web-dom.ts';
import { toolItem } from './claude-tool.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import type { TokenPoint } from '../src/shared/usage.ts';

// The outside session's pane loads the terminal and the editor on import.
stubModule(
  '@xterm/xterm',
  `export class Terminal {
    constructor() { this.cols = 80; this.rows = 24; }
    loadAddon() {} open() {} focus() {} write() {} dispose() {}
    onData() { return { dispose() {} }; } onResize() { return { dispose() {} }; }
  }`,
);
stubModule('@xterm/addon-fit', 'export class FitAddon { fit() {} }');
stubModule(
  '/web/src/lib/editor.ts',
  'export function createEditor() { return { setText() {}, goTo() {}, spot: () => ({ anchor: 0, head: 0, top: 0 }), destroy() {} }; } export function createMerge() { return { text: () => "", left: () => 0, now: () => ({}), destroy() {} }; }',
);

/**
 * Uso in the redesign's drawer of details (spec 7, row 2): the context with its bar, the token
 * columns of the session's last turns (for everyone: the person asked for them), the last turn
 * and the accumulated cost, short enough for the 320 px drawer, the lines +/− when Control de
 * versiones is on (they are git facts), and «Detalle» to Uso. An outside session has no per-turn
 * detail and says so.
 */
const TURNS: TokenPoint[] = [
  { at: 1, tokens: 1200, costUsd: 0.01, turns: 1, usage: { inputTokens: 200, outputTokens: 1000, cacheCreationTokens: 0, cacheReadTokens: 0 }, unknown: 0, turn: 1 },
  { at: 2, tokens: 3400, costUsd: 0.02, turns: 1, usage: { inputTokens: 400, outputTokens: 3000, cacheCreationTokens: 0, cacheReadTokens: 0 }, unknown: 0, turn: 2 },
];
let usageAnswer: () => unknown = () => ({ turns: TURNS });
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/sessions/*': (c: Call) => (c.path.endsWith('/usage') ? usageAnswer() : { context: null }),
});
const { appState, t } = await import('../web/src/store.ts');
const { compactTokens, money } = await import('../web/src/format.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { DetailsDrawer } = await import('../web/src/shell/DetailsDrawer.tsx');
const flat = (s: string) => s.replace(/\s+/g, ' ');

const box = document.createElement('div');
document.body.append(box);
async function flush() { for (let i = 0; i < 4; i++) await act(async () => { await settle(); }); }
afterEach(async () => {
  await act(async () => { render(null, box); });
  server.calls.length = 0;
  usageAnswer = () => ({ turns: TURNS });
});

/** The figure beside a label in Uso's list of facts. */
const fact = (label: string): string => {
  const dt = [...box.querySelectorAll('.bt-details-facts dt')].find((d) => text(d) === label);
  return text(dt?.nextElementSibling);
};
const usage = () => box.querySelector('[data-block="usage"]');

async function show(s: Parameters<typeof summaryOf>[0], more: { items?: ChatItem[]; outside?: boolean; lang?: 'es' | 'en'; modules?: string[] } = {}): Promise<void> {
  appState.value = stateOf({ lang: more.lang ?? 'es', ...(more.modules ? { modules: { on: more.modules } as never } : {}) });
  await act(async () => {
    render(h(DetailsDrawer, { session: summaryOf(s), open: true, onClose: () => {}, items: more.items ?? [], outside: more.outside }), box);
  });
  await flush();
}

/** An Edit that takes out 3 lines and writes 12. */
const edit = (id: string): ChatItem => toolItem(id, 'Edit', {
  file_path: '/w/demo/a.ts',
  old_string: ['x1', 'x2', 'x3'].join('\n'),
  new_string: Array.from({ length: 12 }, (_, i) => `y${i}`).join('\n'),
});

test('a flat-rate turn is compact and keeps the exact figure out of sight', async () => {
  await show({ id: 's1', costSource: 'plan', lastTurnTokens: 1_077_310, lastTurnCostUsd: null });

  assert.equal(fact(t.value('shell.accumulatedCost')), t.value('cost.planShort'), 'the session says «Cuota fija», not the whole sentence');
  assert.equal(flat(fact(t.value('context.lastTurn'))), flat(t.value('cost.tokens', { n: compactTokens('es', 1_077_310) })), 'the tokens, short');
  assert.equal(text(box).includes('1.077.310'), false, 'no seven digits in the drawer');
});

test('the same in English, where the compact figure has no space', async () => {
  await show({ id: 's1', costSource: 'plan', lastTurnTokens: 1_077_310, lastTurnCostUsd: null }, { lang: 'en' });
  assert.equal(fact(t.value('shell.accumulatedCost')), t.value('cost.planShort'));
  assert.match(fact(t.value('context.lastTurn')), /1\.1M tokens/, 'the tokens, short');
});

test('a turn the provider priced shows its money, and the accumulated cost too', async () => {
  await show({ id: 's1', costSource: 'provider', lastTurnTokens: 12_345, lastTurnCostUsd: 0.42, totalCostUsd: 3.5 });

  assert.equal(flat(fact(t.value('shell.accumulatedCost'))), flat(money('es', 3.5)), 'the accumulated cost');
  assert.equal(flat(fact(t.value('context.lastTurn'))), flat(money('es', 0.42)), 'the money it cost');
  assert.ok(box.querySelector('.bt-details-facts dd.ds-tnum'), 'figures in tabular numbers');
});

test('the details drawer draws the token columns, the lines and a link to Uso', async () => {
  await show({ id: 's1', turns: 2 }, { items: [edit('e1')], modules: ['vcs'] });

  const block = usage();
  assert.ok(block, 'the Uso block');
  assert.ok(block!.querySelector('.tkcols'), 'the token columns, for everyone');
  assert.equal(block!.querySelectorAll('.tkcols-col').length, 2, 'one column per turn');
  assert.ok(server.calls.some((c) => c.path === '/api/sessions/s1/usage' && c.query.get('limit') === '30'), 'its last 30 turns');
  assert.equal(flat(fact(t.value('context.lines'))), '+12 −3', 'the lines it wrote and took out');
  const link = block!.querySelector<HTMLAnchorElement>('a[href="#/usage"]');
  assert.ok(link, '«Detalle» goes to Uso');
  assert.match(text(link), new RegExp(t.value('context.detail')));
  // The columns come before the figures, the figures after the context.
  const order = [...block!.querySelectorAll('.tkcols, .bt-details-facts')].map((el) => el.className.split(' ')[0]);
  assert.deepEqual(order, ['tkcols', 'bt-details-facts']);
});

test('a session that wrote nothing shows no line count, never a bare «+0 −0»', async () => {
  await show({ id: 's1', turns: 2 }, { items: [], modules: ['vcs'] });
  assert.equal(fact(t.value('context.lines')), '', 'no lines without writes');
  assert.doesNotMatch(text(usage()), /\+0/);
});

test('an edit still waiting for permission, or refused, adds no lines: only the ones made count', async () => {
  const { result: _, ...asked } = edit('e2') as Extract<ChatItem, { kind: 'tool' }>;
  const refused = { ...edit('e3'), result: { text: 'denied', isError: true } } as ChatItem;
  await show({ id: 's1', turns: 2 }, { items: [{ ...asked, running: true }, refused], modules: ['vcs'] });
  assert.equal(fact(t.value('context.lines')), '', 'nothing written yet');
  await show({ id: 's1', turns: 2 }, { items: [{ ...asked, running: true }, refused, edit('e1')], modules: ['vcs'] });
  assert.equal(flat(fact(t.value('context.lines'))), '+12 −3', 'the one made, alone');
});

test('without Control de versiones the lines stay out; the columns stay', async () => {
  await show({ id: 's1', turns: 2 }, { items: [edit('e1')], modules: [] });
  assert.ok(usage()!.querySelector('.tkcols'), 'the columns are not a technical figure');
  assert.equal(fact(t.value('context.lines')), '', 'no lines without git');
});

test('a session with no turns yet says so, and a failed read says it could not', async () => {
  usageAnswer = () => ({ turns: [] });
  await show({ id: 's1' });
  assert.match(text(usage()), new RegExp(t.value('usage.noTurnsYet')));
  assert.equal(usage()!.querySelector('.tkcols'), null);

  await act(async () => { render(null, box); });
  usageAnswer = () => new Response(JSON.stringify({ error: 'boom' }), { status: 500 });
  await show({ id: 's2' });
  assert.match(text(usage()), new RegExp(t.value('usage.seriesError')));
});

test('an outside session says it has no per-turn detail', async () => {
  await show({ id: 'x1', state: 'dormant' }, { outside: true, items: [edit('e1')], modules: ['vcs'] });
  assert.match(text(usage()), new RegExp(t.value('usage.outsideNoDetail')));
  assert.equal(server.calls.filter((c) => c.path.endsWith('/usage') || c.path.endsWith('/context')).length, 0, 'no per-turn series nor context asked');
  assert.equal(fact(t.value('shell.accumulatedCost')), '', 'no cost Battuta does not know');
  assert.equal(box.querySelector('.bt-details-facts'), null, 'no figures, no line count');
});

test('an outside session\'s pane opens the same drawer, which says it has no per-turn detail', async () => {
  const { OutsidePane } = await import('../web/src/screens/SessionPane.tsx');
  appState.value = stateOf({ lang: 'es' });
  const id = '7b7b7b7b-0000-4000-8000-000000000001';
  const view = { id, cwd: '/w/demo', projectPath: '/w/demo', name: 'En la terminal', entrypoint: 'cli', automatic: false, handedOut: false, provider: null, alive: false, status: 'stopped', pid: null, lastActivity: 1, forbidden: false };
  server.routes[`GET /api/external/${id}`] = { view, items: [], waitingToAdopt: false, pending: null };
  await act(async () => {
    render(h(OutsidePane, { outsideId: id, activeWork: null, workTabs: [], onSelectWork: () => {}, onAdopted: () => {}, onDeleted: () => {} }), box);
  });
  await flush();
  assert.equal(box.querySelector('[role="dialog"]'), null, 'closed at first');
  const details = box.querySelector<HTMLButtonElement>(`button[aria-label="${t.value('inbox.detailsButton')}"]`);
  assert.ok(details, 'the «Detalles» control in its header');
  await act(async () => { details!.click(); });
  await flush();
  const drawer = box.querySelector('[role="dialog"]');
  assert.ok(drawer, 'the drawer opens');
  assert.match(text(drawer), new RegExp(t.value('shell.detailsTitle')));
  assert.match(text(drawer), new RegExp(t.value('usage.outsideNoDetail')), 'the no-per-turn-detail sentence');
  assert.equal(server.calls.filter((c) => c.path.endsWith('/usage')).length, 0, 'no series asked for it');
});
