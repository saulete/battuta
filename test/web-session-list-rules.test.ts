import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { failure, fakeServer, stateOf, summaryOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { SessionSummary } from '../src/shared/api.ts';

/**
 * The rules of «Todas las sesiones», apart from its drawing: what each filter holds and counts, the
 * order, the search, what each session admits, and a batch, which looks at each one again before
 * touching it and says how many were done, how many were not and why.
 */
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState } = await import('../web/src/store.ts');
const { sessions } = await import('../web/src/sessions.ts');
const { actionsOf, admits, countFilters, matchesFilter, newestFirst, named, whenOf, wholeDate } = await import('../web/src/components/session-list/rules.ts');
const { batchQuestion, runBatch, batchSaid } = await import('../web/src/components/session-list/batch.ts');
appState.value = stateOf({ lang: 'es' });

const DAY = 864e5;
const NOW = new Date(2026, 11, 23, 15, 0).getTime();
const at = (id: string, over: Partial<SessionSummary> = {}) => summaryOf({ id, createdAt: NOW - 40 * DAY, lastTurnAt: NOW - DAY / 24, ...over });
beforeEach(() => { server.calls.length = 0; server.routes = { ...EMPTY_STATE_ROUTES }; sessions.value = []; });

test('each filter and its count: a routine\'s run is only in «De rutina» and in «Todas»', () => {
  const list = [
    at('a'), at('b', { status: 'closed' }), at('c', { status: 'archived' }), at('r', { origin: 'routine' }),
    at('vieja', { lastTurnAt: NOW - 30 * DAY }),
  ];
  assert.deepEqual(countFilters(list, 7, NOW), { all: 5, open: 2, closed: 1, archived: 1, routine: 1, inactive: 1 });
  const ids = (f: Parameters<typeof matchesFilter>[1]) => list.filter((s) => matchesFilter(s, f, 7, NOW)).map((s) => s.id);
  assert.deepEqual(ids('open'), ['a', 'vieja']);
  assert.deepEqual(ids('routine'), ['r']);
  assert.deepEqual(ids('inactive'), ['vieja']);
  assert.deepEqual(countFilters(list, 30, NOW).inactive, 1);
});

test('newest first, by what it last did; the search takes no accents nor capitals', () => {
  const list = [at('a', { lastTurnAt: 100, createdAt: 1, updatedAt: 900 }), at('b', { lastTurnAt: 300, createdAt: 1 }), at('c', { lastTurnAt: null, createdAt: 200 })];
  assert.deepEqual(newestFirst(list).map((s) => s.id), ['b', 'c', 'a'], 'renaming one (updatedAt) does not move it');
  const names = [at('x', { name: 'Facturación de enero' }), at('y', { name: 'checkout' })];
  assert.deepEqual(named(names, ' FACTURACION').map((s) => s.id), ['x']);
  assert.equal(named(names, '  ').length, 2);
});

test('what each one admits: an open, a closed, an archived one; one finishing outside, nothing', () => {
  assert.deepEqual(actionsOf(at('a')), ['close', 'archive', 'delete']);
  assert.deepEqual(actionsOf(at('a', { status: 'closed' })), ['reopen', 'archive', 'delete']);
  assert.deepEqual(actionsOf(at('a', { status: 'archived' })), ['reopen', 'delete']);
  assert.deepEqual(actionsOf(at('a', { state: 'orphan' })), []);
  assert.equal(admits(at('a', { status: 'archived' }), 'archive'), false);
});

test('when: minutes, hours, yesterday, the day of the week, the date', () => {
  assert.equal(whenOf(NOW - 25 * 60_000, NOW), 'hace 25 min');
  assert.equal(whenOf(NOW - 3 * 3600_000, NOW), 'hace 3 h');
  assert.equal(whenOf(NOW - 20 * 3600_000, NOW), 'ayer');
  assert.equal(whenOf(NOW - 3 * DAY, NOW), 'el domingo');
  assert.equal(whenOf(NOW - 8 * DAY, NOW), '15 dic');
  assert.equal(whenOf(new Date(2025, 10, 3).getTime(), NOW), '3 nov 2025', 'another year is said');
});

test('the whole date behind «when»: the day, the month, the year and the hour', () => {
  assert.match(wholeDate(new Date(2025, 10, 3, 9, 5).getTime()), /^lunes, 3 de noviembre de 2025.*\b0?9:05$/);
});

test('the question of a batch: how many, how many work, and those it leaves out', () => {
  const list = [at('a', { state: 'running' }), at('b'), at('c', { status: 'closed' })];
  const q = batchQuestion('close', list)!;
  assert.match(q.title, /¿Cerrar 2 sesiones\?/);
  assert.match(q.body, /1 está trabajando/);
  assert.match(q.body, /1 de las elegidas se queda como está/);
  const d = batchQuestion('delete', list)!;
  assert.match(d.title, /¿Borrar 3 sesiones\?/);
  assert.match(d.body, /2 están abiertas/);
  assert.match(d.body, /7 días en la papelera de Battuta/);
  assert.equal(batchQuestion('reopen', [at('c', { status: 'closed' })]), null, 'resuming asks nothing');
  assert.doesNotMatch(batchQuestion('close', [at('b')])!.body, /trabajando/);
});

test('a batch: one after another, each looked at again; what was not done, with why', async () => {
  sessions.value = [at('a'), at('b'), at('c'), at('d')];
  for (const id of ['a', 'b', 'd']) server.routes[`POST /api/sessions/${id}/close`] = () => undefined;
  // «c» was closed from another tab while «a» was closing; «d» fails.
  server.routes['POST /api/sessions/a/close'] = () => { sessions.value = sessions.value.map((s) => (s.id === 'c' ? { ...s, status: 'closed' as const } : s)); return undefined; };
  server.routes['POST /api/sessions/b/close'] = { removed: true };
  server.routes['POST /api/sessions/d/close'] = () => failure(500, 'boom');
  const steps: string[] = [];
  const r = await runBatch('close', ['a', 'b', 'c', 'd', 'nadie'], (n, of) => steps.push(`${n}/${of}`));
  assert.deepEqual(r.done, ['a', 'b']);
  assert.deepEqual(r.undoable, ['a'], 'one that went as it was closed has nothing to undo');
  assert.deepEqual(r.failed.map((f) => [f.id, f.why]), [['c', 'changed'], ['d', 'failed'], ['nadie', 'gone']]);
  assert.deepEqual(steps, ['1/5', '2/5', '3/5', '4/5', '5/5']);
  assert.deepEqual(server.calls.map((c) => c.path), ['/api/sessions/a/close', '/api/sessions/b/close', '/api/sessions/d/close']);
  const said = batchSaid('close', r);
  assert.match(said, /^2 sesiones cerradas/);
  assert.match(said, /3 no: /);
});

test('what a batch says: only what happened', () => {
  assert.equal(batchSaid('delete', { done: ['a'], undoable: [], failed: [] }), '1 sesión, a la papelera de Battuta 7 días');
  assert.equal(batchSaid('archive', { done: [], undoable: [], failed: [{ id: 'a', why: 'gone' }] }), 'Nada archivado · 1 no: ya no estaba');
  assert.equal(
    batchSaid('delete', { done: ['a', 'b'], undoable: [], failed: [{ id: 'c', why: 'closedOnly' }, { id: 'd', why: 'closedOnly' }, { id: 'e', why: 'running' }] }),
    '2 sesiones, a la papelera de Battuta 7 días · 3 no: solo se pudo cerrar, algo suyo no ha terminado (2), un proceso la tiene abierta (1)',
  );
});
