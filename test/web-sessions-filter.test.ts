import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView, SessionSummary } from '../src/shared/api.ts';

/**
 * «Filtrar sesiones», at the top of Sesiones' column: what is typed keeps only the sessions
 * whose name holds it, of every project and state (open, closed, archived), children too, newest
 * first, grouped by project, 30 at most. Esc empties it and never stops the turn on screen.
 * Recovered from the rail before the redesign (web-rail-filter). Drawn in jsdom; made-up sessions.
 */
mock.timers.enable({ apis: ['setInterval'] });
fakeServer(EMPTY_STATE_ROUTES);
const { appState, route, routeId, now } = await import('../web/src/store.ts');
const { sessions, projects } = await import('../web/src/sessions.ts');
const { sessionsFilter } = await import('../web/src/components/SessionsColumn.tsx');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SessionsColumn } = await import('../web/src/components/SessionsColumn.tsx');
const box = document.createElement('div');
document.body.append(box);
const HOUR = 3_600_000;
const NOW = 500 * HOUR;
const shop: ProjectView = { id: 'p1', path: '/w/tienda', name: 'tienda', exists: true, hidden: false, starred: true, worktrees: [], transcripts: 1, lastActivity: NOW };
const blog: ProjectView = { id: 'p2', path: '/w/blog', name: 'blog', exists: true, hidden: true, starred: false, worktrees: [], transcripts: 1, lastActivity: 1 };
const at = (id: string, s: Partial<SessionSummary> = {}) => summaryOf({ id, name: id, projectPath: '/w/tienda', cwd: s.projectPath ?? '/w/tienda', createdAt: 1, lastTurnAt: NOW - 100 * HOUR, ...s });
async function draw(lang: 'es' | 'en' = 'es') {
  appState.value = stateOf({ lang });
  now.value = NOW;
  projects.value = [shop, blog];
  route.value = 'sessions';
  routeId.value = null;
  await act(async () => { render(h(SessionsColumn, { level: 1 }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
const field = () => box.querySelector<HTMLInputElement>('input.bt-sc-filter')!;
async function type(v: string) {
  await act(async () => { field().value = v; field().dispatchEvent(new Event('input', { bubbles: true })); });
  for (let i = 0; i < 2; i++) await act(async () => { await settle(); });
}
async function key(k: string) {
  await act(async () => { field().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); });
}
const found = () => [...box.querySelectorAll('.bt-sc-results .bt-sc-row .ds-row-title')].map((x) => text(x));
const groups = () => [...box.querySelectorAll('.bt-sc-results .ds-group-heading-title')].map((x) => text(x));
const live = () => text(box.querySelector('.bt-sc-filter-live'));

test('by name, any case and accent, every project and state, children too, newest first, grouped', async () => {
  sessions.value = [
    at('Cupón de otoño', { lastTurnAt: NOW - 2 * HOUR }),
    at('cupones-viejos', { status: 'archived', lastTurnAt: NOW - 900 * HOUR }),
    at('hija-cupon', { parentId: 'jefa', lastTurnAt: NOW - HOUR }),
    at('jefa', { lastTurnAt: NOW - 3 * HOUR }),
    at('cupon-blog', { projectPath: '/w/blog', status: 'closed', closedAt: NOW - 200 * HOUR, lastTurnAt: NOW - 200 * HOUR }),
    at('otra-cosa'),
  ];
  sessionsFilter.value = '';
  await draw();
  await type('CUPON');
  assert.deepEqual(found(), ['hija-cupon', 'Cupón de otoño', 'cupones-viejos', 'cupon-blog']);
  assert.deepEqual(groups(), ['tienda', 'blog'], 'a hidden project still names its sessions');
  assert.ok(text(box.querySelector('.bt-sc-results')).includes('Archivada'));
  assert.ok(text(box.querySelector('.bt-sc-results')).includes('Cerrada'));
  assert.match(live(), /4/);
  assert.equal(box.querySelector('.bt-sc-project'), null, 'the usual list steps aside');
});

test('no match: said, with Buscar for two letters or more', async () => {
  sessions.value = [at('una')];
  await draw();
  await type('zzz');
  const empty = box.querySelector('.bt-sc-results')!;
  assert.ok(text(empty).includes('Ninguna sesión se llama así'));
  const toSearch = [...empty.querySelectorAll('button')].find((b) => text(b) === 'Buscar en las conversaciones')!;
  await act(async () => { toSearch.click(); });
  assert.equal(location.hash, '#/search/zzz');
  await type('z');
  assert.equal([...box.querySelectorAll('.bt-sc-results button')].filter((b) => text(b) === 'Buscar en las conversaciones').length, 0);
});

test('30 at most, and then: type more to narrow it', async () => {
  sessions.value = Array.from({ length: 35 }, (_, i) => at(`informe-${i}`, { lastTurnAt: NOW - i * HOUR }));
  await draw();
  await type('informe');
  assert.equal(found().length, 30);
  assert.ok(text(box.querySelector('.bt-sc-results')).includes('escribe más para afinar'));
  assert.match(live(), /30 de 35/);
});

test('from a row, Esc empties and goes back to the field; the arrows move between rows and up to the field', async () => {
  sessions.value = [at('alfa-1', { lastTurnAt: NOW - HOUR }), at('alfa-2', { lastTurnAt: NOW - 2 * HOUR })];
  await draw();
  let reached = 0;
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) reached++; };
  window.addEventListener('keydown', onKey);
  try {
    await type('alfa');
    await key('ArrowDown');
    const rows = () => [...box.querySelectorAll<HTMLButtonElement>('.bt-sc-results .bt-sc-row')];
    assert.equal(document.activeElement, rows()[0]);
    await act(async () => { rows()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })); });
    assert.equal(document.activeElement, rows()[1]);
    await act(async () => { rows()[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })); });
    assert.equal(document.activeElement, rows()[0]);
    await act(async () => { rows()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })); });
    assert.equal(document.activeElement, field(), 'up from the first row: the field');
    await key('ArrowDown');
    await act(async () => { rows()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    assert.equal(sessionsFilter.value, '');
    assert.equal(reached, 0, 'the session on screen never gets it');
    assert.equal(document.activeElement, field(), 'the focus is back in the field');
  } finally { window.removeEventListener('keydown', onKey); }
});

test('outside sessions come after ours, never Battuta\'s own processes; nested projects keep their own group', async () => {
  const { externalLive } = await import('../web/src/sessions.ts');
  const app: ProjectView = { ...shop, id: 'p3', path: '/w/tienda/app', name: 'app' };
  sessions.value = [at('nota-vieja', { lastTurnAt: NOW - 300 * HOUR }), at('nota-app', { projectPath: '/w/tienda/app', lastTurnAt: NOW - HOUR })];
  const ext = (id: string, entrypoint: string) => ({ id, pid: 1, status: 'idle' as const, cwd: '/w/tienda/app/sub', name: `nota-${id}`, entrypoint, pending: null });
  externalLive.value = [ext('ide', 'claude-vscode'), ext('sdk', 'sdk-ts')];
  await draw();
  projects.value = [shop, blog, app];
  await type('nota');
  assert.deepEqual(found().sort(), ['nota-app', 'nota-ide', 'nota-vieja'].sort());
  assert.ok(!found().includes('nota-sdk'), 'never Battuta\'s own processes');
  assert.ok(found().indexOf('nota-ide') > found().indexOf('nota-app'), 'after ours');
  assert.deepEqual(groups(), ['app', 'tienda'], 'the deepest project holds its sessions');
  externalLive.value = [];
});

test('the field has its name; Enter with nothing found does nothing', async () => {
  sessions.value = [at('una')];
  await draw();
  assert.equal(field().getAttribute('aria-label'), 'Filtrar sesiones');
  location.hash = '#/sessions';
  await type('zzz');
  await key('Enter');
  assert.equal(location.hash, '#/sessions');
});

test('Esc empties first and never stops the turn on screen; Enter opens the first; ArrowDown goes to it', async () => {
  sessions.value = [at('primera', { lastTurnAt: NOW - HOUR }), at('primer-borrador', { lastTurnAt: NOW - 2 * HOUR })];
  await draw();
  let stopped = 0;
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) stopped++; };
  window.addEventListener('keydown', onKey);
  try {
    await type('prime');
    await key('Escape');
    assert.equal(field().value, '');
    assert.equal(sessionsFilter.value, '');
    await key('Escape');
    assert.equal(stopped, 0, 'the session behind never gets that Esc');
  } finally { window.removeEventListener('keydown', onKey); }
  await type('prime');
  await key('ArrowDown');
  assert.equal(document.activeElement, box.querySelector('.bt-sc-results .bt-sc-row'));
  await type('prime');
  await key('Enter');
  assert.equal(location.hash, '#/session/primera', 'opened in Sesiones: no origin');
});

test('an empty field leaves the column as it is; English too', async () => {
  sessions.value = [at('una', { state: 'running', busySince: NOW - 1000 })];
  await draw();
  await type('');
  assert.equal(box.querySelector('.bt-sc-results'), null);
  assert.ok(box.querySelector('.bt-sc-project'));
  await draw('en');
  await type('zzz');
  assert.ok(text(box.querySelector('.bt-sc-results')).includes('No session has that name'));
  assert.equal(live(), 'No session has that name');
  sessionsFilter.value = '';
});
