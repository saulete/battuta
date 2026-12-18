import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dom, failure, fakeServer, settle, sseStream, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * The page boots straight into a cloud run's screen from a link (`battuta open --to
 * routines/n-<id>/runs/<runId>`, or another site's): as every screen (spec 4), it
 * signs in with the address code and then only reads. Above all it never asks claude.ai again
 * (`GET /api/cloud-routines/:id/runs` starts a hidden service session, which spends): what is shown
 * is what Battuta saved, and a run whose routine was never read waits for «Cargar ejecuciones».
 * Its own process: main.tsx boots once. Made-up routines and runs only.
 */
const run = { id: 'run_1', title: 'Lunes', status: 'completed', at: Date.now() - 3_600_000, url: 'https://claude.ai/code/session_1', summary: 'Resumen de la ejecución', durationMs: 60_000, branch: null, link: null };
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'POST /api/login': { session: 'page-session' },
  'GET /api/state': stateOf({ lang: 'es' }),
  'GET /api/cloud-routines': { routines: [{ id: 'trig_A1', name: 'informe-ventas', schedule: '0 9 * * 1-5', runOnceAt: null, enabled: true, next: null, ended: null }, { id: 'trig_B2', name: 'limpiar-imagenes', schedule: null, runOnceAt: null, enabled: false, next: null, ended: null }], at: Date.now() - 10 * 60_000, error: null, busy: false, incomplete: false },
  'GET /api/cloud-routines/trig_A1/runs/run_1': { routineId: 'trig_A1', routineName: 'informe-ventas', readAt: Date.now() - 5 * 60_000, run },
  'GET /api/cloud-routines/trig_B2/runs/run_1': () => failure(404, 'not-cached'),
  // If the page asked claude.ai, it would be here: the test says it never does.
  'GET /api/cloud-routines/trig_A1/runs': [run],
  'GET /api/cloud-routines/trig_B2/runs': [run],
  'GET /api/external-live': [],
  'GET /api/worktrees/parked': [],
  'GET /api/events': () => sseStream().response,
});
dom.reconfigure({ url: 'http://127.0.0.1/#c=one-time-code&to=routines/n-trig_A1/runs/run_1' });
document.body.innerHTML = '<div id="app"></div>';
const service = () => server.calls.filter((c) => /^\/api\/cloud-routines\/[^/]+\/runs$/.test(c.path));
/** Until the screen shows what the test looks at (every 10 ms; 10 s is a net, and then it fails): never a fixed wait. */
const until = async (ok: () => boolean, what: string, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!ok()) { if (Date.now() > end) throw new Error(`not drawn: ${what}`); await new Promise((r) => setTimeout(r, 10)); await settle(5); }
};

test('booting into #/routines/n-<id>/runs/<runId>: the one write is the sign-in code; the saved run is drawn; claude.ai is not asked', async () => {
  await import('../web/src/main.tsx');
  await until(() => !!document.querySelector('.cloud-run .cloud-run-summary'), 'the saved run');
  window.dispatchEvent(new Event('focus'));
  await settle(10);
  const { t } = await import('../web/src/store.ts');
  assert.equal(location.hash, '#/routines/n-trig_A1/runs/run_1');
  assert.deepEqual(server.calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.path]), [['POST', '/api/login']]);
  assert.ok(server.to('GET /api/cloud-routines/trig_A1/runs/run_1').length >= 1, 'it read the saved run');
  assert.deepEqual(service(), [], 'no service session');
  assert.equal(text(document.querySelector('.cloud-run .cloud-run-summary')), 'Resumen de la ejecución');
  assert.equal(text(document.querySelector('.cloud-run .banner-text')), t.value('cloudRun.banner'));
});

test('another site changes the address to a run never read: it waits for «Cargar ejecuciones»', async () => {
  const { t } = await import('../web/src/store.ts');
  const before = server.calls.length;
  location.hash = '#/routines/n-trig_B2/runs/run_1';
  await until(() => !!document.querySelector('.cloud-run-empty strong'), '«Cargar ejecuciones»');
  window.dispatchEvent(new Event('focus'));
  await settle(10);
  assert.deepEqual(server.calls.slice(before).filter((c) => c.method !== 'GET'), []);
  assert.deepEqual(service(), []);
  assert.equal(text(document.querySelector('.cloud-run-empty strong')), t.value('cloudRun.notCachedTitle'));
  assert.ok(Array.from(document.querySelectorAll('.cloud-run-empty button')).some((b) => text(b) === t.value('cloudRun.load')));
});
