import './web-dom.ts';
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { nextFrame, settle, stateOf, text } from './web-dom.ts';
import type { FlowCardStep } from '../src/shared/api.ts';
import { appState } from '../web/src/store.ts';
import { render, h } from 'preact';
import { act } from 'preact/test-utils';

const { NARROW_QUERY } = await import('../web/src/design/layout.ts');
const { FlowSteps } = await import('../web/src/components/FlowSteps.tsx');
type FlowLive = import('../web/src/components/FlowSteps.tsx').FlowLive;

/**
 * The steps of a routine with steps as one vertical column (C2): a real list of buttons, a long flow
 * that just scrolls, a branch indented under its step, the card of the pressed step to the right on
 * a desk and from the bottom on a phone, the live counts of a run, and every word of the flow as
 * text.
 */

const noun = { one: 'factura', many: 'facturas' };
const box = document.createElement('div');
document.body.append(box);

const draw = async (steps: FlowCardStep[], live?: FlowLive): Promise<void> => {
  await act(async () => { render(h(FlowSteps, { steps, noun, ...(live ? { live } : {}) }), box); });
  await act(() => settle(6));
};

const step = (over: Partial<FlowCardStep> & { id: string }): FlowCardStep => ({ kind: 'code', explica: `Hace ${over.id}.`, ...over });

beforeEach(async () => {
  await act(async () => { render(null, box); });
  appState.value = stateOf({ lang: 'es' });
});

test('a long flow of twelve steps is one list that goes down, each step a button of its own', async () => {
  const steps = Array.from({ length: 12 }, (_, i) => step({ id: `s${i + 1}`, explica: `Paso ${i + 1} de la cadena.` }));
  await draw(steps);
  const items = [...box.querySelectorAll<HTMLElement>('ol.fv-steps > li[data-flow-step]')];
  assert.equal(items.length, 12);
  assert.equal(items[0]!.getAttribute('data-flow-step'), 's1');
  assert.equal(items[11]!.getAttribute('data-flow-step'), 's12');
  assert.match(text(items[11]), /Paso 12 de la cadena/);
  assert.equal(box.querySelector('ol.fv-steps')!.getAttribute('aria-label'), 'Los pasos del flujo');
  const buttons = [...box.querySelectorAll<HTMLButtonElement>('.fv-step-btn')];
  assert.equal(buttons.length, 12);
  for (const b of buttons) {
    assert.equal(b.tagName, 'BUTTON', 'every step is a real button');
    assert.equal(b.getAttribute('type'), 'button');
    assert.equal(b.tabIndex, 0, 'it is reached with Tab');
  }
});

test('Tab, Enter and Esc: the card opens and closes and the focus comes back to its step', async () => {
  const steps = [step({ id: 'leer', kind: 'ai', explica: 'Lee la factura.', ai: { mode: 'read', model: 'deepseek/flash', service: { provider: 'deepseek', name: 'DeepSeek' } } }), step({ id: 'comparar', explica: 'Compara con el pedido.' })];
  await draw(steps);
  const target = box.querySelector<HTMLButtonElement>('[data-flow-step="comparar"] .fv-step-btn')!;
  target.focus();
  assert.equal(document.activeElement, target, 'the step takes the focus, as Tab would leave it');
  assert.equal(target.getAttribute('aria-expanded'), 'false');
  await act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
  assert.equal(target.getAttribute('aria-expanded'), 'true');
  const aside = box.querySelector('.fv-detail-aside')!;
  assert.ok(aside, 'the card is beside the column');
  assert.match(text(aside), /Paso 2/);
  assert.match(text(aside), /Compara con el pedido/);
  assert.match(text(aside), /No lee ficheros del proyecto/);
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
  await act(() => nextFrame());
  assert.equal(target.getAttribute('aria-expanded'), 'false');
  assert.doesNotMatch(text(aside), /Compara con el pedido/, 'the card is closed');
  assert.match(text(aside), /Pulsa un paso para ver su ficha/);
  assert.equal(document.activeElement, target, 'Esc gives the focus back to the step');
});

test('a branch («si no cuadra…») hangs indented under the step it depends on', async () => {
  const steps = [
    step({ id: 'leer', kind: 'ai', explica: 'Lee la factura.' }),
    step({ id: 'comparar', explica: 'La compara con el pedido.' }),
    step({ id: 'nota', kind: 'ai', when: 'comparar.estado != correcta', explica: 'Escribe la nota solo si no cuadra.' }),
    step({ id: 'revisar', kind: 'approval', when: 'comparar.estado != correcta', explica: 'Te pide tu decisión.' }),
    step({ id: 'exportar', perRun: true, explica: 'Deja la hoja al terminar.' }),
  ];
  await draw(steps);
  const branch = box.querySelector<HTMLElement>('[data-flow-step="nota"]')!;
  assert.ok(branch.classList.contains('fv-step--branch'));
  assert.match(text(branch), /Solo si no es correcta/, 'in plain words, without the step\'s id');
  assert.doesNotMatch(text(branch), /comparar|paso 2/);
  assert.ok(box.querySelector<HTMLElement>('[data-flow-step="revisar"]')!.classList.contains('fv-step--branch'));
  assert.equal(box.querySelector<HTMLElement>('[data-flow-step="comparar"]')!.classList.contains('fv-step--branch'), false);
  assert.match(text(box.querySelector('[data-flow-step="exportar"]')!), /al terminar todos/);
  assert.match(text(box), /Si un paso se hace o no lo decide siempre un paso automático/);
});

test('the list says the condition short and plain; the card keeps the long form with its step and field', async () => {
  const refer = step({ id: 'comparar', explica: 'Compara con el pedido.' });
  const cases = [
    ['comparar.estado == correcta', 'si es correcta', 'if it is correcta'],
    ['comparar.estado != correcta', 'si no es correcta', 'if it is not correcta'],
    ['comparar.estado en [correcta]', 'si es correcta', 'if it is correcta'],
    ['comparar.estado en [correcta, "dudosa con espacio"]', 'si estado es correcta o dudosa con espacio', 'if estado is correcta or dudosa con espacio'],
    ['comparar.estado en [correcta, null]', 'si estado es correcta o nada', 'if estado is correcta or nothing'],
    ['comparar.estado != null', 'si hay estado', 'if there is estado'],
    ['comparar.estado == null', 'si no hay estado', 'if there is no estado'],
    ['comparar.fallo != null', 'si falla', 'if it fails'],
  ] as const;
  for (const [when, es, en] of cases) {
    appState.value = stateOf({ lang: 'es' });
    await draw([refer, step({ id: 'rama', when, explica: 'La rama.' })]);
    assert.equal(text(box.querySelector('[data-flow-step="rama"] .fv-branch')), `Solo ${es}`, when);
    appState.value = stateOf({ lang: 'en' });
    await draw([refer, step({ id: 'rama', when, explica: 'The branch.' })]);
    assert.equal(text(box.querySelector('[data-flow-step="rama"] .fv-branch')), `Only ${en}`, when);
  }
  // A step after the person's decision: the button's own words, never its id.
  appState.value = stateOf({ lang: 'es' });
  const decide = step({ id: 'revisar', kind: 'approval', explica: 'Te enseña el cobro.', outputs: [{ id: 'enviar', text: 'Enviarlo' }, { id: 'llamar', text: 'Mejor llamar' }] });
  await draw([decide, step({ id: 'rama', when: 'revisar.salida == enviar', explica: 'Lo deja.' })]);
  assert.equal(text(box.querySelector('[data-flow-step="rama"] .fv-branch')), 'Solo si eliges «Enviarlo»');
  await draw([decide, step({ id: 'rama', when: 'revisar.salida != llamar', explica: 'Lo deja.' })]);
  assert.equal(text(box.querySelector('[data-flow-step="rama"] .fv-branch')), 'Solo si no eliges «Mejor llamar»');
  await draw([decide, step({ id: 'rama', when: 'revisar.salida en [enviar, llamar]', explica: 'Lo deja.' })]);
  assert.equal(text(box.querySelector('[data-flow-step="rama"] .fv-branch')), 'Solo si eliges «Enviarlo» o «Mejor llamar»');
  // A `null` or a button it does not have: said as the drawing says it, never «si eliges «null»».
  await draw([decide, step({ id: 'rama', when: 'revisar.salida == null', explica: 'Lo deja.' })]);
  assert.equal(text(box.querySelector('[data-flow-step="rama"] .fv-branch')), 'Solo si no hay salida');
  await draw([decide, step({ id: 'rama', when: 'revisar.salida == otro', explica: 'Lo deja.' })]);
  assert.doesNotMatch(text(box.querySelector('[data-flow-step="rama"] .fv-branch')), /eliges/);
  // The card says the same, without «Solo si»: its label is already «Cuándo».
  appState.value = stateOf({ lang: 'es' });
  await draw([refer, step({ id: 'rama', when: 'comparar.estado != correcta', explica: 'La rama.' })]);
  await act(async () => { box.querySelector<HTMLButtonElement>('[data-flow-step="rama"] .fv-step-btn')!.click(); });
  const said = [...box.querySelectorAll('.fv-detail-aside .fv-facts dd')].map(text).find((t) => t.startsWith('en el paso 1'));
  assert.equal(said, 'en el paso 1 (comparar) «estado» no es «correcta»');
});

test('the page reads only the operators the format admits; another line is said as unreadable', async () => {
  const refer = step({ id: 'comparar', explica: 'Compara.' });
  for (const when of ['comparar.estado = correcta', 'comparar.total < 100', 'comparar.total > 100', 'comparar.estado existe']) {
    await draw([refer, step({ id: 'rama', when, explica: 'La rama.' })]);
    assert.equal(text(box.querySelector('[data-flow-step="rama"] .fv-branch')), 'Solo si se cumple una condición que no se pudo leer', when);
  }
  // The card says the same under «Cuándo».
  await draw([refer, step({ id: 'rama', when: 'comparar.total < 100', explica: 'La rama.' })]);
  await act(async () => { box.querySelector<HTMLButtonElement>('[data-flow-step="rama"] .fv-step-btn')!.click(); });
  const said = [...box.querySelectorAll('.fv-detail-aside .fv-facts dd')].map(text).find((t) => t.startsWith('una condición'));
  assert.equal(said, 'una condición que no se pudo leer');
});

test('a run going: each box says how many cases are in it and the screen goes to the running step', async () => {
  const steps = [step({ id: 'leer', kind: 'ai', explica: 'Lee la factura.' }), step({ id: 'comparar', explica: 'Compara con el pedido.' }), step({ id: 'exportar', perRun: true, explica: 'Deja la hoja.' })];
  const live: FlowLive = {
    status: 'running', total: 6,
    steps: {
      leer: { done: 4, running: 0, waiting: 0, failed: 1, skipped: 0, pending: 1 },
      comparar: { done: 2, running: 1, waiting: 0, failed: 1, skipped: 2, pending: 1 },
      exportar: { done: 0, running: 0, waiting: 0, failed: 0, skipped: 0, pending: 0, run: 'pending' },
    },
  };
  const seen: string[] = [];
  const original = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = function scrollIntoView() { seen.push(this.getAttribute('data-flow-step') ?? ''); };
  try {
    await draw(steps, live);
    assert.match(text(box.querySelector('[data-flow-step="leer"]')!), /4 hechos/);
    assert.match(text(box.querySelector('[data-flow-step="leer"]')!), /1 fallaron/);
    assert.match(text(box.querySelector('[data-flow-step="comparar"]')!), /1 ahora/);
    assert.match(text(box.querySelector('[data-flow-step="comparar"]')!), /Va por aquí/);
    assert.match(text(box.querySelector('[data-flow-step="exportar"]')!), /Al final/);
    assert.equal(box.querySelector('[data-flow-step="comparar"] .fv-step-btn')!.getAttribute('aria-current'), 'step');
    assert.deepEqual(seen, ['comparar'], 'the screen goes to the step that is running');
  } finally {
    HTMLElement.prototype.scrollIntoView = original;
  }
});

test('the live column goes to the running step when it opens and follows only until the person moves', async () => {
  const steps = [step({ id: 'leer', explica: 'Lee.' }), step({ id: 'comparar', explica: 'Compara.' }), step({ id: 'nota', explica: 'Escribe.' }), step({ id: 'revisar', explica: 'Revisa.' })];
  const liveAt = (id: string): FlowLive => ({
    status: 'running', total: 3,
    steps: Object.fromEntries(steps.map((s) => [s.id, { done: 0, running: s.id === id ? 1 : 0, waiting: 0, failed: 0, skipped: 0, pending: s.id === id ? 0 : 3 }])) as FlowLive['steps'],
  });
  const seen: string[] = [];
  const original = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = function scrollIntoView() { seen.push(this.getAttribute('data-flow-step') ?? ''); };
  const fresh = async (id: string): Promise<void> => {
    await act(async () => { render(null, box); });
    seen.length = 0;
    await draw(steps, liveAt(id));
  };
  try {
    await fresh('comparar');
    assert.deepEqual(seen, ['comparar'], 'the panel goes to the running step when it opens');
    await draw(steps, liveAt('nota'));
    assert.deepEqual(seen, ['comparar', 'nota'], 'and follows it while nobody moves');

    // A scroll of the person stops it, even after our own jump's scroll event.
    await act(async () => { await new Promise((done) => setTimeout(done, 320)); });
    document.dispatchEvent(new Event('scroll'));
    await draw(steps, liveAt('revisar'));
    assert.deepEqual(seen, ['comparar', 'nota'], 'a scroll stops following');

    // Focus in the column stops it too.
    await fresh('comparar');
    await act(async () => { box.querySelector<HTMLButtonElement>('[data-flow-step="leer"] .fv-step-btn')!.focus(); });
    await draw(steps, liveAt('nota'));
    assert.deepEqual(seen, ['comparar'], 'focus stops following');

    // And an open step card.
    await fresh('comparar');
    await act(async () => { box.querySelector<HTMLButtonElement>('[data-flow-step="leer"] .fv-step-btn')!.click(); });
    await draw(steps, liveAt('nota'));
    assert.deepEqual(seen, ['comparar'], 'an open card stops following');
  } finally {
    HTMLElement.prototype.scrollIntoView = original;
  }
});

test('everything the flow says is text: an <img>, a Markdown link or a tag in a field is painted as written', async () => {
  const steps = [step({
    id: 'leer', kind: 'ai', explica: 'Lee <img src="https://example.com/x.png"> y [el enlace](https://example.com).',
    ai: { mode: 'read', model: 'fake/flash', service: { provider: 'fake', name: '<b>Servicio</b>' } },
  }), step({ id: 'comparar', explica: 'Compara.' }), step({ id: 'nota', kind: 'ai', when: 'comparar.estado == "<b>correcta</b>"', explica: 'Escribe la nota.' }),
  step({ id: 'revisar', kind: 'approval', explica: 'Te enseña la factura.', fields: ['Número', '<b>Proveedor</b>'], outputs: [{ id: 'ok', text: '[Aceptar](https://example.com)' }] })];
  await draw(steps);
  await act(async () => { box.querySelector<HTMLButtonElement>('[data-flow-step="leer"] .fv-step-btn')!.click(); });
  let body = text(box);
  assert.match(body, /<img src="https:\/\/example\.com\/x\.png">/);
  assert.match(body, /\[el enlace\]\(https:\/\/example\.com\)/);
  assert.match(body, /<b>Servicio<\/b>/);
  assert.match(body, /Solo si es <b>correcta<\/b>/);
  assert.equal(box.querySelector('img'), null, 'nothing loads a picture from the flow');
  assert.equal(box.querySelector('a'), null, 'a link in the flow is text');
  assert.equal(box.querySelector('b'), null, 'a tag in the flow is text');
  await act(async () => { box.querySelector<HTMLButtonElement>('[data-flow-step="revisar"] .fv-step-btn')!.click(); });
  body = text(box);
  assert.match(body, /<b>Proveedor<\/b>/);
  assert.match(body, /\[Aceptar\]\(https:\/\/example\.com\)/);
  assert.equal(box.querySelector('img'), null);
  assert.equal(box.querySelector('a'), null);
  assert.equal(box.querySelector('b'), null);
});

test('a phone: the card of the step comes as a sheet from the bottom and Esc closes it', async () => {
  const previous = globalThis.matchMedia;
  const media = ((query: string) => ({
    matches: query === NARROW_QUERY, media: query, onchange: null,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
  })) as typeof matchMedia;
  globalThis.matchMedia = media;
  (window as unknown as { matchMedia: typeof matchMedia }).matchMedia = media;
  try {
    await draw([step({ id: 'leer', explica: 'Lee la factura.' }), step({ id: 'comparar', explica: 'Compara con el pedido.' })]);
    await act(async () => { box.querySelector<HTMLButtonElement>('[data-flow-step="comparar"] .fv-step-btn')!.click(); });
    const dialog = box.querySelector('.ds-dialog.fv-step-dialog')!;
    assert.ok(dialog, 'the card is a sheet from the bottom');
    assert.equal(dialog.getAttribute('role'), 'dialog');
    assert.match(text(dialog), /Paso 2/);
    assert.match(text(dialog), /Compara con el pedido/);
    assert.equal(box.querySelector('.fv-detail-aside'), null, 'no card is left in the column on a phone');
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    assert.equal(box.querySelector('.ds-dialog.fv-step-dialog'), null, 'Esc closes the sheet');
  } finally {
    globalThis.matchMedia = previous;
    (window as unknown as { matchMedia: typeof matchMedia }).matchMedia = previous;
  }
});
