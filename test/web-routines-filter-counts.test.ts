import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { RoutineView } from '../src/shared/api.ts';

/**
 * Rutinas' filters say how many each one holds, with the same count as the list they show, and a
 * filter with nothing in it says what it is and how one is made. Made-up data only.
 */
mock.timers.enable({ apis: ['setInterval'] });
location.hash = '#/routines';
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/library': { layers: [], proposals: [], bridge: { state: 'ok', claude: { version: '2.0.0', min: '1.0.0', tooOld: false, usingBundled: false } } },
  'GET /api/recipes': { recipes: [], proposals: [], bridge: { state: 'ok', claude: { version: '2.0.0', min: '1.0.0', tooOld: false, usingBundled: false } } },
});
const { appState, t, routeId, routeQuery } = await import('../web/src/store.ts');
const { sessions } = await import('../web/src/sessions.ts');
const { routinesView, routineFilter } = await import('../web/src/routines.ts');
const { cloudView } = await import('../web/src/usage.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Routines } = await import('../web/src/screens/routines/index.ts');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;

const box = document.createElement('div');
document.body.append(box);
const routine = (over: Partial<RoutineView> = {}): RoutineView => ({
  id: 'r1', name: 'resumen', projectPath: '/w', kind: 'ai', schedule: '0 9 * * *', missed: 'once', notify: 'problems',
  paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [], ...over,
});
async function flush() { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); }
/** Rutinas with two routines of this computer and one message for later; `crons`: a session's repeated tasks. */
async function open(o: { scheduled?: boolean; crons?: number } = {}) {
  const now = Date.now();
  const v = {
    routines: [routine({ id: 'a', name: 'pedidos-del-dia', next: now + 3_600_000 }), routine({ id: 'b', name: 'resumen-semanal', next: now + 7_200_000 })],
    scheduled: o.scheduled ? [{ id: 's1', sessionId: 's1', text: 'recuérdame la reunión', at: now + 1_800_000, createdAt: now, attempts: 0 }] : [],
    proposals: [], attention: [],
  };
  sessions.value = [summaryOf({ id: 's1', name: 'sesión de prueba', status: 'open', crons: Array.from({ length: o.crons ?? 0 }, (_, i) => ({ id: `c${i}`, schedule: '0 9 * * *', recurring: true, prompt: `tarea ${i}`, next: now + 3_600_000 })) })];
  server.routes['GET /api/routines'] = v;
  routinesView.value = v;
  await act(async () => { render(null, box); });
  await act(async () => { render(h(Routines, {}), box); });
  await flush();
}
/** The filters live in «Filtros»: opened first if they are not on screen. */
async function openFilters() {
  if (box.querySelector('.rt-filter2')) return;
  await act(async () => { box.querySelector<HTMLButtonElement>('.ds-filter-trigger')!.click(); });
  await flush();
}
const filterButton = (f: string) => box.querySelector<HTMLInputElement>(`.rt-filter2 input[type=radio][data-filter="${f}"]`)!;
const countIn = async (f: string) => { await openFilters(); return Number(filterButton(f).closest('label')!.querySelector('.rt-count')?.textContent ?? 'NaN'); };
const rows = () => box.querySelectorAll('.rt-item').length;
async function pick(f: string) { await openFilters(); await act(async () => { filterButton(f).click(); }); await flush(); }
afterEach(async () => {
  await act(async () => { render(null, box); });
  routineFilter.value = 'all';
  location.hash = '';
  routeQuery.value = new URLSearchParams();
  routeId.value = null;
  sessions.value = [];
  cloudView.value = { routines: [], at: null, error: null, busy: false, incomplete: false };
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [] };
});

test('each filter says how many it holds, the same as the list it shows, and «Todas» counts each one once', async () => {
  await open({ scheduled: true, crons: 2 });
  assert.equal(await countIn('all'), 5, 'two routines, one message for later, two session tasks');
  for (const f of ['all', 'scheduled', 'session', 'local']) {
    await pick(f);
    assert.equal(await countIn(f), rows(), `«${f}»: the count is what the list shows`);
  }
  assert.equal(await countIn('scheduled'), 1);
  assert.equal(await countIn('session'), 2);
  assert.equal(await countIn('local'), 2);
  assert.equal(await countIn('scheduled') + await countIn('session') + await countIn('local') + await countIn('cloud'), await countIn('all'), 'nothing counted twice');
  // The count is in the filter's accessible name too.
  assert.match(filterButton('session').getAttribute('aria-label') ?? '', /Dentro de una sesión.*2/);
});

test('an empty filter says what it is and how one is made', async () => {
  await open();
  await pick('scheduled');
  assert.equal(rows(), 0);
  assert.match(text(box), new RegExp(tr('routines.emptyFilter.scheduled').slice(0, 40)));
  assert.ok(box.querySelector('.rt-filter-empty[role=status]'), 'read out by screen readers');
  await pick('session');
  assert.match(text(box), new RegExp(tr('routines.emptyFilter.session').slice(0, 40)));
  assert.match(tr('routines.emptyFilter.session'), /asistente/, 'neutral of assistant');
  await pick('cloud');
  assert.match(text(box), new RegExp(tr('routines.emptyFilter.cloud').slice(0, 30)));
});

test('«En este equipo» with nothing in it leads to «Automatizar»', async () => {
  // Only a message for later: this computer has no routine.
  await open({ scheduled: true });
  routinesView.value = { ...routinesView.value, routines: [] };
  await flush();
  await pick('local');
  assert.equal(rows(), 0);
  assert.match(text(box), new RegExp(tr('routines.emptyFilter.local').slice(0, 40)));
  const go = [...box.querySelectorAll<HTMLButtonElement>('.rt-filter-empty button')].find((b) => text(b) === tr('routines.new.title'));
  assert.ok(go, 'a way to make one');
  await act(async () => { go!.click(); });
  assert.match(location.hash, /#\/routines\/new/);
});
