import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { MODULES } from '../src/shared/modules.ts';

/**
 * The work tabs of a session: the tabs of results (Entregables, Historial, Actividad) show only
 * when there is something in them, and while it is not known yet (a direct address to one must not
 * close the canvas before the list arrives). The tools (Ficheros, Terminal, Versiones, Automatizar,
 * Instrucciones) stay, whatever is in them. Made-up sessions only.
 */
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState } = await import('../web/src/store.ts');
const { sessionWorkTabs, resolveWorkTab } = await import('../web/src/screens/SessionPane.tsx');
appState.value = stateOf({ lang: 'es', modules: { profile: 'development', start: 'development', on: MODULES.map((m) => m.id), ask: false } });

const ids = (tabs: { id: string }[]) => tabs.map((x) => x.id);
const fresh = summaryOf({ id: 's1', turns: 0, lastText: null, state: 'idle' });
const worked = summaryOf({ id: 's2', turns: 3, lastText: 'Hecho.', state: 'idle' });

test('an empty session: no Entregables, Historial nor Actividad; the tools stay', () => {
  const tabs = ids(sessionWorkTabs(fresh, { gitRepo: true, gitChanged: 0, delivCount: 0, hasHistory: false }));
  for (const gone of ['document', 'history', 'activity']) assert.ok(!tabs.includes(gone), `${gone}: ${tabs.join(' ')}`);
  for (const kept of ['files', 'git', 'terminal']) assert.ok(tabs.includes(kept), `${kept}: ${tabs.join(' ')}`);
});

test('the tabs of results come as soon as there is something in them', () => {
  const tabs = ids(sessionWorkTabs(worked, { gitRepo: true, gitChanged: 0, delivCount: 2, hasHistory: true }));
  for (const shown of ['document', 'history', 'activity']) assert.ok(tabs.includes(shown), `${shown}: ${tabs.join(' ')}`);
});

test('not known yet counts as there: the tab stays while its list loads', () => {
  const tabs = ids(sessionWorkTabs(fresh, { gitRepo: true, gitChanged: 0, delivCount: null, hasHistory: null }));
  assert.ok(tabs.includes('document') && tabs.includes('history'), tabs.join(' '));
  const workTabs = sessionWorkTabs(fresh, { gitRepo: true, gitChanged: 0, delivCount: null, hasHistory: null });
  assert.equal(resolveWorkTab('document', workTabs, true), 'document', 'a direct address keeps its canvas');
});

test('the open tab of results stays while it is open, even with nothing in it', () => {
  const tabs = sessionWorkTabs(fresh, { gitRepo: true, gitChanged: 0, delivCount: 0, hasHistory: false, active: 'document' });
  assert.ok(ids(tabs).includes('document'), 'its canvas does not close under the person');
  assert.equal(resolveWorkTab('document', tabs, true), 'document');
  assert.ok(!ids(tabs).includes('history'), 'the others still hide');
  assert.ok(ids(sessionWorkTabs(fresh, { gitRepo: true, gitChanged: 0, delivCount: 0, hasHistory: false, active: 'activity' })).includes('activity'));
});

test('Historial is asked again until it has something, then no more', async () => {
  const { render, h } = await import('preact');
  const { act } = await import('preact/test-utils');
  const { useHasVersions } = await import('../web/src/panels/HistoryPanel.tsx');
  let versions: unknown[] = [];
  let asked = 0;
  server.routes['GET /api/panel/session/s1/history'] = () => { asked++; return { versions, days: 90, noGit: null }; };
  let seen: boolean | null = null;
  const Probe = ({ refresh }: { refresh: string }) => { seen = useHasVersions('session', 's1', refresh); return null; };
  const box = document.createElement('div');
  const draw = async (refresh: string) => { await act(async () => { render(h(Probe, { refresh }), box); }); await act(async () => { await settle(); }); };
  await draw('a');
  assert.equal(seen, false);
  versions = [{ id: 'v1' }];
  await draw('b');
  assert.equal(seen, true, 'a save or a turn later: asked again, and now it has');
  const before = asked;
  await draw('c');
  assert.equal(asked, before, 'once it has something, nothing more is asked');
  await act(async () => { render(null, box); });
});

test('Actividad: a session running its first turn, or with an answer already, has some', () => {
  assert.ok(ids(sessionWorkTabs({ ...fresh, state: 'running' }, { gitRepo: true, gitChanged: 0, delivCount: 0, hasHistory: false })).includes('activity'));
  assert.ok(ids(sessionWorkTabs({ ...fresh, lastText: 'Hola' }, { gitRepo: true, gitChanged: 0, delivCount: 0, hasHistory: false })).includes('activity'), 'an older session with no turn count');
  assert.ok(ids(sessionWorkTabs({ ...fresh, lastTurnAt: 1_700_000_000_000 }, { gitRepo: true, gitChanged: 0, delivCount: 0, hasHistory: false })).includes('activity'), 'after a restart: only the last turn\'s time is kept');
});
