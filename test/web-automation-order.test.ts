import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { AutomationView } from '../src/shared/api.ts';

/**
 * A session's «Automatizar» view as the page reads it: an answer that left earlier never overwrites a
 * newer one, from another read or from an `automation` event. So a draft closed (saved or discarded)
 * while a slow read was on its way does not come back.
 */
const server = fakeServer({ ...EMPTY_STATE_ROUTES });
const { appState } = await import('../web/src/store.ts');
const { automationViews, loadAutomation, applyAutomation } = await import('../web/src/automation.ts');
appState.value = stateOf({ lang: 'es' });

const open = (id: string): AutomationView => ({
  sessionId: id,
  draft: { form: null, proposal: null, savedAt: 1, trials: [] } as never,
  creations: [],
} as AutomationView);
const closed = (id: string): AutomationView => ({ sessionId: id, draft: null, creations: [] } as AutomationView);

/** A read the test answers when it wants: the slow network. */
function held(path: string) {
  let answer: (v: unknown) => void = () => {};
  server.routes[`GET ${path}`] = () => new Promise((r) => { answer = r; });
  return (v: unknown) => answer(v);
}

test('a slow read that left before an event never brings back the draft the event closed', async () => {
  const release = held('/api/sessions/s1/automation');
  const reading = loadAutomation('s1');
  await settle();
  // Meanwhile the draft is saved: the server's event says it is closed.
  applyAutomation(closed('s1'));
  assert.equal(automationViews.value.s1?.draft, null);
  release(open('s1'));
  await reading;
  await settle();
  assert.equal(automationViews.value.s1?.draft, null, 'the older answer did not overwrite the newer view');
});

test('of two reads, the older answer arriving last never overwrites the newer one', async () => {
  const releaseFirst = held('/api/sessions/s2/automation');
  const first = loadAutomation('s2');
  await settle();
  server.routes['GET /api/sessions/s2/automation'] = closed('s2');
  await loadAutomation('s2');
  assert.equal(automationViews.value.s2?.draft, null, 'the second read answered first');
  releaseFirst(open('s2'));
  await first;
  await settle();
  assert.equal(automationViews.value.s2?.draft, null, 'the first, older answer is not applied');
});

test('a read that left after the last event is applied as before', async () => {
  applyAutomation(closed('s3'));
  server.routes['GET /api/sessions/s3/automation'] = open('s3');
  await loadAutomation('s3');
  assert.ok(automationViews.value.s3?.draft, 'a newer read wins over an older event');
});
