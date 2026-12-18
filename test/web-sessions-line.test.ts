import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { MODULES } from '../src/shared/modules.ts';
import type { ProjectView, SessionSummary } from '../src/shared/api.ts';

/**
 * Each session in Sesiones' column: its state's dot, its name and, after it, its marks in a
 * fixed order, pencil (an unsaved draft) · arrows with their number (what it automated) · pin, the
 * pin always last; under it, a second line with the state in words and, with Worktrees on, its
 * worktree; the time at the right of that second line, so the first line is all the name's. What
 * waits for the person is in bold, and the accessible name says the whole of it, so nothing rests on
 * the colour. Recovered from the rail before the redesign (web-rail-line). Drawn in jsdom.
 */
mock.timers.enable({ apis: ['setInterval'] });
fakeServer(EMPTY_STATE_ROUTES);
const { appState, now, route, routeId } = await import('../web/src/store.ts');
const { sessions, projects } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SessionsColumn } = await import('../web/src/components/SessionsColumn.tsx');
const box = document.createElement('div');
document.body.append(box);
const HOUR = 3_600_000;
const NOW = 500 * HOUR;
const project: ProjectView = { id: 'p1', path: '/w/p', name: 'tienda', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 9, lastActivity: NOW };
const at = (id: string, s: Partial<SessionSummary> = {}) => summaryOf({ id, name: id, projectPath: '/w/p', cwd: s.projectPath ?? '/w/p', createdAt: 1, lastTurnAt: NOW - 2 * HOUR, ...s });
const ask = { id: 'a', ask: 'question', toolName: 'AskUserQuestion', input: {}, createdAt: NOW } as never;
const made = [{ key: 'r-1', kind: 'routine' }, { key: 'r-2', kind: 'routine' }, { key: 'l-3', kind: 'skill' }] as never;
const built = MODULES.map((m) => m.id);

async function draw(off: string[] = []) {
  appState.value = stateOf({
    lang: 'es',
    modules: { profile: 'development', start: 'development', on: built.filter((m) => !off.includes(m)), ask: false } as never,
    ui: { sidebar: { collapsed: false, width: 250 }, context: { width: 280 }, pins: ['todo'], recents: { hours: 20 } } as never,
  });
  now.value = NOW;
  projects.value = [project];
  route.value = 'sessions'; routeId.value = null;
  await act(async () => { render(h(SessionsColumn, { level: 1 }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
const row = (name: string) => [...box.querySelectorAll<HTMLButtonElement>('.bt-sc-project .bt-sc-row')].find((r) => text(r.querySelector('.ds-row-title')) === name)!;

test('the dot, the name, then the marks in a fixed order, pencil · arrows with their number · pin last', async () => {
  sessions.value = [at('todo', { automations: made, automationDraft: { id: 'd' } as never })];
  await draw();
  const r = row('todo');
  assert.ok(r.querySelector('.bt-sc-dot'), 'its dot');
  const marks = [...r.querySelectorAll('.bt-sc-marks > *')].map((x) => x.classList.contains('is-draft') ? 'pencil' : x.classList.contains('is-auto') ? 'arrows' : x.classList.contains('is-pin') ? 'pin' : x.className);
  assert.deepEqual(marks, ['pencil', 'arrows', 'pin'], 'the pin always last');
  assert.equal(r.querySelector('.is-auto .bt-sc-auto-count')!.getAttribute('data-n'), '3', 'its number, drawn (the name says it in words)');
  assert.ok([...r.querySelectorAll('.bt-sc-marks > *')].every((x) => x.classList.contains('bt-sc-mark')), 'each mark in a box of its own');
  assert.equal(r.querySelector('.bt-sc-marks')?.getAttribute('aria-hidden'), 'true', 'drawn only: the name says them');
});

test('what waits is in bold; the second line says the state and the time at its right; the first is all the name\'s', async () => {
  sessions.value = [
    at('pide', { asks: [ask], lastTurnAt: NOW - HOUR }),
    at('todo', { state: 'running', busySince: NOW - 60_000, automations: made }),
  ];
  await draw();
  assert.ok(row('pide').classList.contains('is-unread'), 'in bold');
  assert.ok(!row('todo').classList.contains('is-unread'));
  assert.match(text(row('pide').querySelector('.ds-row-sub')), /te toca/);
  assert.match(text(row('pide').querySelector('.bt-sc-when')), /hace 1 h/, 'the time on the second line');
  assert.equal(row('pide').querySelector('.ds-row-side'), null, 'nothing at the right of the name');
  assert.equal(row('pide').querySelector('.ds-row-head .ds-meta'), null, 'the first line holds only the name and its marks');
  const label = row('pide').getAttribute('aria-label')!;
  assert.match(label, /^pide · /);
  assert.match(label, /te toca/i, 'the state, in words');
  assert.match(label, /hace 1 h/, 'and the time');
  const working = row('todo').getAttribute('aria-label')!;
  assert.match(working, /fijada/i, 'pinned, said');
  assert.match(working, /creó 3 automatizaciones/, 'and what it automated');
  assert.match(working, /Pensando · 1 min/, 'a running turn says what it does (nothing yet: thinking) and how long it has run');
  assert.doesNotMatch(working, /hace/, 'and no «hace …» after it');
});

test('the worktree it works in, only with Worktrees on', async () => {
  sessions.value = [at('en-rama', { cwd: '/w/p/.battuta-worktrees/arreglo', state: 'running', busySince: NOW - 1000 })];
  await draw();
  assert.match(text(row('en-rama').querySelector('.ds-row-sub')), /arreglo/);
  await draw(['worktrees']);
  assert.doesNotMatch(text(row('en-rama').querySelector('.ds-row-sub')), /arreglo/, 'Worktrees off: no place to name');
});

test('the marks of what it automated leave with their modules', async () => {
  sessions.value = [at('todo', { automations: made, automationDraft: { id: 'd' } as never })];
  await draw(['routines', 'recipes', 'library']);
  assert.equal(row('todo').querySelector('.is-auto'), null);
  assert.equal(row('todo').querySelector('.is-draft'), null);
});
