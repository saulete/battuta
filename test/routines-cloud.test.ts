import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { button, fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { CloudView } from '../web/src/api.ts';

/**
 * Rutinas and the cloud list (spec 6, 4): opened from the page's address it only
 * reads, says how old the list is and offers «Actualizar»; once the user has acted in the page,
 * opening it (navigating inside the app) and the hourly look refresh a stale list by themselves.
 * The tests run in order: the first ones are before any click or key in the page.
 */
const NOW = new Date('2026-11-06T10:00:00').getTime();
mock.timers.enable({ apis: ['setInterval', 'Date'], now: NOW });
const cloud = (at: number | null): CloudView => ({ routines: [], at, error: null, busy: false, incomplete: false });
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t } = await import('../web/src/store.ts');
const { cloudView } = await import('../web/src/usage.ts');
// The server reads the list again and pushes it with the `cloud-routines` event.
server.routes['POST /api/cloud-routines/refresh'] = () => { cloudView.value = cloud(Date.now()); return cloudView.value; };
const { userActed } = await import('../web/src/user-acted.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Routines } = await import('../web/src/screens/routines/index.ts');
// The cloud is Claude Code's: the list only refreshes by itself with it ready (spec 6).
appState.value = stateOf({ lang: 'es', ready: ['claude-code'] });
const tr = t.value;
const REFRESH = 'POST /api/cloud-routines/refresh';
const writes = () => server.calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`);

const box = document.createElement('div');
document.body.append(box);
/** Rutinas opens (its address, or a click that led here), with the server's cloud list as it is. */
async function open(at: number | null): Promise<void> {
  await act(async () => { render(null, box); });
  cloudView.value = cloud(null);
  server.routes['GET /api/cloud-routines'] = cloud(at);
  await act(async () => { render(h(Routines, {}), box); });
  await act(() => settle(20));
}

test('opened from the address, a list two hours old is only read; with no cloud routines it is a line at the end', async () => {
  await open(NOW - 2 * 3_600_000);
  assert.equal(userActed.value, false);
  assert.deepEqual(writes(), [], 'no POST: GETs only');
  assert.ok(server.to('GET /api/cloud-routines').length >= 1, 'the cached list was read');
  // None in the cloud: not at the top, a line at the end (the Oficina filter).
  assert.equal(box.querySelector('.rt-cloud-line'), null);
  assert.equal(text(box.querySelector('.rt-cloud-foot')), `${tr('cloud.footer')} · ${tr('cloud.update')}`);
  // The hourly look does not start by itself either.
  await act(async () => { mock.timers.tick(10 * 60_000); });
  await act(() => settle());
  assert.deepEqual(writes(), [], 'no POST from the clock');
});

test('opened from the address, a list never read is a quiet line at the end, with «Actualizar»', async () => {
  await open(null);
  assert.deepEqual(writes(), []);
  assert.equal(box.querySelector('.rt-cloud-line'), null, 'not the hidden session first thing');
  assert.equal(text(box.querySelector('.rt-cloud-foot')), `${tr('cloud.footer')} · ${tr('cloud.update')}`);
});

test('a fresh list says nothing more', async () => {
  await open(NOW - 10 * 60_000);
  assert.equal(box.querySelector('.rt-cloud-line'), null);
  assert.deepEqual(writes(), []);
});

test('«Actualizar» posts the refresh', async () => {
  await open(NOW - 2 * 3_600_000);
  await act(async () => { button(box.querySelector('.rt-cloud-foot')!, tr('cloud.update')).click(); });
  await act(() => settle());
  assert.deepEqual(writes(), [REFRESH]);
  server.calls.length = 0;
});

test('after the user acts in the page, opening Rutinas with a stale list refreshes it, and so does the hourly look', async () => {
  // A click somewhere in the page, as before going to Rutinas from the rail.
  document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  assert.equal(userActed.value, true);
  await open(NOW - 2 * 3_600_000);
  assert.deepEqual(writes(), [REFRESH], 'refreshed on opening');
  server.calls.length = 0;
  await open(NOW - 10 * 60_000);
  assert.deepEqual(writes(), [], 'a fresh one is not');
  // An hour and more later, with Rutinas still open.
  await act(async () => { mock.timers.tick(55 * 60_000); });
  await act(() => settle());
  assert.deepEqual(writes(), [REFRESH], 'the hourly look');
  await act(async () => { render(null, box); });
});

test('how old the cloud list is reads as when it was updated, in both languages', async () => {
  const { makeT } = await import('../src/shared/i18n/t.ts');
  const [es, en] = [makeT('es'), makeT('en')];
  assert.equal(es('cloud.stale', { when: 'hace 6 horas' }), 'Actualizado hace 6 horas');
  assert.equal(en('cloud.stale', { when: '6 hours ago' }), 'Updated 6 hours ago');
  assert.equal(es('cloud.failed', { when: 'hace 6 horas' }), 'No se pudieron actualizar las de la nube · actualizado hace 6 horas');
  assert.equal(en('cloud.failed', { when: '6 hours ago' }), 'The cloud ones could not be refreshed · updated 6 hours ago');
});
