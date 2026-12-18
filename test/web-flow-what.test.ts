import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FlowRoutineView, RoutineView } from '../src/shared/api.ts';
import { failure, fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES, type Routes } from './web-dom.ts';
import { until } from './until.ts';

/**
 * «Qué hace» of a routine with steps (plan of Flujos, P8b): the stored copy as the card read it,
 * its steps first (as a list or a drawing), the box again on top when this computer lost the
 * enclosure it had, no box when several people share it, the changes not published, and every value
 * as text. How it was accepted and by whom is in Ajustes (`FlowTrust`).
 */

const NOW = 1_700_000_000_000;
const PRINT = 'a'.repeat(64);

const routine: RoutineView = {
  id: 'rf', name: 'Auditoría de facturas', projectPath: '/w/tienda', kind: 'flow', flow: { name: 'facturas', version: PRINT },
  schedule: '0 8 * * *', missed: 'once', notify: 'files', paused: false, createdAt: NOW, lastCheck: NOW, next: NOW + 3_600_000, runs: [],
};

const view = (over: Partial<FlowRoutineView> = {}): FlowRoutineView => ({
  flow: 'facturas', print: PRINT, noun: { one: 'factura', many: 'facturas' },
  steps: [
    { id: 'leer', kind: 'ai', explica: 'Lee la factura.', ai: { mode: 'read', model: 'deepseek/deepseek-chat', service: { provider: 'deepseek', name: 'DeepSeek' } } },
    { id: 'revisar', kind: 'approval', explica: 'Te pide tu decisión.', fields: ['Número', '<b>Proveedor</b>'], outputs: [{ id: 'ok', text: 'Aceptar' }] },
  ],
  cases: { folder: 'facturas', pattern: '*.pdf' }, reads: [], writes: ['salida'], libraries: [],
  examples: { count: 60, print: 'b'.repeat(64), trial: { passed: 60, total: 60, approvals: 36, costUsd: 0.04, costUnknown: false, ms: 42_000, at: NOW, enclosure: 'partial' }, changed: null },
  enclosure: { hasCode: true, coverage: 'partial', needsConfirmation: false },
  acceptance: 'partial', acceptedBy: 'local', acceptedAt: NOW - 86_400_000, draftChanged: true, runs: 'needs-confirmation',
  defaultModel: 'fake/flash',
  ...over,
});

let server!: ReturnType<typeof fakeServer>;
let box!: HTMLDivElement;

async function open(over: Partial<FlowRoutineView> = {}, routes: Routes = {}, state: Parameters<typeof stateOf>[0] = {}, what: 'what' | 'trust' | 'detail' | 'settings' = 'what'): Promise<void> {
  server = fakeServer({
    ...EMPTY_STATE_ROUTES,
    'GET /api/routines/rf/flow': view(over),
    ...routes,
  });
  const { appState } = await import('../web/src/store.ts');
  const { render, h } = await import('preact');
  const { act } = await import('preact/test-utils');
  const { FlowWhat } = await import('../web/src/screens/routines/flow-what.tsx');
  const { FlowTrust } = await import('../web/src/screens/routines/flow-trust.tsx');
  const { LocalDetail } = await import('../web/src/screens/routines/local-detail.tsx');
  const { FlowSettings } = await import('../web/src/screens/routines/settings/flow.tsx');
  appState.value = stateOf({ lang: 'es', ...state });
  box = document.createElement('div');
  document.body.append(box);
  const node = what === 'trust' ? h(FlowTrust, { routineId: 'rf', view: view(over), onChanged: () => {} })
    : what === 'detail' ? h(LocalDetail, { r: routine })
      : what === 'settings' ? h(FlowSettings, { r: routine })
      : h(FlowWhat, { r: routine });
  await act(async () => { render(node, box); });
  await act(async () => { await settle(); });
}

const close = async () => {
  const { render } = await import('preact');
  const { act } = await import('preact/test-utils');
  await act(async () => { render(null, box); });
  box.remove();
};

test('«Qué hace»: the steps first, the box again on top in amber when it cannot run, the examples last', async () => {
  await open();
  const body = text(box);
  assert.match(body, /Lee la factura/);
  assert.match(body, /con IA · .*deepseek/);
  const { act } = await import('preact/test-utils');
  await act(async () => { box.querySelector<HTMLButtonElement>('[data-flow-step="leer"] .fv-step-btn')!.click(); });
  assert.match(text(box.querySelector('.fv-detail')!), /El texto de cada factura se envía a DeepSeek para leer el documento/);
  assert.match(body, /60 de 60 bien/);
  assert.match(body, /36 pedirían tu decisión/);
  // How it was accepted is not what it does: it lives in Ajustes.
  assert.doesNotMatch(body, /Se aceptó con tu permiso/);
  assert.doesNotMatch(body, /Aceptada por ti/);
  assert.equal(box.querySelector('.flow-what-edit'), null, '«Editar con IA» is in «···», not on top');
  // What stops it is said on top, in amber, before the steps.
  const problem = box.querySelector('.flow-trust-problem')!;
  assert.ok(problem.querySelector('.ds-banner'), 'in amber');
  const order = ['.flow-trust-problem', '#fw-steps', '#fw-files', '#fw-examples'].map((q) => box.querySelector(q)!);
  for (let i = 1; i < order.length; i++) assert.ok(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING, `${i}: in order`);
  assert.match(body, /El flujo de la carpeta del proyecto ya no es el que aceptaste/);
  assert.match(body, /Este equipo ya no encierra los pasos de código/);
  assert.equal(box.querySelector('b'), null, 'a field is text, not HTML');
  const confirm = [...box.querySelectorAll('button')].find((b) => text(b) === 'Volver a marcar la casilla')!;
  assert.equal(confirm.disabled, true, 'the box first');
  const check = box.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  assert.equal(check.checked, false);
  await act(async () => { check.click(); });
  await act(async () => { await settle(); });
  const confirmNow = [...box.querySelectorAll('button')].find((b) => text(b) === 'Volver a marcar la casilla')!;
  assert.equal(confirmNow.disabled, false);
  let sent: unknown = null;
  server.routes['POST /api/routines/rf/flow/confirm'] = (c: { body: unknown }) => { sent = c.body; return undefined; };
  server.routes['GET /api/routines/rf/flow'] = view({ runs: 'ok' });
  await act(async () => { confirmNow.click(); });
  await act(async () => { await settle(); });
  assert.deepEqual(sent, { print: PRINT, confirm: true });
  await until(() => ![...box.querySelectorAll('button')].some((b) => text(b) === 'Volver a marcar la casilla'), 'the box is not asked again', 5000);
  await close();
});

test('the dates of the trial and the acceptance read as a phrase, today and yesterday', async () => {
  const over = { acceptedAt: Date.now() - 60_000, examples: { count: 60, print: 'b'.repeat(64), trial: { passed: 58, total: 60, approvals: 0, costUsd: 0.04, costUnknown: false, ms: 42_000, at: Date.now() - 60_000, enclosure: 'partial' as const }, changed: null } };
  await open(over);
  let body = text(box);
  assert.match(body, /Probada (hoy|ayer) \d/);
  assert.match(body, /58 de 60 bien/);
  assert.doesNotMatch(body, /\bel (hoy|ayer)\b/);
  await close();
  await open(over, {}, {}, 'trust');
  body = text(box);
  assert.match(body, /Aceptada por ti, (hoy|ayer) \d/);
  assert.doesNotMatch(body, /\bel (hoy|ayer)\b/);
  await close();
});

test('Ajustes says how it was accepted and by whom, and whether it can run here; «Qué hace» says nothing of it when it can', async () => {
  await open({ runs: 'ok', acceptedBy: 'ana' }, {}, {}, 'trust');
  const body = text(box);
  assert.match(body, /Se aceptó con tu permiso/);
  assert.match(body, /Aceptada por ana, /);
  assert.match(body, /Puede correr en este equipo/);
  assert.equal(box.querySelector('input[type="checkbox"]'), null, 'no box when it can run');
  await close();
  await open({ runs: 'ok' });
  assert.equal(box.querySelector('.flow-trust-problem'), null);
  assert.doesNotMatch(text(box), /Puede correr en este equipo/);
  await close();
});

test('several people without full enclosure: the box again, with the warning that it is for everyone', async () => {
  await open({ acceptance: 'enclosed', runs: 'needs-confirmation', enclosure: { hasCode: true, coverage: 'none', needsConfirmation: true, shared: true } });
  assert.ok(box.querySelector('input[type="checkbox"]'));
  assert.match(text(box), /Esta Battuta es de varias personas/);
  await close();
});

test('a version accepted enclosed that this computer can no longer enclose asks for the box again', async () => {
  await open({ acceptance: 'enclosed', runs: 'needs-confirmation', enclosure: { hasCode: true, coverage: 'none', needsConfirmation: true } });
  assert.match(text(box), /Este equipo ya no puede encerrar los pasos de código/);
  assert.ok(box.querySelector('input[type="checkbox"]'));
  await close();
});

test('«Editar con IA» in the flow\'s «···»: what to change is required, and the session opens with it', async () => {
  let sent: unknown = null;
  await open({}, { 'POST /api/routines/rf/session': (c: { body: unknown }) => { sent = c.body; return { sessionId: 's5' }; } }, {}, 'detail');
  const { act } = await import('preact/test-utils');
  const edit = [...box.querySelectorAll<HTMLButtonElement>('.ds-action-menu button, .ds-action-menu [role="menuitem"]')].find((b) => text(b) === 'Editar con IA')!;
  assert.ok(edit, 'the door to change the steps');
  await act(async () => { edit.click(); });
  await act(async () => { await settle(); });
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  assert.match(text(dialog), /la casilla del encierro sale otra vez/);
  const go = () => [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Editar con IA')!;
  assert.equal(go().disabled, true, 'nothing to change yet');
  const field = dialog.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { field.value = 'que deje también las que cuadran'; field.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => { go().click(); });
  await act(async () => { await settle(); });
  assert.deepEqual(sent, { purpose: 'edit', text: 'que deje también las que cuadran' });
  assert.match(location.hash, /^#\/session\/s5/);
  await close();
});

/** The card of the AI step, open, and its buttons. */
async function openStep(over: Partial<FlowRoutineView> = {}, routes: Routes = {}, state: Parameters<typeof stateOf>[0] = {}): Promise<void> {
  await open(over, routes, state);
  const { act } = await import('preact/test-utils');
  await act(async () => { box.querySelector<HTMLButtonElement>('[data-flow-step="leer"] .fv-step-btn')!.click(); });
  await act(async () => { await settle(); });
}

test('the card of an AI step: the model it has, «Por defecto» for the flow\'s own, and the action says what the other one does', async () => {
  const base = view();
  const withOwn = (own: string | null): FlowRoutineView => ({
    ...base,
    print: 'c'.repeat(64),
    steps: base.steps.map((s) => (s.id === 'leer' ? { ...s, ai: { ...s.ai!, own, ...(own ? { model: own } : {}) } } : s)),
  });
  let sent: unknown = null;
  await openStep({ steps: withOwn('deepseek/deepseek-chat').steps }, {
    'POST /api/routines/rf/flow/steps/leer/model': (c: { body: unknown }) => { sent = c.body; return withOwn(null); },
  });
  const { act } = await import('preact/test-utils');
  const card = box.querySelector<HTMLElement>('.fv-detail')!;
  assert.match(text(card), /Modelo/);
  assert.match(text(card).toLowerCase(), /deepseek/, 'the model the step says itself');
  const trigger = card.querySelector<HTMLButtonElement>('.bt-model-btn')!;
  assert.ok(trigger, 'the model is changed from the card, with the models the person has');
  assert.match(trigger.getAttribute('aria-label')!, /^Modelo: /);
  // Its words about failing, and that a step that goes out only retries a network failure.
  assert.match(text(card), /Si falla, se para este caso y se reintenta en la próxima ejecución/);
  await act(async () => { trigger.click(); });
  await act(async () => { await settle(); });
  const menu = document.querySelector<HTMLElement>('.bt-model-popover')!;
  const defaults = [...menu.querySelectorAll<HTMLButtonElement>('button')].filter((b) => text(b).startsWith('Por defecto'));
  assert.equal(defaults.length, 1, 'one «Por defecto» only, not the catalogue\'s own row too');
  const own = defaults[0]!;
  assert.match(text(own), /^Por defecto · /, 'and it names the model it stands for');
  await act(async () => { own.click(); });
  await act(async () => { await settle(); });
  assert.deepEqual(sent, { model: null }, '«Por defecto» takes `modelo` out of the step, kept at once with no session');
  // The card reads the new version the server sent back: the step takes the flow's own again.
  const label = box.querySelector<HTMLButtonElement>('.fv-detail .bt-model-btn')!.getAttribute('aria-label')!;
  assert.match(label, /^Modelo: Por defecto · /);
  await close();
});

test('the menu of the step offers every ready assistant\'s models, and one of another assistant is kept as it is', async () => {
  const { allProviders, providerModels } = await import('../web/src/models.ts');
  const { catalog } = await import('../web/src/catalog.ts');
  const before = { providers: allProviders.value, models: providerModels.value, catalog: catalog.value };
  const provider = {
    id: 'ocp', preset: 'ocp', name: 'OpenCode de pago', baseUrl: 'https://ocp.example', fastModel: null, models: [],
    needsKey: true, keyHint: null, flatRate: false, keyUrl: null, assistants: ['opencode' as const],
  };
  allProviders.value = [provider];
  providerModels.value = { ocp: { state: 'ok', models: [{ id: 'paid-model', name: 'paid-model', efforts: [], effortsKnown: true }] } };
  catalog.value = { models: [{ value: 'default', displayName: 'Opus 5.5', description: 'Opus 5.5 · recommended', efforts: [], auto: false }], account: null };
  const base = view();
  const withOwn = (own: string): FlowRoutineView => ({
    ...base,
    print: 'd'.repeat(64),
    steps: base.steps.map((s) => (s.id === 'leer' ? { ...s, ai: { ...s.ai!, own, model: own } } : s)),
  });
  let sent: unknown = null;
  try {
    await openStep({}, {
      'POST /api/routines/rf/flow/steps/leer/model': (c: { body: unknown }) => { sent = c.body; return withOwn('ocp/paid-model'); },
    }, { ready: ['claude-code', 'opencode'] });
    const { act } = await import('preact/test-utils');
    await act(async () => { box.querySelector<HTMLButtonElement>('.fv-detail .bt-model-btn')!.click(); });
    await act(async () => { await settle(); });
    const menu = document.querySelector<HTMLElement>('.bt-model-popover')!;
    assert.ok(menu, 'the menu opens');
    // Without typing: «Por defecto», the model it runs and Favoritos; no long list of providers.
    assert.match(text(menu), /Por defecto/);
    assert.match(text(menu), /Marca con ★ los que más uses/, 'no favourites yet: how to make them');
    assert.doesNotMatch(text(menu), /OpenCode de pago/, 'the providers are not painted until the person searches');
    assert.doesNotMatch(text(menu), /Claude · /, 'nor the catalogue\'s models');
    // Searching brings them, each provider under its own name and with no assistant heading.
    const search = menu.querySelector<HTMLInputElement>('.model-search input')!;
    await act(async () => { search.value = 'paid'; search.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { await settle(); });
    assert.match(text(menu), /OpenCode de pago/, 'the provider of the other assistant, under its own heading');
    assert.doesNotMatch(text(menu), /^Claude Code$/m, 'no assistant selector: what is chosen is a model');
    const row = [...menu.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b).includes('paid-model'))!;
    assert.ok(row, 'a model that only OpenCode serves is offered');
    await act(async () => { row.click(); });
    await act(async () => { await settle(); });
    assert.deepEqual(sent, { model: 'ocp/paid-model' }, 'only the step\'s model is written: the routine keeps its assistant');
    assert.match(box.querySelector<HTMLButtonElement>('.fv-detail .bt-model-btn')!.getAttribute('aria-label')!, /paid-model/);
  } finally {
    allProviders.value = before.providers;
    providerModels.value = before.models;
    catalog.value = before.catalog;
    await close();
  }
});

test('the short menu of a step keeps the model it runs and the person\'s Favoritos in sight, whichever assistant serves them', async () => {
  const { allProviders, providerModels, defaults } = await import('../web/src/models.ts');
  const { catalog } = await import('../web/src/catalog.ts');
  const before = { providers: allProviders.value, models: providerModels.value, catalog: catalog.value, defaults: defaults.value };
  allProviders.value = [{
    id: 'ocp', preset: 'ocp', name: 'OpenCode de pago', baseUrl: 'https://ocp.example', fastModel: null, models: [],
    needsKey: true, keyHint: null, flatRate: false, keyUrl: null, assistants: ['opencode' as const],
  }];
  providerModels.value = { ocp: { state: 'ok', models: [{ id: 'paid-model', name: 'paid-model', efforts: [], effortsKnown: true }] } };
  catalog.value = { models: [], account: null };
  const base = view();
  const steps = base.steps.map((s) => (s.id === 'leer' ? { ...s, ai: { ...s.ai!, own: 'deepseek/deepseek-chat', model: 'deepseek/deepseek-chat' } } : s));
  try {
    await openStep({ steps }, {}, { ready: ['claude-code', 'opencode'] });
    defaults.value = { ...defaults.value, favorites: ['ocp/paid-model'] };
    const { act } = await import('preact/test-utils');
    await act(async () => { box.querySelector<HTMLButtonElement>('.fv-detail .bt-model-btn')!.click(); });
    await act(async () => { await settle(); });
    const menu = document.querySelector<HTMLElement>('.bt-model-popover')!;
    assert.match(text(menu), /deepseek-chat/, 'the model the step runs, without typing');
    assert.match(text(menu), /paid-model/, 'a favourite that another assistant serves, without typing');
    assert.doesNotMatch(text(menu), /Marca con ★/, 'there are favourites: nothing to teach');
    assert.equal(menu.querySelectorAll('.model-group').length, 0, 'no provider group is painted until searching');
  } finally {
    allProviders.value = before.providers;
    providerModels.value = before.models;
    catalog.value = before.catalog;
    defaults.value = before.defaults;
    await close();
  }
});

test('«Cambiar este paso»: what to change is required, and the session is told which step it touches', async () => {
  let sent: unknown = null;
  await openStep({}, { 'POST /api/routines/rf/session': (c: { body: unknown }) => { sent = c.body; return { sessionId: 's7' }; } });
  const { act } = await import('preact/test-utils');
  const form = box.querySelector<HTMLFormElement>('.fv-detail .fs-ask')!;
  assert.match(text(form), /Cambiar este paso/);
  assert.match(text(form), /solo este paso/);
  const go = () => form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  assert.equal(go().disabled, true, 'nothing to change yet');
  const field = form.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { field.value = 'que pida el número de pedido'; field.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => { go().click(); });
  await act(async () => { await settle(); });
  assert.deepEqual(sent, { purpose: 'edit', step: 'leer', text: 'que pida el número de pedido' });
  assert.match(location.hash, /^#\/session\/s7/);
  await close();
});

test('a proposal\'s card has no routine yet: the step says how it fails, and offers no model selector nor a session', async () => {
  const { render, h } = await import('preact');
  const { act } = await import('preact/test-utils');
  const { FlowSteps } = await import('../web/src/components/FlowSteps.tsx');
  box = document.createElement('div');
  document.body.append(box);
  const steps = [
    { id: 'leer', kind: 'ai' as const, explica: 'Lee la factura.', si_falla: 'seguir' as const, ai: { mode: 'read' as const, model: 'deepseek/deepseek-chat', own: null, service: null } },
    { id: 'revisar', kind: 'approval' as const, explica: 'Te pide tu decisión.', fields: ['Número'], outputs: [{ id: 'ok', text: 'Aceptar' }] },
  ];
  await act(async () => { render(h(FlowSteps, { steps, noun: { one: 'factura', many: 'facturas' } }), box); });
  await act(() => settle(6));
  await act(async () => { box.querySelector<HTMLButtonElement>('[data-flow-step="leer"] .fv-step-btn')!.click(); });
  const card = box.querySelector<HTMLElement>('.fv-detail')!;
  assert.match(text(card), /Si falla, sigue: los pasos siguientes lo saben/);
  assert.equal(card.querySelector('.bt-model-btn'), null, 'no routine, no models to offer');
  assert.equal(card.querySelector('.fs-ask'), null, 'and no session about a step');
  await act(async () => { box.querySelector<HTMLButtonElement>('[data-flow-step="revisar"] .fv-step-btn')!.click(); });
  const click = box.querySelector<HTMLElement>('.fv-detail')!;
  assert.doesNotMatch(text(click), /Si falla/, 'a click of the person does not fail: it waits');
  await act(async () => { render(null, box); });
  box.remove();
});

test('Ajustes has «Correo» only for a flow with a step that sends mail, or a permission that still stands', async () => {
  const mail = (over: Record<string, unknown> = {}) => ({ allowed: false, stale: false, cap: 5, used: 0, accounts: { total: 1, covered: 0 }, recent: [], ...over });
  const routes = (send: Record<string, unknown>): Routes => ({
    'GET /api/routines/rf/flow/memory': { estado: {}, at: null, canGoBack: false },
    'GET /api/routines/rf/mail-send': send,
  });
  const sends = { id: 'avisar', kind: 'code' as const, explica: 'Envía el acuse.', reach: { call: true, tools: [{ connector: 'battuta', tool: 'enviar_correo' }] } };
  const correo = () => box.querySelector('section[aria-labelledby="rt-mail-send-h"]');
  await open({ runs: 'ok' }, routes(mail()), {}, 'settings');
  await until(() => /Se aceptó/.test(text(box)), 'the flow read');
  assert.equal(correo(), null, 'no step sends mail: no «Correo»');
  await close();
  await open({ runs: 'ok', steps: [...view().steps, sends] }, routes(mail()), {}, 'settings');
  await until(() => !!correo()?.querySelector('[role="switch"]'), 'a step sends mail: «Correo» with its switch');
  await close();
  await open({ runs: 'ok' }, routes(mail({ allowed: true, accounts: { total: 1, covered: 1 } })), {}, 'settings');
  await until(() => !!correo(), 'a permission given before stays in sight, to turn it off');
  await close();
  await open({ runs: 'ok' }, routes(mail({ stale: true })), {}, 'settings');
  await until(() => !!correo(), 'a permission for other steps too');
  await close();
  await open({ runs: 'ok' }, { 'GET /api/routines/rf/flow/memory': { estado: {}, at: null, canGoBack: false }, 'GET /api/routines/rf/mail-send': () => failure(500, 'boom') }, {}, 'settings');
  await until(() => !!correo()?.querySelector('[role="alert"]'), 'its own reading failed: said, not hidden');
  await close();
});

test('«Lista · Dibujo»: the list first, the drawing on a click, remembered on this device; an old drawing address opens it', async () => {
  localStorage.removeItem('battuta.flowStepsView');
  await open({ runs: 'ok' });
  const { act } = await import('preact/test-utils');
  const seg = () => [...box.querySelectorAll<HTMLElement>('[role="radio"]')];
  assert.deepEqual(seg().map(text), ['Lista', 'Dibujo']);
  assert.ok(box.querySelector('.fv-steps'), 'the list first');
  await act(async () => { seg()[1]!.click(); });
  await act(async () => { await settle(); });
  assert.ok(box.querySelector('.fdd'), 'the drawing instead');
  // Without Mermaid here the drawing shows its own fallback list, inside it; not the editable list.
  assert.ok([...box.querySelectorAll('.fv-steps')].every((x) => x.closest('.fdd')), 'no list beside the drawing');
  assert.equal(localStorage.getItem('battuta.flowStepsView'), 'drawing');
  await close();
  await open({ runs: 'ok' });
  assert.ok(box.querySelector('.fdd'), 'remembered');
  await close();
  localStorage.setItem('battuta.flowStepsView', 'list');
  location.hash = '#/flows/r-rf?tab=drawing';
  const { routeQuery } = await import('../web/src/store.ts');
  await until(() => routeQuery.value.get('tab') === 'drawing', 'the address read');
  await open({ runs: 'ok' });
  assert.ok(box.querySelector('.fdd'), 'the old address of the drawing tab');
  await act(async () => { seg()[0]!.click(); });
  await until(() => !/tab=drawing/.test(location.hash), 'and it does not stay in the address');
  location.hash = '';
  localStorage.removeItem('battuta.flowStepsView');
  await close();
});

test('the warning that several people share this Battuta stays on top of «Qué hace» even when it can run', async () => {
  await open({ runs: 'ok', enclosure: { hasCode: true, coverage: 'full', needsConfirmation: false, sharedOnline: true } });
  assert.ok(box.querySelector('.flow-trust-problem .ds-banner'));
  assert.equal(box.querySelector('.flow-trust-problem input[type="checkbox"]'), null, 'no box: it can run');
  await close();
});
