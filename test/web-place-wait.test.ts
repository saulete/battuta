import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * A start waiting for a place: the line says which cap, why there is one, and links to the
 * person's sessions of that assistant that hold one; fewer links than places taken say the rest are
 * not seen here.
 */
fakeServer({ ...EMPTY_STATE_ROUTES });
const { appState } = await import('../web/src/store.ts');
const { sessions } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { PlaceWaitBanner } = await import('../web/src/components/PlaceWait.tsx');
const box = document.createElement('div');
document.body.append(box);

async function draw(s: ReturnType<typeof summaryOf>) {
  appState.value = stateOf({ lang: 'es' });
  await act(async () => { render(null, box); });
  await act(async () => { render(h(PlaceWaitBanner, { s }), box); });
  await act(async () => { await settle(); });
}

test('the person\'s cap: why, and a link to each session holding a place', async () => {
  const waiting = summaryOf({ id: 'w', name: 'Nueva', assistant: 'opencode', state: 'starting', placeWait: { cap: 'person', running: 3, limit: 3, since: 1 } });
  sessions.value = [
    waiting,
    summaryOf({ id: 'a', name: 'Informe', assistant: 'opencode', state: 'running' }),
    summaryOf({ id: 'b', name: 'Precios', assistant: 'opencode', state: 'requires_action' }),
    summaryOf({ id: 'c', name: 'Dormida', assistant: 'opencode', state: 'dormant' }),
    summaryOf({ id: 'd', name: 'Claude', assistant: 'claude-code', state: 'running' }),
  ];
  await draw(waiting);
  const t = text(box);
  assert.match(t, /3 de 3/);
  assert.match(t, /memoria/, 'why there is a cap');
  const links = [...box.querySelectorAll<HTMLElement>('button')].map((b) => text(b));
  assert.deepEqual(links, ['Informe', 'Precios'], 'only its own assistant\'s sessions that hold a place');
  assert.match(t, /otras/, 'three taken, two seen: the rest are not seen here');
  assert.equal(box.querySelector('[role="status"]') !== null, true);
});

test('the server\'s cap with none of the person\'s: says the places are others\'', async () => {
  const waiting = summaryOf({ id: 'w', name: 'Nueva', assistant: 'opencode', state: 'starting', placeWait: { cap: 'total', running: 6, limit: 6, since: 1 } });
  sessions.value = [waiting];
  await draw(waiting);
  assert.match(text(box), /6 de 6/);
  assert.equal(box.querySelectorAll('button').length, 0);
  assert.match(text(box), /otras personas|otras sesiones/);
});
