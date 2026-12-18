import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { until } from './until.ts';
import { MODULES } from '../src/shared/modules.ts';
import type { ProjectView } from '../src/shared/api.ts';

/**
 * «Responde a…» and «Coordinar otra sesión…» in a session's «…»: the most recent first (the own
 * project first), a search by session and project name that takes the focus, ↓ into the list and
 * Intro to pick, the number found said to a screen reader, and only open sessions. Made-up data.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t, go } = await import('../web/src/store.ts');
const { sessions, projects } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SessionPane } = await import('../web/src/screens/SessionPane.tsx');
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); };

appState.value = stateOf({ lang: 'es', modules: { profile: 'development', start: 'development', on: MODULES.filter((m) => !m.hidden).map((m) => m.id), ask: false } });
const project = (id: string, path: string, name: string): ProjectView => ({ id, path, name, exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: 1 });
projects.value = [project('p1', '/w/tienda', 'tienda'), project('p2', '/w/ventas', 'ventas')];
const me = summaryOf({ id: 'me', name: 'Yo', projectPath: '/w/tienda', cwd: '/w/tienda' });
sessions.value = [
  me,
  summaryOf({ id: 'old', name: 'Vieja de la tienda', projectPath: '/w/tienda', createdAt: 1 }),
  summaryOf({ id: 'new', name: 'Nueva de la tienda', projectPath: '/w/tienda', createdAt: 1, lastTurnAt: 500 }),
  summaryOf({ id: 'v1', name: 'Informe trimestral', projectPath: '/w/ventas', createdAt: 1, lastTurnAt: 900 }),
  summaryOf({ id: 'idle', name: 'Ociosa de ventas', projectPath: '/w/ventas', createdAt: 1, updatedAt: 300, state: 'idle' }),
  summaryOf({ id: 'shut', name: 'Cerrada', projectPath: '/w/ventas', status: 'closed', createdAt: 1, lastTurnAt: 999 }),
];
server.routes['GET /api/sessions/me'] = { summary: me, items: [], seq: 1 };
server.routes['POST /api/sessions/me/parent'] = () => undefined;

async function openPick(entry: string) {
  await act(async () => { go('session', 'me'); });
  await act(async () => { render(h(SessionPane, { sessionId: 'me', activeWork: null, workTabs: [], splitNarrow: false, onSelectWork: () => {}, onOpenSession: () => {} }), box); });
  await flush();
  await act(async () => { box.querySelector<HTMLButtonElement>('.bt-session-more-btn')!.click(); });
  await flush();
  const item = [...box.querySelectorAll<HTMLButtonElement>('.menu-item')].find((b) => b.firstChild?.textContent?.trim() === entry);
  assert.ok(item, `the «…» has «${entry}»`);
  await act(async () => { item.click(); });
  // Until the focus has settled in the dialog: its trap brings a focus left outside back in a timer.
  await until(async () => { await flush(); return !!box.querySelector('.pick-menu')?.contains(document.activeElement); }, 'the focus in the dialog');
}
const rows = () => [...box.querySelectorAll('.pick-list .menu-item')].map((b) => b.firstChild?.textContent?.trim());
const search = () => box.querySelector<HTMLInputElement>('.pick-search input')!;
const type = async (v: string) => { await act(async () => { const s = search(); s.value = v; s.dispatchEvent(new Event('input', { bubbles: true })); }); await flush(); };
const key = async (el: HTMLElement, k: string) => { await act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); }); await flush(); };
// Also after a failure: a menu left open would make the next test's «…» close it instead.
afterEach(async () => { await act(async () => { render(null, box); }); });

test('«Responde a…»: open sessions only, the most recent first, the own project first; the dialog holds the focus and its label', async () => {
  await openPick(tr('life.replyTo'));
  const menu = box.querySelector('.pick-menu')!;
  assert.equal(menu.getAttribute('role'), 'dialog');
  assert.equal(document.activeElement, search(), 'the focus is on its search, in the dialog');
  assert.equal(text(search().closest('label')!.querySelector('.visually-hidden')!), tr('life.pickSearch'));
  assert.deepEqual(rows(), ['Nueva de la tienda', 'Vieja de la tienda', 'Informe trimestral', 'Ociosa de ventas'], 'own project first, each by last activity; no closed one, the idle one in');
  assert.deepEqual([...menu.querySelectorAll('.pick-group > .menu-group')].map((x) => text(x)), ['tienda', 'ventas']);
  assert.equal(text(menu.querySelector('[role="status"]')!), tr('life.pickCount', { n: 4 }));
});

test('the search finds by session or project name and says how many; Intro picks the first, ↓ goes into the list', async () => {
  await openPick(tr('life.replyTo'));
  await type('ventas');
  assert.deepEqual(rows(), ['Informe trimestral', 'Ociosa de ventas'], 'by project name');
  await type('informe');
  assert.deepEqual(rows(), ['Informe trimestral']);
  assert.equal(text(box.querySelector('.pick-menu [role="status"]')!), tr('life.pickCountOne'));
  await type('nada de esto');
  assert.deepEqual(rows(), []);
  assert.ok(text(box.querySelector('.pick-list')!).includes(tr('life.pickNone')));
  await type('tienda');
  await key(search(), 'ArrowDown');
  assert.equal(document.activeElement?.firstChild?.textContent?.trim(), 'Nueva de la tienda', '↓ goes to the first one');
  await key(search(), 'Enter');
  const asked = server.to('POST /api/sessions/me/parent');
  assert.equal(asked.length, 1);
  assert.deepEqual(asked[0]!.body, { parentId: 'new' }, 'Intro picks the first one found');
  assert.equal(box.querySelector('.pick-menu'), null, 'and the menu closes');
});

test('«Coordinar otra sesión…» has the same search and order', async () => {
  await openPick(tr('life.coordinate'));
  assert.equal(document.activeElement, search(), 'the focus is on its search, in the dialog');
  assert.deepEqual(rows(), ['Nueva de la tienda', 'Vieja de la tienda', 'Informe trimestral', 'Ociosa de ventas']);
});
