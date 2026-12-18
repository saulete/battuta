import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { dom, fakeServer, settle, sseStream, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * The page boots straight into the calendar from a link (`battuta open --to
 * routines/calendar`, or another site's): as every screen (spec 4), it signs in with
 * the address code and then only reads. The cloud list was never read, so Rutinas offers
 * «Actualizar» and waits for a click; the calendar reads its week. Its own process: main.tsx boots once.
 * The clock is fixed on a Wednesday at noon: late on a Sunday the next run, an hour away, fell
 * in the next week and the test failed with nothing changed. The wait below runs on performance.now():
 * the fixed Date never moves, so a deadline on Date.now() would never come.
 */
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 10, 18, 12, 0, 0).getTime() });
const routine = { id: 'r1', name: 'resumen', projectPath: '/w/demo', kind: 'script', command: ['true'], schedule: '0 7 * * *', missed: 'once', notify: 'problems', paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [] };
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'POST /api/login': { session: 'page-session' },
  'GET /api/state': stateOf({ lang: 'es' }),
  'GET /api/routines': { routines: [routine], scheduled: [], proposals: [], attention: [] },
  'GET /api/routines/calendar': (c: { query: URLSearchParams }) => ({
    from: Number(c.query.get('from')), to: Number(c.query.get('to')), unit: c.query.get('unit'), now: Date.now(), kept: 50,
    sources: [{ key: 'r-r1', cls: 'local', title: 'resumen', kind: 'script', since: null, trimmed: false }],
    items: [{ key: 'r-r1', at: Date.now() + 3_600_000, state: 'next' }],
  }),
  'GET /api/external-live': [],
  'GET /api/worktrees/parked': [],
  'GET /api/events': () => sseStream().response,
});
dom.reconfigure({ url: 'http://127.0.0.1/#c=one-time-code&to=routines/calendar' });
document.body.innerHTML = '<div id="app"></div>';

test('booting into #/routines/calendar: the one write is the sign-in code; the calendar reads its week and draws it', async () => {
  await import('../web/src/main.tsx');
  // Waited for as it happens, not for a fixed time: the calendar is a lazy screen, slower
  // on a loaded machine. Past the deadline the checks below say what is missing.
  const end = performance.now() + 10_000;
  while (!(server.to('GET /api/routines/calendar').length && document.querySelector('.cal-chip.look-next')) && performance.now() < end) {
    await new Promise((r) => setTimeout(r, 10));
    await settle(5);
  }
  await settle(30);
  window.dispatchEvent(new Event('focus'));
  await settle(10);
  assert.equal(location.hash, '#/routines/calendar');
  assert.deepEqual(server.calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.path]), [['POST', '/api/login']]);
  const asked = server.to('GET /api/routines/calendar');
  assert.ok(asked.length >= 1, 'it read its range');
  const span = Number(asked[0]!.query.get('to')) - Number(asked[0]!.query.get('from'));
  assert.ok(span >= 7 * 864e5 - 3_600_000 && span <= 7 * 864e5 + 3_600_000, 'a week, the default');
  assert.equal(asked[0]!.query.get('unit'), 'day', 'by days');
  assert.equal(document.querySelectorAll('.cal-week .cal-day').length, 7);
  assert.equal(document.querySelectorAll('.cal-chip.look-next').length, 1);
});
