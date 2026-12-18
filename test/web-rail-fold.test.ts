import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { MODULES } from '../src/shared/modules.ts';

/**
 * The rail folds by itself while a session's work canvas is open (rail + list + canvas + chat would
 * be four columns) and unfolds when it closes, without touching the width or the fold saved in
 * ui.json. «Desplegar» pressed meanwhile unfolds it for that canvas only, saving nothing.
 */
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { WorkspaceSplit } = await import('../web/src/shell/WorkspaceSplit.tsx');
const { workCanvasOpen, railShownCollapsed, toggleRail } = await import('../web/src/shell/rail-fold.ts');
appState.value = stateOf({ lang: 'es', modules: { profile: 'development', start: 'development', on: MODULES.map((m) => m.id), ask: false } });
const box = document.createElement('div');
document.body.append(box);

const split = (activeWork: 'files' | null, isMobile = false) => h(WorkspaceSplit, {
  inbox: h('div', null, 'lista'), work: h('div', null, 'lienzo'), chat: h('div', null, 'chat'),
  workTabs: [{ id: 'files', label: 'Ficheros', icon: 'folder' }], activeWork, onSelectWork: () => {}, onCloseWork: () => {},
  fullscreen: false, onToggleFullscreen: () => {}, isMobile,
});

test('the canvas open folds the rail; closed, the saved fold comes back', async () => {
  await act(async () => { render(split(null), box); });
  assert.equal(workCanvasOpen.value, false);
  assert.equal(railShownCollapsed(false), false, 'unfolded as saved');
  await act(async () => { render(split('files'), box); });
  assert.equal(workCanvasOpen.value, true);
  assert.equal(railShownCollapsed(false), true, 'folded while the canvas is open');
  await act(async () => { render(split(null), box); });
  assert.equal(railShownCollapsed(false), false, 'unfolded again');
  await act(async () => { render(split('files'), box); });
  await act(async () => { render(null, box); });
  assert.equal(workCanvasOpen.value, false, 'gone with the split');
});

test('a phone has no rail to fold', async () => {
  await act(async () => { render(split('files', true), box); });
  assert.equal(workCanvasOpen.value, false);
  await act(async () => { render(null, box); });
});

test('«Desplegar» with the canvas open unfolds it for now and saves nothing', async () => {
  const saved: boolean[] = [];
  const save = (collapsed: boolean) => { saved.push(collapsed); };
  await act(async () => { render(split('files'), box); });
  toggleRail(false, save);
  assert.equal(railShownCollapsed(false), false, 'unfolded for this canvas');
  toggleRail(true, save);
  assert.equal(railShownCollapsed(true), true, 'folded again');
  toggleRail(true, save);
  assert.equal(railShownCollapsed(true), false, 'unfolded even with the fold saved');
  assert.deepEqual(saved, [], 'nothing saved');
  await act(async () => { render(split(null), box); });
  await settle();
  assert.equal(railShownCollapsed(true), true, 'the canvas closed: what is saved');
  toggleRail(true, save);
  assert.deepEqual(saved, [false], 'without a canvas the button saves as always');
  await act(async () => { render(null, box); });
  void server;
});
