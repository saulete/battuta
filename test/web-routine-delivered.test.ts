import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { button, buttons, text, fakeServer, settle, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { until } from './until.ts';
import type { DeliverableRow } from '../src/shared/api.ts';

/**
 * «Ver lo que ha entregado» on a routine's card (spec 6): Entregables filtered by that routine's id,
 * which says whose deliveries it shows and goes back to everything in one click. Not offered with
 * Entregables off. Made-up data only.
 */
const server = fakeServer({ ...EMPTY_STATE_ROUTES });
const { appState, t, routeId, route, routeQuery } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Routines } = await import('../web/src/screens/routines/index.ts');
const { DeliverablesScreen } = await import('../web/src/screens/DeliverablesScreen.tsx');
const { FlowsScreen } = await import('../web/src/screens/routines/index.ts');
const tr = t.value;

const box = document.createElement('div');
document.body.append(box);
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); };
const r = { id: 'r1', name: 'Resumen semanal', projectPath: '/w/notas', kind: 'ai' as const, prompt: 'Resume la semana.', schedule: '0 9 * * 1', missed: 'once' as const, notify: 'files' as const, paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [] };
server.routes['GET /api/routines'] = { routines: [r], scheduled: [], proposals: [], attention: [] };
const row: DeliverableRow = {
  id: 'd1', marked: true, path: '/w/notas/resumen.pdf', rel: 'resumen.pdf', kind: 'pdf', at: Date.now(), caption: 'El resumen',
  origin: 'routine', sessionId: 's1', sessionName: null, handedOut: null, routineId: 'r1', routineName: 'Resumen semanal',
  projectPath: '/w/notas', exists: true, kept: true, notKept: null, state: null, open: { kind: 'deliverable', id: 'notas', path: '2026-11-22 resumen.pdf' },
};
server.routes['GET /api/deliverables'] = { delivered: [row], deliveredTotal: 1, suggested: [], projects: ['/w/notas'] };

async function card(on: string[]) {
  appState.value = stateOf({ lang: 'es', ready: ['claude-code'], modules: { profile: 'office', start: 'office', on, ask: false } });
  route.value = 'routines';
  routeId.value = 'r-r1';
  await act(async () => { render(h(Routines, {}), box); });
  await flush();
}
afterEach(async () => {
  await act(async () => { render(null, box); });
  server.calls.length = 0;
});

test('the card offers «Ver lo que ha entregado»: Entregables by the routine\'s id', async () => {
  await card(['routines', 'deliverables']);
  await act(async () => { button(box, tr('routines.seeDelivered'))!.click(); });
  await flush();
  assert.equal(route.value, 'deliverables');
  assert.equal(routeQuery.value.get('routine'), 'r1');
});

test('with Entregables off the card does not offer it', async () => {
  await card(['routines']);
  assert.ok(button(box, tr('routines.runNow')), 'the card is drawn');
  assert.equal([...box.querySelectorAll('button')].find((b) => b.textContent?.trim() === tr('routines.seeDelivered')), undefined);
});

test('Entregables by a routine asks the server by its id, says whose deliveries they are, and «Ver todo» goes back', async () => {
  appState.value = stateOf({ lang: 'es', ready: ['claude-code'], modules: { profile: 'office', start: 'office', on: ['routines', 'deliverables'], ask: false } });
  location.hash = '#/deliverables?routine=r1';
  await flush();
  await act(async () => { render(h(DeliverablesScreen, {}), box); });
  // The banner comes with the address; the list is asked for in a timer after it: wait for both.
  await until(async () => {
    await flush();
    return box.querySelector('.ds-col-head .ds-banner') && server.to('GET /api/deliverables').at(-1)?.query.get('routine') === 'r1';
  }, 'the banner and the list asked for by the routine');
  assert.match(box.querySelector('.ds-col-head .ds-banner')?.textContent ?? '', /Lo que ha entregado «Resumen semanal»/);
  // Its rows are all a routine's: no origin to choose, which would only leave an empty list.
  assert.equal(box.querySelector(`[role="tablist"][aria-label="${tr('deliverables.filterLabel')}"]`), null);
  assert.equal(server.to('GET /api/deliverables').at(-1)?.query.get('origin'), null);
  await act(async () => { button(box, tr('deliverables.routineFilterClear'))!.click(); });
  await flush();
  assert.equal(routeQuery.value.get('routine'), null);
  await flush();
  assert.ok(box.querySelector(`[role="tablist"][aria-label="${tr('deliverables.filterLabel')}"]`), 'back to everything: the origin again');
});

test('a flow does not offer it: each run lists what it left, and its files are not deliverables', async () => {
  server.routes['GET /api/routines'] = { routines: [{ ...r, kind: 'flow', flow: { name: 'facturas', version: 'a'.repeat(64) }, prompt: undefined }], scheduled: [], proposals: [], attention: [] };
  server.routes['GET /api/flows/routines/r1/runs'] = { runs: [], total: 0 };
  try {
    appState.value = stateOf({ lang: 'es', ready: ['claude-code'], modules: { profile: 'office', start: 'office', on: ['routines', 'deliverables'], ask: false } });
    route.value = 'flows';
    routeId.value = 'r-r1';
    await act(async () => { render(h(FlowsScreen, {}), box); });
    await until(async () => { await flush(); return buttons(box).some((b) => text(b) === tr('routines.runNow')); }, 'the flow\'s card');
    assert.equal([...box.querySelectorAll('button')].find((b) => b.textContent?.trim() === tr('routines.seeDelivered')), undefined);
  } finally {
    server.routes['GET /api/routines'] = { routines: [r], scheduled: [], proposals: [], attention: [] };
  }
});
