import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView, SessionSummary } from '../src/shared/api.ts';

/**
 * «Sin novedades» and «Falla una y otra vez» on the page (issue 62): the same amber dot, without
 * pulse and with its words, in the three lists and the session header, in Spanish and English.
 */
mock.timers.enable({ apis: ['setInterval'] });
fakeServer(EMPTY_STATE_ROUTES);
const { appState, now, route, routeId, routeQuery } = await import('../web/src/store.ts');
const { sessions, projects } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SessionsColumn } = await import('../web/src/components/SessionsColumn.tsx');
const { ProjectSessionsList } = await import('../web/src/screens/ProjectSessionsList.tsx');
const { NewSessionScreen } = await import('../web/src/screens/NewSessionScreen.tsx');
const { stateChip } = await import('../web/src/screens/session-pane/head.tsx');

const MIN = 60_000;
const NOW = 500 * 3_600_000;
const project: ProjectView = { id: 'p1', path: '/w/demo', name: 'Demo', exists: true, hidden: false, starred: true, worktrees: [], transcripts: 1, lastActivity: NOW };
const box = document.createElement('div');
document.body.append(box);

const base = (id: string, over: Partial<SessionSummary> = {}): SessionSummary => summaryOf({
  id, name: id, projectPath: project.path, cwd: project.path, createdAt: 1, updatedAt: NOW, lastTurnAt: NOW - 100 * 60 * MIN,
  state: 'running', busySince: NOW - 20 * MIN, ...over,
});
const quiet = base('Parada', { quietSince: NOW - 12 * MIN });
const failing = base('Falla', { failStreak: 3 });
const both = base('Las dos', { quietSince: NOW - 20 * MIN, failStreak: 4 });
const ask = { id: 'a', ask: 'permission', toolName: 'Bash', input: {}, createdAt: NOW } as never;
const asking = base('Pregunta', { state: 'requires_action', asks: [ask], quietSince: NOW - 20 * MIN, failStreak: 3 });

async function draw(lang: 'es' | 'en', list: SessionSummary[] = [quiet, failing, both]) {
  appState.value = stateOf({ lang, ui: { sidebar: { collapsed: false, width: 250 }, context: { width: 280 }, pins: [], recents: { hours: 20 } } as never });
  now.value = NOW;
  projects.value = [project];
  sessions.value = list;
  await act(async () => { render(h(SessionsColumn, { level: 1 }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
const row = (name: string) => [...box.querySelectorAll<HTMLElement>('.bt-sc-row')].find((r) => text(r.querySelector('.ds-row-title')) === name)!;

beforeEach(() => { route.value = 'sessions'; routeId.value = null; routeQuery.value = new URLSearchParams(); });
afterEach(async () => { await act(async () => { render(null, box); }); });

test('the column row says the signal in Spanish and English, with its amber dot and no pulse', async () => {
  await draw('es');
  assert.match(text(row('Parada').querySelector('.ds-row-sub')), /Sin novedades · 12 min/);
  assert.match(text(row('Falla').querySelector('.ds-row-sub')), /Falla una y otra vez · 3 errores/);
  assert.match(text(row('Las dos').querySelector('.ds-row-sub')), /Falla una y otra vez · 4 errores/, 'failing wins over no news');
  for (const name of ['Parada', 'Falla', 'Las dos']) {
    const r = row(name);
    assert.ok(r.querySelector('.bt-inbox-dot--amber'), `${name}: amber dot`);
    assert.equal(r.querySelector('.bt-inbox-dot.is-pulse'), null, `${name}: no pulse`);
    assert.match(r.getAttribute('aria-label') ?? '', name === 'Parada' ? /Sin novedades · 12 min/ : /Falla una y otra vez/, 'the screen reader reads it');
  }
  await draw('en');
  assert.match(text(row('Parada').querySelector('.ds-row-sub')), /No news · 12 min/);
  assert.match(text(row('Falla').querySelector('.ds-row-sub')), /Failing again and again · 3 errors/);
});

test('the project list and the new-session recent rows use the same dot and words', async () => {
  appState.value = stateOf({ lang: 'es', ui: { sidebar: { collapsed: false, width: 250 }, context: { width: 280 }, pins: [], recents: { hours: 20 } } as never });
  now.value = NOW;
  projects.value = [project];
  sessions.value = [quiet, failing];
  await act(async () => { render(h(ProjectSessionsList, { p: project, list: sessions.value, runs: [], outside: [], automatic: [], automaticTotal: 0 }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  const projectRow = (name: string) => [...box.querySelectorAll<HTMLElement>('.bt-project-sessions .ds-row')].find((r) => text(r.querySelector('.ds-row-title')) === name)!;
  assert.match(text(projectRow('Parada').querySelector('.ds-row-sub')), /Sin novedades · 12 min/);
  assert.ok(projectRow('Parada').querySelector('.bt-inbox-dot--amber'));
  assert.equal(projectRow('Parada').querySelector('.bt-inbox-dot.is-pulse'), null);
  assert.match(text(projectRow('Falla').querySelector('.ds-row-sub')), /Falla una y otra vez · 3 errores/);
  assert.ok(projectRow('Falla').querySelector('.bt-inbox-dot--amber'));

  await act(async () => { render(null, box); });
  route.value = 'new'; routeId.value = project.id;
  await act(async () => { render(h(NewSessionScreen, {}), box); });
  for (let i = 0; i < 6; i++) await act(async () => { await settle(); });
  const recent = (name: string) => [...box.querySelectorAll<HTMLElement>('.bt-new-recent .ds-row')].find((r) => text(r.querySelector('.ds-row-title')) === name)!;
  assert.match(text(recent('Parada')), /Sin novedades · 12 min/);
  assert.ok(recent('Parada').querySelector('.bt-new-dot--stuck'));
  assert.match(text(recent('Falla')), /Falla una y otra vez · 3 errores/);
  assert.ok(recent('Falla').querySelector('.bt-new-dot--stuck'));
});

test('the session header chip says the signal with its tone, in both languages; a pending ask wins', () => {
  for (const [lang, quietText, failText] of [
    ['es', 'Sin novedades · 12 min', 'Falla una y otra vez · 3 errores'],
    ['en', 'No news · 12 min', 'Failing again and again · 3 errors'],
  ] as const) {
    appState.value = stateOf({ lang });
    now.value = NOW;
    sessions.value = [quiet, failing, both, asking];
    assert.deepEqual(stateChip(quiet), { text: quietText, tone: 'amber' });
    assert.deepEqual(stateChip(failing), { text: failText, tone: 'amber' });
    assert.deepEqual(stateChip(both), { text: lang === 'es' ? 'Falla una y otra vez · 4 errores' : 'Failing again and again · 4 errors', tone: 'amber' });
    assert.match(stateChip(asking).text, lang === 'es' ? /^Te toca/ : /^Your turn/, 'ask wins');
    assert.equal(stateChip(asking).tone, 'amber');
  }
  sessions.value = [];
});
