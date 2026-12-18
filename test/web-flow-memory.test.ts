import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FlowMemoryView } from '../src/shared/api.ts';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES, type Routes } from './web-dom.ts';

/**
 * «Memoria del flujo» in the Ajustes of a routine with steps: what the flow keeps between runs,
 * folded until the person asks for it, «Empezar de cero» with its confirmation and «Volver a la
 * anterior». The server decides both; the page only paints what it answers.
 */

let box!: HTMLDivElement;

async function open(memory: FlowMemoryView, routes: Routes = {}): Promise<void> {
  fakeServer({ ...EMPTY_STATE_ROUTES, 'GET /api/routines/rf/flow/memory': memory, ...routes });
  const { appState } = await import('../web/src/store.ts');
  const { render, h } = await import('preact');
  const { act } = await import('preact/test-utils');
  const { MemorySection } = await import('../web/src/screens/routines/settings/memory.tsx');
  appState.value = stateOf({ lang: 'es' });
  box = document.createElement('div');
  document.body.append(box);
  await act(async () => { render(h(MemorySection, { routineId: 'rf' }), box); });
  await act(async () => { await settle(); });
}

const close = async () => {
  const { render } = await import('preact');
  const { act } = await import('preact/test-utils');
  await act(async () => { render(null, box); });
  box.remove();
};

const button = (label: string) => [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === label);

test('the memory is folded until asked for, and says what it keeps', async () => {
  await open({ estado: { siguiente: 7, hechas: { busqueda: '2026-12-01' } }, at: Date.now(), canGoBack: true });
  assert.match(text(box), /Memoria del flujo/);
  assert.match(text(box), /Lo que el flujo recuerda de una ejecución a la siguiente, por ejemplo por dónde iba\./);
  assert.doesNotMatch(text(box), /lo leen el reparto/, 'in plain words, not the engine\'s');
  assert.doesNotMatch(text(box), /"siguiente": 7/, 'folded at first');
  const { act } = await import('preact/test-utils');
  await act(async () => { button('Ver lo que guarda')!.click(); });
  assert.match(text(box), /"siguiente": 7/);
  assert.match(text(box), /"busqueda": "2026-12-01"/);
  await act(async () => { button('Ocultar lo que guarda')!.click(); });
  assert.doesNotMatch(text(box), /"siguiente": 7/);
  await close();
});

test('«Empezar de cero» asks first; «Volver a la anterior» drops the one in force', async () => {
  const afterReset: FlowMemoryView = { estado: {}, at: Date.now(), canGoBack: true };
  const afterBack: FlowMemoryView = { estado: { siguiente: 6 }, at: Date.now(), canGoBack: false };
  let reset = 0;
  let back = 0;
  await open({ estado: { siguiente: 7 }, at: Date.now(), canGoBack: true }, {
    'POST /api/routines/rf/flow/memory/reset': () => { reset++; return afterReset; },
    'POST /api/routines/rf/flow/memory/back': () => { back++; return afterBack; },
  });
  const { act } = await import('preact/test-utils');
  await act(async () => { button('Volver a la anterior')!.click(); });
  await act(async () => { await settle(); });
  assert.equal(back, 1);
  assert.equal(button('Volver a la anterior')!.disabled, true, 'nothing before the one in force now');
  await act(async () => { button('Empezar de cero')!.click(); });
  assert.match(text(box), /La memoria quedará vacía/);
  assert.equal(reset, 0, 'nothing is dropped before the yes');
  const confirm = box.querySelector<HTMLElement>('.rt-confirm')!;
  await act(async () => { confirm.querySelector<HTMLButtonElement>('button:not(:first-child)')!.click(); });
  await act(async () => { await settle(); });
  assert.equal(reset, 1);
  assert.match(text(box), /Todavía no recuerda nada/);
  assert.doesNotMatch(text(box), /Ver lo que guarda/, 'nothing to see when it is empty');
  assert.equal(button('Empezar de cero')!.disabled, true);
  assert.equal(button('Volver a la anterior')!.disabled, false, 'the old one is one step back');
  await close();
});

test('an empty memory says so and offers nothing that would do nothing', async () => {
  await open({ estado: {}, at: null, canGoBack: false });
  assert.match(text(box), /Todavía no recuerda nada/);
  assert.equal(button('Empezar de cero')!.disabled, true);
  assert.equal(button('Volver a la anterior')!.disabled, true);
  await close();
});
