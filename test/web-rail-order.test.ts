import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { SessionSummary } from '../src/shared/api.ts';

/**
 * What is pinned goes on top, in the order it was pinned: the rule survives the rail's session tree
 * (removed on purpose, spec 9.4) in Bandeja › Sesiones and in the project page's roots. Here: the
 * shortcut, the menu entry, its limit, and the order itself. Made-up sessions.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'POST /api/ui/pins': null });
const { appState } = await import('../web/src/store.ts');
const { act } = await import('preact/test-utils');

const HOUR = 3_600_000;
const NOW = 500 * HOUR;
const withPins = (pins: string[]) => {
  appState.value = stateOf({ lang: 'es', ui: { sidebar: { collapsed: false, width: 250 }, context: { width: 280 }, pins } as never });
};
const at = (id: string, s: Partial<SessionSummary> = {}) => summaryOf({ id, name: id, projectPath: '/w/p', createdAt: 1, lastTurnAt: NOW - 100 * HOUR, ...s });
withPins([]);

test('pinning from the page: drawn at once, one operation to the server, refused for a routine\'s run', async () => {
  const { togglePin } = await import('../web/src/pins.ts');
  withPins([]);
  togglePin({ id: 'una', name: 'una', status: 'open', origin: 'battuta' });
  assert.deepEqual(appState.value!.ui.pins, ['una']);
  togglePin({ id: 'una', name: 'una', status: 'open', origin: 'battuta' });
  assert.deepEqual(appState.value!.ui.pins, []);
  togglePin({ id: 'r', name: 'r', status: 'open', origin: 'routine' });
  assert.deepEqual(appState.value!.ui.pins, [], 'a routine\'s run is not pinned');
  for (let i = 0; i < 2; i++) await act(async () => { await settle(); });
  assert.deepEqual(server.to('POST /api/ui/pins').map((c) => c.body), [{ op: 'pin', id: 'una' }, { op: 'unpin', id: 'una' }], 'one operation each, never a whole list');
});

test('the shortcut is the key, not the letter; the menu entry; the order of what waits and what is pinned', async () => {
  const { isPinKey, pinEntry, byWaitThenPin } = await import('../web/src/pins.ts');
  const key = { altKey: true, shiftKey: true, metaKey: false, ctrlKey: false, code: 'KeyP' };
  assert.equal(isPinKey(key), true, 'on a Mac the letter is «∏»: the key is what counts');
  assert.equal(isPinKey({ ...key, code: 'KeyO' }), false);
  assert.equal(isPinKey({ ...key, metaKey: true }), false);
  withPins(['b']);
  assert.equal(pinEntry({ id: 'b', name: 'b', status: 'open', origin: 'battuta' }).label, 'Quitar de arriba');
  assert.equal(pinEntry({ id: 'c', name: 'c', status: 'open', origin: 'battuta' }).label, 'Fijar arriba');
  withPins(Array.from({ length: 50 }, (_, i) => `p${i}`));
  const full = pinEntry({ id: 'c', name: 'c', status: 'open', origin: 'battuta' });
  assert.equal(full.off, true, '50 pinned: off, with its reason');
  assert.match(full.tip!, /50/);
  // What waits (it asks something) first, then the pinned in their order, then the rest; a finished
  // turn not looked at is to see, not waiting: it keeps its place among the rest.
  withPins(['b', 'a']);
  const ask = { id: 'q', ask: 'question', toolName: 'AskUserQuestion', input: {}, createdAt: NOW } as never;
  const list = [at('c', { lastTurnAt: NOW }), at('a'), at('w', { asks: [ask] }), at('b'), at('d', { unseen: true })];
  const order = [...list].sort(byWaitThenPin<SessionSummary>((x, y) => x.id.localeCompare(y.id))).map((x) => x.id);
  assert.deepEqual(order, ['w', 'b', 'a', 'c', 'd'], 'waits, pinned in their order, the rest');
});
