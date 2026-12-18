import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { SessionSummary } from '../src/shared/api.ts';

/**
 * The model in the redesign's drawer of details (spec 6): the one the session chose, or the one its
 * process reports, named as the menus name it. The tree cards' «only if it is not the default»
 * badge went with the narrow panel; the drawer says the model of the session on screen, plainly.
 */
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/sessions/*/context': { context: null },
});
const { appState, t } = await import('../web/src/store.ts');
const { catalog } = await import('../web/src/catalog.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { DetailsDrawer } = await import('../web/src/shell/DetailsDrawer.tsx');

const box = document.createElement('div');
document.body.append(box);
async function flush() { for (let i = 0; i < 4; i++) await act(async () => { await settle(); }); }
afterEach(async () => { await act(async () => { render(null, box); }); server.calls.length = 0; });

const CATALOG = [
  { value: 'default', displayName: 'Default', description: 'Opus 5.5 · Best for everyday work', efforts: [] as string[] },
  { value: 'claude-opus-5-5', displayName: 'Opus 5.5', description: '', efforts: [] as string[] },
  { value: 'claude-fable-5-2', displayName: 'Fable 5.2', description: '', efforts: [] as string[] },
];

const modelText = () => text(box.querySelector('.bt-details-section .ds-mono'));

async function show(s: SessionSummary): Promise<void> {
  appState.value = stateOf({ lang: 'es' });
  await act(async () => {
    render(h(DetailsDrawer, { session: s, open: true, onClose: () => {} }), box);
  });
  await flush();
}

test('the drawer names the model as the menus do, from the chosen reference or the raw one', async () => {
  catalog.value = { models: CATALOG, account: null };

  await show(summaryOf({ id: 's1', name: 'coordina', modelRef: 'claude/fable-5-2', model: 'claude-fable-5-2' }));
  assert.equal(modelText(), 'Claude · Fable 5.2', 'the chosen reference, named as people read it');

  await act(async () => { render(null, box); });
  await show(summaryOf({ id: 's2', name: 'vieja', modelRef: null, model: 'claude-opus-5-5' }));
  assert.equal(modelText(), 'Claude · Opus 5.5', 'a session without a process: the raw id of its last answer, named');
});

test('a session with no model at all runs the default, and the drawer names it', async () => {
  catalog.value = { models: CATALOG, account: null };
  await show(summaryOf({ id: 's1', name: 'nueva', modelRef: null, model: null }));
  assert.equal(
    modelText(),
    t.value('modelMenu.defaultNamed', { model: 'Claude · Opus 5.5' }),
    'the default, named after what the catalog says it is today',
  );
});
