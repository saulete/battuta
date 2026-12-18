import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { button, fakeServer, settle, stateOf, text } from './web-dom.ts';
import type { SelfUpdateView } from '../src/shared/api.ts';

/**
 * Ajustes › Actualizar with work under way: «Reiniciar Battuta» asks, and saying yes prepares
 * the restart (not a cut); an update waiting for Battuta to be free offers «Preparar y reiniciar».
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer({ 'POST /api/restart/prepare': {} });
const { appState, t } = await import('../web/src/store.ts');
const { confirmState } = await import('../web/src/confirm.ts');
const { selfUpdate } = await import('../web/src/self-update.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SelfUpdateBlock } = await import('../web/src/screens/SettingsUpdate.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);

const commit = (sha: string, subject: string) => ({ sha, short: sha.slice(0, 7), subject, at: 1 });
const view = (over: Partial<SelfUpdateView> = {}): SelfUpdateView => ({
  enabled: true, refusal: null, detail: null, branch: 'main', head: commit('aaaaaaa1111', 'Now'), running: commit('aaaaaaa1111', 'Now'), switchTo: null,
  target: null, checkedAt: Date.now(), checking: false, phase: 'idle', step: null, waitingFor: [], last: null, log: null, undos: 0, gaveUp: false, saved: [], ...over,
});
const working = [{ kind: 'working' as const, id: 's1', name: 'Arreglar el login', n: 1 }];

async function show(v: SelfUpdateView) {
  server.routes['GET /api/self-update'] = () => v;
  await act(async () => { render(null, box); });
  await act(async () => { selfUpdate.value = v; render(h(SelfUpdateBlock, {}), box); });
  await act(settle);
}

test('«Reiniciar Battuta» with a session working: confirm, then prepare (the relaunch route is never called)', async () => {
  await show(view({ refusal: 'started-dirty', waitingFor: working }));
  server.calls.length = 0;
  // What waits for an answer is said in the question too.
  server.routes['GET /api/restart'] = { phase: 'idle', kind: null, restartId: null, deadline: null, goesAt: null, rows: [], proposals: [{ id: 'p1', sessionId: 'a', sessionName: 'Uno', name: 'textos' }] };
  await act(async () => { button(box, tr('selfUpdate.relaunch')).click(); });
  await act(settle);
  delete server.routes['GET /api/restart'];
  const ask = confirmState.value!;
  assert.equal(ask.title, tr('restartPrep.confirmTitle'));
  assert.match(ask.body, /Arreglar el login/);
  assert.ok(ask.body.endsWith(tr('restartPrep.confirmProposalsOne')), ask.body);
  assert.equal(ask.action, tr('restartPrep.prepare'));
  assert.ok(!ask.danger, 'preparing cuts nothing');
  confirmState.value = null;
  await act(async () => { await ask.onYes(); });
  assert.deepEqual(server.to('POST /api/restart/prepare').map((c) => c.body), [{ kind: 'relaunch' }]);
  assert.equal(server.to('POST /api/self-update/relaunch').length, 0);
});

test('an update waiting for Battuta to be free offers «Preparar y reiniciar»', async () => {
  await show(view({ phase: 'waiting', waitingFor: working }));
  server.calls.length = 0;
  await act(async () => { button(box, tr('restartPrep.prepare')).click(); });
  await act(settle);
  assert.deepEqual(server.to('POST /api/restart/prepare').map((c) => c.body), [{ kind: 'update' }]);
});

test('being prepared already: Ajustes opens its wait instead of a second restart', async () => {
  const { restartViewOpen } = await import('../web/src/components/RestartPrepDialog.tsx');
  appState.value = stateOf({ lang: 'es', restartPrep: { phase: 'waiting', kind: 'relaunch', restartId: 'r1', deadline: Date.now() + 60_000, goesAt: null, rows: [], proposals: [] } });
  await show(view({ refusal: 'started-dirty', waitingFor: working }));
  await act(async () => { button(box, tr('restartPrep.title')).click(); });
  assert.equal(restartViewOpen.value, true);
  assert.ok(![...box.querySelectorAll('button')].some((b) => text(b) === tr('selfUpdate.relaunch')), 'no second «Reiniciar Battuta»');
  restartViewOpen.value = false;
  appState.value = stateOf({ lang: 'es' });
});
