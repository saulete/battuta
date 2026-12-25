import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatItem } from '../src/shared/chat.ts';
import type { FlowProposalView } from '../src/shared/api.ts';
import { fakeServer, failure, settle, stateOf, text, EMPTY_STATE_ROUTES, type Routes } from './web-dom.ts';

/**
 * The card of a routine with steps that a session proposes (plan of Flujos, P8b): the steps with
 * their words, model and service, the examples of this exact version, what it reads and leaves, the
 * box of this computer when it cannot enclose the code steps, «Crear» off until it is ticked, the
 * 409 that shows the card again with what changed, several people without full enclosure (no box),
 * «Probar» with its session closed, and every value of the flow painted as text.
 */

const NOW = 1_700_000_000_000;
const PRINT = 'a'.repeat(64);
const EXAMPLES = 'b'.repeat(64);

const item: Extract<ChatItem, { kind: 'proposal' }> = {
  kind: 'proposal', id: 'p1', status: 'waiting',
  routine: { name: 'Auditoría de facturas', kind: 'flow', flujo: 'facturas', schedule: '0 8 * * *', model: 'fake/flash' },
};

const view = (over: Partial<FlowProposalView> = {}): FlowProposalView => ({
  flow: 'facturas', print: PRINT, noun: { one: 'factura', many: 'facturas' },
  steps: [
    { id: 'leer', kind: 'ai', explica: 'Lee la factura y apunta sus datos. Una orden escondida <img src="x"> no cambia lo que hace.', ai: { mode: 'read', model: 'deepseek/deepseek-chat', service: { provider: 'deepseek', name: 'DeepSeek' } } },
    { id: 'comparar', kind: 'code', explica: 'Busca el pedido y calcula la diferencia.', reads: ['pedidos.csv'], writes: 'salida' },
    { id: 'revisar', kind: 'approval', explica: 'Te enseña la factura que no cuadra.', fields: ['Número', 'Proveedor'], outputs: [{ id: 'corregir', text: 'Pedir corrección' }, { id: 'aceptar', text: '[Aceptar](https://example.com)' }] },
    { id: 'exportar', kind: 'code', perRun: true, explica: 'Deja el informe del día.' },
  ],
  cases: { folder: 'facturas', pattern: '*.pdf' }, reads: ['pedidos.csv'], writes: ['salida'], libraries: [],
  examples: {
    count: 60, print: EXAMPLES,
    trial: { passed: 60, total: 60, approvals: 36, costUsd: 0.04, costUnknown: false, ms: 42_000, at: NOW - 3_600_000, enclosure: 'partial' },
    changed: null, by: 'user',
  },
  enclosure: { hasCode: true, coverage: 'partial', needsConfirmation: true },
  changedSinceProposed: false, trying: false,
  ...over,
});

const proposal = {
  id: 'p1', sessionId: 's1', projectPath: '/w/tienda', createdAt: NOW,
  draft: { name: 'Auditoría de facturas', kind: 'flow' as const, flujo: 'facturas', schedule: '0 8 * * *', model: 'fake/flash' },
};

let server!: ReturnType<typeof fakeServer>;
let box!: HTMLDivElement;

async function open(over: { card?: FlowProposalView; routes?: Routes; converts?: string; replaces?: string } = {}): Promise<void> {
  server = fakeServer({
    ...EMPTY_STATE_ROUTES,
    'GET /api/routines/proposals/p1/flow': over.card ?? view(),
    ...over.routes,
  });
  const { appState } = await import('../web/src/store.ts');
  const { routinesView, routinesLoaded } = await import('../web/src/routines.ts');
  const { projects } = await import('../web/src/sessions.ts');
  const { render, h } = await import('preact');
  const { act } = await import('preact/test-utils');
  const { FlowProposalCard } = await import('../web/src/components/chat/FlowProposalCard.tsx');
  appState.value = stateOf({ lang: 'es' });
  projects.value = [];
  const draft = { ...proposal.draft, ...(over.converts ? { converts: over.converts } : {}), ...(over.replaces ? { replaces: over.replaces } : {}) };
  routinesView.value = { routines: [], scheduled: [], proposals: [{ ...proposal, draft }], attention: [] };
  routinesLoaded.value = true;
  box = document.createElement('div');
  document.body.append(box);
  await act(async () => { render(h(FlowProposalCard, { item: over.converts ? { ...item, routine: { ...item.routine, converts: over.converts } } : item, sessionId: 's1' }), box); });
  await act(async () => { await settle(); });
}

const close = async () => {
  const { render } = await import('preact');
  const { act } = await import('preact/test-utils');
  await act(async () => { render(null, box); });
  box.remove();
};

test('answers the session wrote: the card asks to review them, and never says the person already knows these cases', async () => {
  const base = view();
  await open({ card: view({ examples: { ...base.examples!, by: 'session' } }) });
  const body = text(box);
  assert.match(body, /Lo que debía salir en los ejemplos lo escribió la sesión, no tú: revísalo\./);
  assert.doesNotMatch(body, /que ya conoces/);
  await close();
});

test('the card: steps, their model and service, the trial, what it reads and leaves, and the box before «Crear»', async () => {
  await open();
  const body = text(box);
  assert.match(body, /Lee la factura y apunta sus datos/);
  assert.match(body, /con IA · .*deepseek/);
  assert.match(body, /automático · sin IA/);
  assert.doesNotMatch(body, /cuenta fija/i, 'no jargon');
  assert.match(body, /tu decisión/);
  assert.match(body, /60 de 60 bien/);
  assert.match(body, /36 pedirían tu decisión/);
  assert.match(body, /Según la sesión, son facturas que ya conoces, con lo que te salió a ti: si no es así, revísalas\./, 'what the session says, as its word, with the ask to review');
  assert.doesNotMatch(body, /las escribió la sesión/);
  assert.doesNotMatch(body, /Probada el/);
  assert.match(body, /La carpeta «facturas» del proyecto, con los archivos \*\.pdf/);
  assert.match(body, /pedidos\.csv/);
  assert.match(body, /salida/);
  assert.match(body, /En Mac, los pasos de código van encerrados/);
  // The flow's own words are text: no element from them.
  assert.equal(box.querySelector('img'), null);
  assert.equal(box.querySelector('a'), null);
  // The card of a step says what it sees and what it lets you choose, and where the text goes.
  const { act } = await import('preact/test-utils');
  await act(async () => { box.querySelector<HTMLButtonElement>('[data-flow-step="leer"] .fv-step-btn')!.click(); });
  assert.match(text(box.querySelector('.fv-detail')!), /El texto de cada factura se envía a DeepSeek para leer el documento/);
  await act(async () => { box.querySelector<HTMLButtonElement>('[data-flow-step="revisar"] .fv-step-btn')!.click(); });
  const detail = box.querySelector('.fv-detail')!;
  assert.match(text(detail), /Te enseña\s*Número · Proveedor/);
  assert.match(text(detail), /Puedes elegir\s*Pedir corrección · \[Aceptar\]/);
  assert.equal(detail.querySelector('img'), null);
  assert.equal(detail.querySelector('a'), null);
  const create = [...box.querySelectorAll('button')].find((b) => text(b) === 'Crear el flujo')!;
  assert.equal(create.disabled, true, 'without the box, «Crear» is off');
  const check = box.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  assert.equal(check.checked, false);
  await act(async () => { check.click(); });
  await act(async () => { await settle(); });
  const createNow = [...box.querySelectorAll('button')].find((b) => text(b) === 'Crear el flujo')!;
  assert.equal(createNow.disabled, false, 'with the box');
  let sent: unknown = null;
  server.routes['POST /api/routines/proposals/p1/accept'] = (c: { body: unknown }) => { sent = c.body; return { id: 'r1', name: 'Auditoría de facturas' }; };
  await act(async () => { createNow.click(); });
  await settle();
  assert.deepEqual(sent, { flowPrint: PRINT, examplesPrint: EXAMPLES, confirm: true }, 'the fingerprints the card showed and the box');
  await close();
});

test('it says it only runs with Battuta running, as a routine does', async () => {
  await open();
  assert.match(text(box.querySelector('.flow-card-facts')), /Solo corre con Battuta en marcha\./);
});

test('without a trial it says «sin probar con esta versión» and still shows the examples', async () => {
  await open({ card: view({ examples: { count: 60, print: EXAMPLES, trial: null, changed: null } }) });
  assert.match(text(box), /Sin probar con esta versión/);
  assert.match(text(box), /Probar con los ejemplos/);
  await close();
});

test('the 409 flow-changed shows the card again and says what changed', async () => {
  await open();
  const check = box.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  const { act } = await import('preact/test-utils');
  await act(async () => { check.click(); });
  await settle();
  const next = view({
    print: 'c'.repeat(64),
    steps: [{ id: 'leer', kind: 'ai', explica: 'La sesión ha cambiado este paso.', ai: { mode: 'read', model: 'deepseek/deepseek-chat', service: { provider: 'deepseek', name: 'DeepSeek' } } }],
  });
  server.routes['POST /api/routines/proposals/p1/accept'] = () => failure(409, 'flow-changed', { card: next });
  const create = [...box.querySelectorAll('button')].find((b) => text(b) === 'Crear el flujo')!;
  await act(async () => { create.click(); });
  await act(async () => { await settle(); });
  const body = text(box);
  assert.match(body, /La propuesta cambió mientras mirabas/);
  assert.match(body, /Los pasos han cambiado/);
  assert.match(body, /La sesión ha cambiado este paso/);
  assert.equal((box.querySelector<HTMLInputElement>('input[type="checkbox"]')!).checked, false, 'a new version asks for the box again');
  assert.equal(box.querySelector('.flow-card-steps .ds-sheet-fold'), null, 'the steps are always open, so what changed is in sight');
  const createOff = [...box.querySelectorAll('button')].find((b) => text(b) === 'Crear el flujo')!;
  assert.equal(createOff.disabled, true, 'not created until the new card is read and ticked');
  // Ticked again: «Crear» sends the fingerprint of the card now shown, not the one refused.
  let sent: unknown = null;
  server.routes['POST /api/routines/proposals/p1/accept'] = (c: { body: unknown }) => { sent = c.body; return { id: 'r1', name: 'Auditoría de facturas' }; };
  await act(async () => { box.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
  await act(async () => { await settle(); });
  const createAgain = [...box.querySelectorAll('button')].find((b) => text(b) === 'Crear el flujo')!;
  assert.equal(createAgain.disabled, false, 'ticked for the card now shown');
  await act(async () => { createAgain.click(); });
  await act(async () => { await settle(); });
  assert.deepEqual(sent, { flowPrint: 'c'.repeat(64), examplesPrint: EXAMPLES, confirm: true });
  await close();
});

test('a step that leaves the case in its folder is not counted as code, and says what it does', async () => {
  const base = view();
  await open({ card: view({ steps: [...base.steps, { id: 'guardar', kind: 'code', place: true, explica: 'Deja la factura en su carpeta.' }] }) });
  assert.match(text(box.querySelector('.flow-card-steps .ds-sheet-head')!), /Con IA: 1 · Automáticos: 2 · Tu decisión: 1/, '`dejar` is not one more code step');
  assert.match(text(box), /Deja la factura en su carpeta\.\s*lo deja en su carpeta/);
  await close();
});

test('the steps come first and open, with who does each one, and where the text goes in sight', async () => {
  await open();
  const sheets = [...box.querySelectorAll('.flow-card > .ds-sheet-body > *')];
  assert.ok(sheets[0]?.classList.contains('flow-card-steps'), 'what the flow does is the first thing on the card');
  assert.equal(box.querySelector('.flow-card-steps .ds-sheet-fold'), null, 'never folded');
  assert.match(text(box.querySelector('.flow-card-steps .ds-sheet-head')!), /Con IA: 1 · Automáticos: 2 · Tu decisión: 1/);
  assert.match(text(box.querySelector('.flow-card-steps')!), /Lee la factura y apunta sus datos/);
  assert.match(text(box.querySelector('.flow-card-facts')!), /A quién va\s*El texto de cada factura se envía a DeepSeek/);
  await close();
});

test('the trial says when, as a phrase: «Probada hoy 10:35», never «el hoy»', async () => {
  await open({ card: view({ examples: { count: 60, print: EXAMPLES, trial: { passed: 60, total: 60, approvals: 0, costUsd: 0.04, costUnknown: false, ms: 42_000, at: Date.now() - 60_000, enclosure: 'partial' }, changed: null } }) });
  assert.match(text(box), /Probada (hoy|ayer) \d/);
  assert.doesNotMatch(text(box), /\bel (hoy|ayer)\b/);
  await close();
});

test('enclosed fully: no box, and «Crear» sends no confirmation the person never gave', async () => {
  await open({ card: view({ enclosure: { hasCode: true, coverage: 'full', needsConfirmation: false }, examples: null }) });
  assert.equal(box.querySelector('input[type="checkbox"]'), null);
  let sent: unknown = null;
  server.routes['POST /api/routines/proposals/p1/accept'] = (c: { body: unknown }) => { sent = c.body; return { id: 'r1', name: 'Auditoría de facturas' }; };
  const { act } = await import('preact/test-utils');
  await act(async () => { [...box.querySelectorAll('button')].find((b) => text(b) === 'Crear el flujo')!.click(); });
  await act(async () => { await settle(); });
  assert.deepEqual(sent, { flowPrint: PRINT }, 'no examples shown: no examplesPrint; no box: no confirm');
  await close();
});

test('without an enclosure (Windows): the box says in plain words that the code steps run loose, as an AI routine', async () => {
  await open({ card: view({ enclosure: { hasCode: true, coverage: 'none', needsConfirmation: true } }) });
  assert.match(text(box), /corren sin encierro, como una rutina de IA: pueden leer y escribir donde puedas tú/);
  assert.match(text(box), /Sin encierro, un paso puede leer las claves donde estén guardadas en este equipo/);
  assert.doesNotMatch(text(box), /no les da tus claves/);
  assert.match(text(box), /Entiendo que aquí los pasos de código corren sin encierro: pueden leer y escribir donde puedo yo/);
  const create = [...box.querySelectorAll('button')].find((b) => text(b) === 'Crear el flujo')!;
  assert.equal(create.disabled, true, 'the box first');
  await close();
});

test('several people without full enclosure: the same box, warning that it is for everyone; whoever creates it decides', async () => {
  await open({ card: view({ enclosure: { hasCode: true, coverage: 'none', needsConfirmation: true, shared: true } }) });
  assert.match(text(box), /Esta Battuta es de varias personas: sin encierro completo, un paso de código lee y escribe donde puede el servidor, también en las carpetas de las demás personas\. Lo decide quien la crea\./);
  const { act } = await import('preact/test-utils');
  const tick = box.querySelector<HTMLInputElement>('.flow-card input[type="checkbox"]:not(.fc-choices input)')!;
  await act(async () => { tick.click(); });
  await act(async () => { await settle(); });
  const create = [...box.querySelectorAll('button')].find((b) => text(b) === 'Crear el flujo')!;
  assert.equal(create.disabled, false, 'ticked, it can be created');
  await close();
});

test('«Probar» with the session closed says so, and does not leave it waiting', async () => {
  await open({ routes: { 'POST /api/routines/proposals/p1/flow/try': () => failure(409, 'session-closed') } });
  const { act } = await import('preact/test-utils');
  const tryButton = [...box.querySelectorAll('button')].find((b) => text(b).startsWith('Probar'))!;
  await act(async () => { tryButton.click(); });
  await settle();
  assert.match(text(box), /La sesión que propuso este flujo está cerrada/);
  const again = [...box.querySelectorAll('button')].find((b) => text(b).startsWith('Probar'))!;
  assert.equal(again.disabled, false, 'it can be tried again after opening the session');
  await close();
});

test('a flow that is no longer valid in the project says so in words, never its code: on «Crear» and when the card is read', async () => {
  await open({ card: view({ enclosure: { hasCode: true, coverage: 'full', needsConfirmation: false }, examples: null }) });
  server.routes['POST /api/routines/proposals/p1/accept'] = () => failure(422, 'flow-invalid', { errors: [{ path: 'flujo.json', message: 'x' }] });
  const { act } = await import('preact/test-utils');
  await act(async () => { [...box.querySelectorAll('button')].find((b) => text(b) === 'Crear el flujo')!.click(); });
  await act(async () => { await settle(); });
  assert.match(text(box), /El flujo del proyecto ya no es válido/);
  assert.doesNotMatch(text(box), /flow-invalid/);
  await close();
  await open({ routes: { 'GET /api/routines/proposals/p1/flow': () => failure(422, 'flow-invalid', { errors: [] }) } });
  assert.match(text(box), /El flujo del proyecto ya no es válido/);
  assert.doesNotMatch(text(box), /flow-invalid/);
  await close();
});

test('«Pasarla a pasos»: no figures before the trial, measured ones after it, and «Deshacer» resumes the AI routine', async () => {
  const converts = { id: 'r-ai', name: 'Auditoría con IA', paused: false, runs: 5, costUsd: 0.38, ms: 300_000 };
  // Not tried yet: no figure of either side, only when they come.
  await open({ converts: 'r-ai', card: view({ converts, examples: { count: 60, print: EXAMPLES, trial: null, changed: null } }) });
  let body = text(box);
  assert.match(body, /Las cifras de las dos salen después de probar/);
  assert.doesNotMatch(body, /0,38/, 'nothing of «Ahora» before trying either');
  assert.match(body, /«Auditoría con IA» queda en pausa, con «Deshacer»/);
  await close();

  // Tried: what the AI routine measured in its runs beside the trial of the examples.
  await open({ converts: 'r-ai', card: view({ converts }) });
  body = text(box.querySelector('.flow-swap')!);
  assert.match(body, /media de 5 ejecuciones/);
  assert.match(body, /60 ejemplos/);
  assert.match(body, /0,38/);
  assert.match(body, /0,04/);
  assert.match(body, /60 de 60 bien/);
  const { act } = await import('preact/test-utils');
  await act(async () => { box.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
  await act(async () => { await settle(); });
  const create = [...box.querySelectorAll('button')].find((b) => text(b) === 'Pasarla a pasos')!;
  assert.ok(create, '«Crear» says what it does');
  const calls: string[] = [];
  server.routes['POST /api/routines/proposals/p1/accept'] = () => ({ id: 'r-flow', name: 'Auditoría de facturas', kind: 'flow' });
  server.routes['POST /api/routines/r-flow/remove'] = () => { calls.push('remove'); return {}; };
  server.routes['POST /api/routines/r-ai'] = (c: { body: unknown }) => { calls.push(`update ${JSON.stringify(c.body)}`); return { rev: 2 }; };
  await act(async () => { create.click(); });
  await act(async () => { await settle(); });
  const { toast } = await import('../web/src/toast.ts');
  assert.equal(toast.value?.text, 'La nueva está en Flujos; «Auditoría con IA» queda en pausa.');
  await act(async () => { await toast.value!.undo!(); });
  assert.deepEqual(calls, ['remove', 'update {"paused":false}'], '«Deshacer»: the flow goes and the AI routine runs again');
  await close();
});

test('a change of a routine with steps: «Aplicar el cambio», only with the box of this version ticked again', async () => {
  await open({ replaces: 'r-flow' });
  const apply = () => [...box.querySelectorAll('button')].find((b) => text(b) === 'Aplicar el cambio')!;
  assert.ok(apply(), 'the card says it changes a routine');
  assert.equal(apply().disabled, true, 'each change asks for the box, as «Crear» does');
  const { act } = await import('preact/test-utils');
  await act(async () => { box.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
  await act(async () => { await settle(); });
  server.routes['POST /api/routines/proposals/p1/accept'] = () => ({ id: 'r-flow', name: 'Auditoría de facturas', kind: 'flow' });
  await act(async () => { apply().click(); });
  await act(async () => { await settle(); });
  const { toast } = await import('../web/src/toast.ts');
  assert.equal(toast.value?.text, 'Cambio aplicado en «Auditoría de facturas».');
  await close();
});

test('steps that go out: the card says each one before «Crear», what a change adds as new, and on a Mac the box says they could send keys out', async () => {
  const base = view();
  const steps = [
    ...base.steps.slice(0, 2),
    { id: 'buscar', kind: 'ai' as const, explica: 'Busca la web de la gestoría.', ai: { mode: 'write' as const, model: 'deepseek/deepseek-chat', service: null }, reach: { readsWeb: true, tools: [{ connector: 'brave-search', tool: 'brave_web_search', search: true }] } },
    { id: 'alta', kind: 'code' as const, explica: 'La da de alta en Odoo.', reach: { call: true, tools: [{ connector: 'odoo', tool: 'create' }] } },
    { id: 'subir', kind: 'code' as const, explica: 'Sube el registro.', reach: { internet: 'any' as const } },
    { id: 'mirar', kind: 'ai' as const, explica: 'Mira y apunta.', ai: { mode: 'write' as const, model: 'deepseek/deepseek-chat', service: null }, reach: { tools: [{ connector: 'odoo', tool: 'search_read', reads: true }, { connector: 'odoo', tool: 'write' }] } },
  ];
  await open({ card: view({ steps, enclosure: { ...base.enclosure, online: true }, reachAdded: [{ step: 'alta', reach: { call: true, tools: [{ connector: 'odoo', tool: 'create' }] } }] }) });
  const body = text(box);
  assert.match(body, /Fuera de este equipo/);
  assert.match(body, /Paso 3: Busca en la web con brave-search · Lee páginas web/);
  assert.match(body, /Paso 4: Puede cambiar en odoo: create/, 'a tool without the mark that it only looks up may change things');
  assert.match(body, /Paso 5: Sale a internet: a cualquier sitio/);
  assert.match(body, /Paso 6: Consulta en odoo: search_read · Puede cambiar en odoo: write, con lo que decida la IA/);
  assert.match(body, /Nuevo en esta versión\s*Paso 4: Puede cambiar en odoo: create/);
  assert.match(body, /Este flujo tiene pasos de código que salen a internet: podrían leer una de esas claves y enviarla fuera/);
  assert.match(body, /Entiendo que en este Mac los pasos de código pueden leer los ajustes de mis otros programas y enviarlos a internet/);
  assert.match(body, /usa odoo/, 'the step says who does it');
  assert.match(body, /sale de este equipo/);
  // A connector step's card says what it uses, not the files a code step reads and leaves.
  const { act } = await import('preact/test-utils');
  await act(async () => { box.querySelector<HTMLButtonElement>('[data-flow-step="alta"] .fv-step-btn')!.click(); });
  const detail = text(box.querySelector('.fv-detail')!);
  assert.match(detail, /Fuera de este equipo\s*Puede cambiar en odoo: create/);
  assert.doesNotMatch(detail, /No lee ficheros del proyecto|No deja ficheros/);
  await close();
  // Enclosed, a list of sites holds; with the setting, the private network is said.
  await open({ card: view({ steps: [{ ...base.steps[1]!, reach: { internet: ['api.ejemplo.es'], privateNetwork: true } }] }) });
  assert.match(text(box), /Paso 1: Sale a internet: api\.ejemplo\.es · Puede llegar también a tu red privada/);
  assert.doesNotMatch(text(box), /no le impide/);
  await close();
  // Without an enclosure the step runs loose: this computer's services and any site, said.
  await open({ card: view({ steps: [{ ...base.steps[1]!, reach: { internet: ['api.ejemplo.es'], local: true } }] }) });
  assert.match(text(box), /Sale a internet \(api\.ejemplo\.es\) y puede llegar a los servicios de este equipo\. Por ahora Battuta no le impide ir a otros sitios\./);
  await close();
});

test('several people share this Battuta and the flow\'s code goes out: the card warns, and «Crear» waits for the box', async () => {
  const base = view();
  await open({ card: view({ enclosure: { ...base.enclosure, coverage: 'full', needsConfirmation: true, online: true, sharedOnline: true } }) });
  assert.match(text(box), /sale a internet desde el servidor: llega también a la red del servidor y a los servicios de los demás/);
  const create = () => [...box.querySelectorAll('button')].find((b) => text(b) === 'Crear el flujo')!;
  assert.equal(create().disabled, true, 'without the box, «Crear» is off');
  const { act } = await import('preact/test-utils');
  const check = box.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  assert.match(text(check.closest('label') ?? check.parentElement!.parentElement!), /llegan a su red y a los servicios de los demás/);
  await act(async () => { check.click(); });
  await act(async () => { await settle(); });
  assert.equal(create().disabled, false, 'with the box, whoever creates it decides');
  await close();
});
