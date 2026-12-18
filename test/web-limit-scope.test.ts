import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { RoutineView } from '../src/shared/api.ts';

/**
 * The plan limit is Claude's: it only holds its own sessions and AI runs, and the bar
 * says whose it is. With everything else on another provider, the bar is not shown at all.
 */
fakeServer(EMPTY_STATE_ROUTES);
const { appState } = await import('../web/src/store.ts');
const { limits, limitHoldsClaude } = await import('../web/src/usage.ts');
const { sessions } = await import('../web/src/sessions.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { LimitBar } = await import('../web/src/components/ConnectionBar.tsx');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');

appState.value = stateOf({ lang: 'es' });
const box = document.createElement('div');
document.body.append(box);
const empty = () => { limits.value = []; sessions.value = []; routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [] }; };
afterEach(async () => { await act(async () => { render(null, box); }); empty(); });

async function show(): Promise<string> {
  await act(async () => { render(null, box); });
  await act(async () => { render(h(LimitBar, {}), box); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  return box.textContent ?? '';
}
const limited = () => { limits.value = [{ type: 'seven_day', status: 'rejected', resetsAt: Date.now() + 3_600_000, utilization: null, at: Date.now() }]; };
const routine = (over: Partial<RoutineView> = {}): RoutineView => ({
  id: 'r1', name: 'resumen', projectPath: '/w', kind: 'ai', schedule: '0 9 * * *', missed: 'once', notify: 'problems',
  paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [], ...over,
});

test('nothing of Claude’s waits, no bar; a Claude session brings it back and it says whose limit it is', async () => {
  limited();
  sessions.value = [summaryOf({ id: 's1', provider: 'ollama-cloud', state: 'running' })];
  routinesView.value = { routines: [routine({ model: 'ollama-cloud/gpt-oss:120b' })], scheduled: [], proposals: [], attention: [] };
  assert.equal(await show(), '', 'every session and routine on another provider: nothing to wait for');
  assert.equal(limitHoldsClaude.value, false);

  sessions.value = [summaryOf({ id: 's2', provider: 'claude', state: 'running' })];
  const text = await show();
  assert.equal(limitHoldsClaude.value, true);
  assert.match(text, /plan de Claude/);
  assert.match(text, /otros proveedores siguen/);
});

test('a scheduled message due for a Claude session holds the bar, open or not', async () => {
  limited();
  sessions.value = [summaryOf({ id: 'c1', status: 'closed', provider: 'claude' })];
  routinesView.value = { routines: [], scheduled: [{ id: 'm1', sessionId: 'c1', text: 'x', at: 0, createdAt: 1, attempts: 0 }], proposals: [], attention: [] };
  assert.equal(limitHoldsClaude.value, true, 'it waits and reopens it when it goes');
  sessions.value = [summaryOf({ id: 'o1', status: 'closed', provider: 'ollama-cloud' })];
  routinesView.value = { routines: [], scheduled: [{ id: 'm2', sessionId: 'o1', text: 'x', at: 0, createdAt: 1, attempts: 0 }], proposals: [], attention: [] };
  assert.equal(limitHoldsClaude.value, false);
  assert.equal(await show(), '');
});

test('an AI routine of Claude holds it too, even with no session open', async () => {
  limited();
  sessions.value = [];
  routinesView.value = { routines: [routine()], scheduled: [], proposals: [], attention: [] };
  assert.equal(limitHoldsClaude.value, true);
  routinesView.value = { routines: [routine({ model: 'ollama-cloud/gpt-oss:120b' })], scheduled: [], proposals: [], attention: [] };
  assert.equal(limitHoldsClaude.value, false);
  assert.equal(await show(), '');
});
