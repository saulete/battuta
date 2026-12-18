import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { MAX_PROJECT_FOLDS } from '../src/shared/api.ts';

// The folded panels of a project's page, for this person (ui.json, `projectFolds`): read at the click,
// saved as their own block, the oldest projects dropped past the limit.

const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'POST /api/ui': undefined });
const { appState } = await import('../web/src/store.ts');
const { isPanelOpen, toggleProjectPanel } = await import('../web/src/ui-prefs.ts');

beforeEach(() => {
  appState.value = stateOf({ lang: 'es' });
  server.calls.length = 0;
});

const saved = () => server.to('POST /api/ui').map((c) => c.body as { projectFolds?: Record<string, string[]> });

test('every panel is unfolded until folded; a server older than the block reads the same', () => {
  assert.equal(isPanelOpen('p1', 'versions'), true);
  appState.value = { ...appState.value!, ui: { ...appState.value!.ui, projectFolds: undefined } };
  assert.equal(isPanelOpen('p1', 'versions'), true);
  appState.value = { ...appState.value!, ui: { ...appState.value!.ui, projectFolds: { p1: ['versions'] } } };
  for (const odd of ['constructor', '__proto__', 'toString']) assert.equal(isPanelOpen(odd, 'versions'), true, `a name every object has: ${odd}`);
});

test('folding saves only its block, per project; two quick clicks on two panels keep both', async () => {
  toggleProjectPanel('p1', 'versions');
  toggleProjectPanel('p1', 'waiting');
  await settle();
  assert.equal(isPanelOpen('p1', 'versions'), false);
  assert.equal(isPanelOpen('p1', 'waiting'), false);
  assert.equal(isPanelOpen('p2', 'versions'), true, 'another project keeps its own');
  assert.deepEqual(saved().at(-1), { projectFolds: { p1: ['versions', 'waiting'] } }, 'only this block is sent');
  toggleProjectPanel('p1', 'versions');
  toggleProjectPanel('p1', 'waiting');
  await settle();
  assert.deepEqual(saved().at(-1), { projectFolds: {} }, 'all unfolded: the project leaves the block');
});

test('an id the server would refuse is never saved: the block stays good for every other project', async () => {
  appState.value = { ...appState.value!, ui: { ...appState.value!.ui, projectFolds: { p1: ['versions'] } } };
  for (const odd of ['constructor', 'team.p1', '']) {
    assert.doesNotThrow(() => toggleProjectPanel(odd, 'versions'), odd);
    assert.equal(isPanelOpen(odd, 'versions'), true, `${odd || '(empty)'} stays unfolded`);
  }
  await settle();
  assert.equal(saved().length, 0, 'nothing sent that would be refused');
  toggleProjectPanel('p2', 'versions');
  await settle();
  assert.deepEqual(saved().at(-1), { projectFolds: { p1: ['versions'], p2: ['versions'] } });
});

test('past the limit the project folded longest ago is forgotten', async () => {
  const many = Object.fromEntries(Array.from({ length: MAX_PROJECT_FOLDS }, (_, i) => [`p${i}`, ['versions']]));
  appState.value = { ...appState.value!, ui: { ...appState.value!.ui, projectFolds: many as never } };
  toggleProjectPanel('p0', 'waiting');
  toggleProjectPanel('new', 'versions');
  await settle();
  const last = saved().at(-1)!.projectFolds!;
  assert.equal(Object.keys(last).length, MAX_PROJECT_FOLDS);
  assert.ok(!('p1' in last), 'the oldest untouched one went');
  assert.deepEqual(last.p0, ['versions', 'waiting'], 'one just touched is the newest');
  assert.deepEqual(last.new, ['versions']);
});
