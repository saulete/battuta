import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { RestartPrepView } from '../src/shared/api.ts';

/**
 * The prepared restart in the page: the bar says how many it waits for and, once
 * the wait ran out, when Battuta restarts by itself; its buttons reach the server.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'POST /api/restart/now': {}, 'POST /api/restart/cancel': {}, 'POST /api/restart/wait-more': {}, 'POST /api/restart/skip': {}, 'POST /api/restart/resumed/seen': {} });
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { GateBar, ResumedBar } = await import('../web/src/components/ConnectionBar.tsx');
const { RestartPrepDialog, restartViewOpen } = await import('../web/src/components/RestartPrepDialog.tsx');
const box = document.createElement('div');
document.body.append(box);

const prep = (over: Partial<RestartPrepView> = {}): RestartPrepView => ({
  phase: 'waiting', kind: 'relaunch', restartId: 'r1', deadline: Date.now() + 300_000, goesAt: null, proposals: [],
  rows: [
    { id: 'a', name: 'Uno', kind: 'session', state: 'working', skipped: false },
    { id: 'b', name: 'Dos', kind: 'session', state: 'stopped', skipped: false },
    { id: 'c', name: 'Tres', kind: 'session', state: 'asking', skipped: true },
  ],
  ...over,
});

async function show(lang: 'es' | 'en', p: RestartPrepView | null) {
  appState.value = stateOf({ lang, gate: { heldUntil: null, draining: false, preparing: !!p }, restartPrep: p });
  await act(async () => { render(h(GateBar, {}), box); });
  await settle();
}
const buttons = () => [...box.querySelectorAll('button')].map((b) => text(b));

test('waiting: the bar counts only what still holds the restart, with «Reiniciar ya» and «Cancelar»', async () => {
  await show('es', prep());
  const tr = t.value;
  assert.equal(box.querySelector('[role="status"]')?.getAttribute('aria-live'), 'polite');
  assert.match(text(box), new RegExp(tr('restartPrep.waiting', { n: 1 }).replace(/[()·]/g, '.')));
  assert.deepEqual(buttons(), [tr('restartPrep.now'), tr('restartPrep.cancel'), tr('restartPrep.see')]);
  server.calls.length = 0;
  await act(async () => { (box.querySelectorAll('button')[1] as HTMLButtonElement).click(); });
  await settle();
  assert.equal(server.to('POST /api/restart/cancel').length, 1);
});

test('asking, in English: when it restarts by itself, and «Wait more»', async () => {
  await show('en', prep({ phase: 'asking', goesAt: Date.now() + 120_000 }));
  const tr = t.value;
  assert.match(text(box), /restart by itself at/);
  assert.deepEqual(buttons(), [tr('restartPrep.waitMore'), tr('restartPrep.now'), tr('restartPrep.cancel'), tr('restartPrep.see')]);
});

test('restarting: only the line; nothing prepared: no bar', async () => {
  await show('es', prep({ phase: 'restarting' }));
  assert.deepEqual(buttons(), [t.value('restartPrep.see')]);
  assert.match(text(box), new RegExp(t.value('restartPrep.restarting')));
  await show('es', null);
  assert.equal(text(box), '');
});

test('«Ver» opens the wait: each line with how it is, «No esperar» only on those still holding it, Esc closes the view only', async () => {
  await show('es', prep());
  const tr = t.value;
  await act(async () => { [...box.querySelectorAll('button')].find((b) => text(b) === tr('restartPrep.see'))!.click(); });
  assert.equal(restartViewOpen.value, true);
  const view = document.createElement('div');
  document.body.append(view);
  await act(async () => { render(h(RestartPrepDialog, {}), view); });
  const dialog = view.querySelector('[role="dialog"]')!;
  assert.ok(dialog, 'a dialog');
  assert.equal(dialog.getAttribute('aria-modal'), 'true');
  const rows = [...view.querySelectorAll('.restart-rows li')].map((li) => text(li));
  assert.equal(rows.length, 3);
  assert.match(rows[0]!, new RegExp(`Uno.*${tr('restartPrep.state.working')}.*${tr('restartPrep.skip')}`));
  assert.match(rows[1]!, new RegExp(`Dos.*${tr('restartPrep.state.stopped')}`));
  assert.doesNotMatch(rows[1]!, new RegExp(tr('restartPrep.skip')));
  assert.match(rows[2]!, new RegExp(`Tres.*${tr('restartPrep.state.skipped')}`));
  const skips = [...view.querySelectorAll('.restart-rows button')].filter((b) => text(b) === tr('restartPrep.skip'));
  assert.equal(skips.length, 1);
  assert.equal(skips[0]!.getAttribute('aria-label'), tr('restartPrep.skipLabel', { name: 'Uno' }));
  server.calls.length = 0;
  await act(async () => { (skips[0] as HTMLButtonElement).click(); });
  await settle();
  assert.deepEqual(server.to('POST /api/restart/skip').map((c) => c.body), [{ id: 'a' }]);
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
  assert.equal(restartViewOpen.value, false);
  assert.equal(server.to('POST /api/restart/cancel').length, 0, 'closing the view never cancels the restart');
  await act(async () => { render(null, view); });
  view.remove();
});

test('after the restart: «retomó N sesiones» with their names, once; «Entendido» says it was seen', async () => {
  appState.value = stateOf({ lang: 'es', restartResumed: { at: Date.now(), sessions: [{ id: 'a', name: 'Informe' }, { id: 'b', name: 'Tests' }] } });
  await act(async () => { render(h(ResumedBar, {}), box); });
  const tr = t.value;
  assert.match(text(box), new RegExp(tr('restartPrep.resumedN', { n: 2, names: 'Informe, Tests' })));
  server.calls.length = 0;
  await act(async () => { (box.querySelector('button') as HTMLButtonElement).click(); });
  await settle();
  assert.equal(server.to('POST /api/restart/resumed/seen').length, 1);
  appState.value = stateOf({ lang: 'es', restartResumed: null });
  await act(async () => { render(h(ResumedBar, {}), box); });
  assert.equal(text(box), '');
});

test('«Reiniciar ya» in the view: its confirmation takes Esc first; the view stays', async () => {
  const { confirmState } = await import('../web/src/confirm.ts');
  const { ConfirmDialog } = await import('../web/src/components/ConfirmDialog.tsx');
  await show('es', prep());
  const tr = t.value;
  restartViewOpen.value = true;
  const view = document.createElement('div');
  document.body.append(view);
  await act(async () => { render(h('div', {}, h(RestartPrepDialog, {}), h(ConfirmDialog, {})), view); });
  const now = [...view.querySelectorAll('.ds-dialog button')].find((b) => text(b) === tr('restartPrep.now')) as HTMLButtonElement;
  await act(async () => { now.click(); });
  assert.ok(confirmState.value, 'it asks first');
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
  assert.equal(confirmState.value, null, 'Esc closed the confirmation');
  assert.equal(restartViewOpen.value, true, 'and not the view');
  await act(async () => { render(null, view); });
  view.remove();
  restartViewOpen.value = false;
});

test('the view closes by itself when the restart is over, so the next one does not pop open', async () => {
  await show('es', prep());
  restartViewOpen.value = true;
  await show('es', null);
  assert.equal(restartViewOpen.value, false);
});

test('a deploy’s wait: the plain «se está parando» line, nothing to cancel or cut', async () => {
  await show('es', prep({ kind: 'drain' }));
  assert.deepEqual(buttons(), []);
  assert.match(text(box), new RegExp(t.value('connection.gateDraining').slice(0, 20)));
});

test('the view lists the proposals a restart would lose, each a button to its card; none, no list', async () => {
  const { chatAnchor } = await import('../web/src/store.ts');
  const proposals = [{ id: 'p1', sessionId: 'a', sessionName: 'Uno', name: 'textos' }, { id: 'p2', sessionId: 'b', sessionName: 'Dos', name: '/battuta:resumen' }];
  await show('es', prep({ proposals }));
  const tr = t.value;
  restartViewOpen.value = true;
  const view = document.createElement('div');
  document.body.append(view);
  await act(async () => { render(h(RestartPrepDialog, {}), view); });
  const list = view.querySelector('.restart-proposals')!;
  assert.ok(list, 'a list');
  assert.equal(view.querySelector(`#${list.getAttribute('aria-labelledby')}`)?.textContent, tr('restartPrep.proposalsMany', { n: 2 }));
  assert.match(text(view), new RegExp(tr('restartPrep.proposalsMany', { n: 2 })));
  const links = [...list.querySelectorAll('button')];
  assert.equal(links.length, 2);
  assert.match(text(links[0]!.closest('li')!), /textos.*Uno/);
  assert.equal(links[1]!.getAttribute('aria-label'), tr('restartPrep.proposalLabel', { name: '/battuta:resumen', session: 'Dos' }));
  assert.equal(view.querySelector('[role="status"]')!.contains(list), false, 'not read out on every change');
  await act(async () => { (links[1] as HTMLButtonElement).click(); });
  assert.equal(restartViewOpen.value, false, 'the view closes');
  assert.deepEqual(chatAnchor.value, { sessionId: 'b', itemId: 'p2' });
  assert.match(location.hash, /#\/session\/b/);
  await act(async () => { render(null, view); });
  await show('es', prep({ proposals: [] }));
  restartViewOpen.value = true;
  await act(async () => { render(h(RestartPrepDialog, {}), view); });
  assert.equal(view.querySelector('.restart-proposals'), null);
  await act(async () => { render(null, view); });
  view.remove();
  restartViewOpen.value = false;
});

test('a confirmation before restarting or closing says how many proposals would be lost; none or unreadable, nothing', async () => {
  const { lossLine } = await import('../web/src/restart-loss.ts');
  appState.value = stateOf({ lang: 'es' });
  const tr = t.value;
  server.routes['GET /api/restart'] = prep({ phase: 'idle', rows: [], proposals: [{ id: 'p1', sessionId: 'a', sessionName: 'Uno', name: 'textos' }] });
  assert.equal(await lossLine(), tr('restartPrep.confirmProposalsOne'));
  server.routes['GET /api/restart'] = prep({ phase: 'idle', rows: [], proposals: [1, 2, 3].map((i) => ({ id: `p${i}`, sessionId: 'a', sessionName: 'Uno', name: `n${i}` })) });
  assert.equal(await lossLine(), tr('restartPrep.confirmProposalsMany', { n: 3 }));
  server.routes['GET /api/restart'] = prep({ phase: 'idle', rows: [], proposals: [] });
  assert.equal(await lossLine(), '');
  delete server.routes['GET /api/restart'];
  assert.equal(await lossLine(), '');
});

test('a deploy taking over closes the view: nothing in it could be done', async () => {
  await show('es', prep());
  restartViewOpen.value = true;
  await show('es', prep({ kind: 'drain' }));
  assert.equal(restartViewOpen.value, false);
});
