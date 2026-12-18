import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatItem } from '../src/shared/chat.ts';
import type { FlowProposalView, FlowRoutineView, FolderListingView, RoutineView } from '../src/shared/api.ts';
import { failure, fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES, type Routes } from './web-dom.ts';

/**
 * The fichas of what the person chooses for a flow (Flujos, segunda parte, C3): on a session's card,
 * one per thing it reads (a folder, or a file filtered by the extensions it takes), the folder where
 * it leaves files, «mover» off by default and saying it moves the original, and the tops; «Crear» off
 * until they are complete, and what it sends; a refusal of the server on its ficha; «Instala: …»;
 * and «Cambiar» in «Qué hace», which opens the same fichas and saves through `…/flow/chosen`. No
 * field takes a typed path: every one comes from the picker.
 */

const PRINT = 'a'.repeat(64);
const MB = 1024 * 1024;
const LIMITS = { files: 100, fileBytes: 20 * MB, totalBytes: 100 * MB };
const CEILINGS = { files: 1000, fileBytes: 64 * MB, totalBytes: 512 * MB };

const asks = {
  cases: { folder: '', pattern: '' },
  input: { id: 'facturas', kind: 'folder' as const, explica: 'La carpeta donde llegan las facturas.' },
  inputs: [
    { id: 'facturas', kind: 'folder' as const, explica: 'La carpeta donde llegan las facturas.' },
    { id: 'pedidos', kind: 'file' as const, explica: 'Tu hoja de pedidos.', accept: ['.csv', '.xlsx'] },
  ],
  output: { explica: 'Deja una hoja con las que no cuadran y cada factura en su carpeta.', limits: LIMITS, ceilings: CEILINGS, places: true },
};

const card = (over: Partial<FlowProposalView> = {}): FlowProposalView => ({
  flow: 'facturas', print: PRINT, noun: { one: 'factura', many: 'facturas' },
  steps: [{ id: 'comparar', kind: 'code', explica: 'Compara con los pedidos.' }],
  ...asks, reads: [], writes: [], libraries: [{ name: 'openpyxl', version: '3.1.5' }, { name: 'et-xmlfile', version: '2.0.0' }],
  examples: null, enclosure: { hasCode: true, coverage: 'full', needsConfirmation: false },
  changedSinceProposed: false, trying: false, ...over,
});

const listing = (path: string, parent: string | null, entries: FolderListingView['entries']): FolderListingView => ({ path, parent, isProject: false, entries, truncated: false });
const dir = (path: string) => ({ name: path.split('/').pop()!, path, kind: 'dir' as const, isProject: false, isRepo: false });
const file = (path: string) => ({ name: path.split('/').pop()!, path, kind: 'file' as const, size: 10, isProject: false, isRepo: false });
const browse = (c: { query: URLSearchParams }): FolderListingView => {
  const path = c.query.get('path') ?? '/w/tienda';
  if (path === '/w/tienda') return listing(path, '/w', [dir('/w/tienda/facturas'), dir('/w/tienda/salida'), file('/w/tienda/pedidos.csv'), file('/w/tienda/notas.txt')]);
  if (path === '/w/tienda/salida') return listing(path, '/w/tienda', [dir('/w/tienda/salida/2026')]);
  if (path === '/w/tienda/facturas') return { ...listing(path, '/w/tienda', [dir('/w/tienda/facturas/2025'), file('/w/tienda/facturas/f-1.pdf'), file('/w/tienda/facturas/f-2.pdf')]), truncated: true };
  return listing(path, '/w/tienda', []);
};

let server!: ReturnType<typeof fakeServer>;
let box!: HTMLDivElement;

const item: Extract<ChatItem, { kind: 'proposal' }> = {
  kind: 'proposal', id: 'p1', status: 'waiting', routine: { name: 'Revisar facturas', kind: 'flow', flujo: 'facturas', schedule: '0 8 * * *' },
};

async function openCard(view: FlowProposalView, routes: Routes = {}, replaces?: string): Promise<void> {
  server = fakeServer({ ...EMPTY_STATE_ROUTES, 'GET /api/routines/proposals/p1/flow': view, 'GET /api/projects/browse': browse, ...routes });
  const { appState } = await import('../web/src/store.ts');
  const { routinesView, routinesLoaded } = await import('../web/src/routines.ts');
  const { projects } = await import('../web/src/sessions.ts');
  const { render, h } = await import('preact');
  const { act } = await import('preact/test-utils');
  const { FlowProposalCard } = await import('../web/src/components/chat/FlowProposalCard.tsx');
  appState.value = stateOf({ lang: 'es' });
  projects.value = [];
  routinesView.value = { routines: [], scheduled: [], proposals: [{ id: 'p1', sessionId: 's1', projectPath: '/w/tienda', createdAt: 1, draft: { ...item.routine, ...(replaces ? { replaces } : {}) } }], attention: [] };
  routinesLoaded.value = true;
  document.body.replaceChildren();
  box = document.createElement('div');
  document.body.append(box);
  await act(async () => { render(h(FlowProposalCard, { item, sessionId: 's1' }), box); });
  await act(async () => { await settle(); });
  // A change reads the routine it changes once the card is there.
  if (replaces) await act(async () => { await settle(); });
}

const close = async () => {
  const { render } = await import('preact');
  const { act } = await import('preact/test-utils');
  await act(async () => { render(null, box); });
  box.remove();
};

const click = async (el: Element) => {
  const { act } = await import('preact/test-utils');
  await act(async () => { (el as HTMLElement).click(); });
  await act(async () => { await settle(); });
};
const buttonIn = (root: ParentNode, name: string): HTMLButtonElement => {
  const found = [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === name);
  assert.ok(found, `the button «${name}» is there`);
  return found;
};
const ficha = (id: string) => document.querySelector<HTMLElement>(`[data-choice="${id}"]`)!;

/** Where the open picker is: its last crumb. */
const pickerAt = () => text(document.querySelector('.folder-picker .picker-crumb.here'));

/**
 * Picks with the folder browser from a ficha: a folder (opened and chosen) or a file (marked and
 * chosen). `up`: it opens where the last pick on the card was, so it goes up first.
 */
async function pickFrom(fichaId: string, name: string, kind: 'folder' | 'file', o: { up?: boolean } = {}) {
  await click(ficha(fichaId).querySelector('.fc-ficha-place button')!);
  const picker = document.querySelector('.folder-picker')!;
  assert.ok(picker, 'the folder browser opened');
  if (o.up) await click(picker.querySelector('.picker-up')!);
  const row = [...picker.querySelectorAll<HTMLButtonElement>('.picker-row')].find((b) => text(b).includes(name))!;
  assert.ok(row, `the row «${name}»`);
  await click(row);
  await click(buttonIn(document.querySelector('.folder-picker')!, kind === 'file' ? 'Elegir este fichero' : 'Elegir esta carpeta'));
}

test('the card of an open flow: a ficha per thing it reads and where it leaves, «Crear» off until they are complete, and what it sends', async () => {
  await openCard(card());
  const body = text(box);
  assert.match(body, /Faltan 3/, 'two entries and the output folder');
  assert.match(body, /Instala:\s*openpyxl 3\.1\.5 · et-xmlfile 2\.0\.0/);
  assert.match(text(ficha('flow-p1-in-facturas')), /¿Qué carpeta mira\?\s*por completar\s*La carpeta donde llegan las facturas\.\s*Sin elegir/);
  assert.match(text(ficha('flow-p1-in-pedidos')), /¿Qué fichero mira\?.*Un fichero \.csv · \.xlsx\./);
  assert.match(text(ficha('flow-p1-out')), /¿Dónde lo deja\?.*Nunca pisa un fichero tuyo/);
  assert.match(text(box.querySelector('.fc-safety')!), /Topes de cada ejecución: hasta 100 ficheros, 20 MB cada uno y 100 MB en total/);
  assert.equal(box.querySelector('.fc-choices input[type="text"], .fc-choices textarea'), null, 'no field takes a typed path');
  const move = ficha('flow-p1-out').querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  assert.equal(move.checked, false, '«mover» is off by default');
  assert.match(text(ficha('flow-p1-out')), /Mover en vez de copiar\s*Apagado, copia: tu original se queda donde está/);
  assert.equal(buttonIn(box, 'Crear el flujo').disabled, true, 'nothing chosen: «Crear» off');
  assert.match(text(box), /Completa lo que está «por completar» para poder crearlo/);

  // Choosing a folder: the files in it are seen, muted and not offered, so it does not look empty.
  await click(ficha('flow-p1-in-facturas').querySelector('.fc-ficha-place button')!);
  const picker = document.querySelector('.folder-picker')!;
  assert.equal(pickerAt(), 'tienda', 'nothing chosen yet: the project');
  assert.deepEqual([...picker.querySelectorAll('.picker-row.is-seen')].map(text), ['pedidos.csv', 'notas.txt'], 'its files, muted');
  assert.equal(picker.querySelector('.picker-row.is-seen')!.tagName, 'SPAN', 'a file is not a button where a folder is chosen');
  assert.match(text(picker), /Los ficheros se ven para que sepas qué hay dentro/);
  assert.doesNotMatch(text(picker), /No hay carpetas aquí/);
  await click(buttonIn(picker, 'Cancelar'));
  await pickFrom('flow-p1-in-facturas', 'facturas', 'folder');
  // A file entry opens in the folder last chosen on this card, and lists only the files it takes: the .txt is not offered.
  await click(ficha('flow-p1-in-pedidos').querySelector('.fc-ficha-place button')!);
  assert.equal(pickerAt(), 'facturas', 'the next picker opens where the last pick was');
  assert.match(text(document.querySelector('.folder-picker')!), /Hay más ficheros de los que caben aquí; las carpetas salen todas, arriba\./, 'cut among the files: the line says so');
  await click(document.querySelector('.folder-picker .picker-up')!);
  assert.doesNotMatch(text(document.querySelector('.folder-picker')!), /notas\.txt/);
  await click(buttonIn(document.querySelector('.folder-picker')!, 'Cancelar'));
  await pickFrom('flow-p1-in-pedidos', 'pedidos.csv', 'file', { up: true });
  assert.match(text(box), /Falta 1/);
  assert.match(text(ficha('flow-p1-in-facturas')), /listo\s*La carpeta donde llegan las facturas\.\s*facturas\s*\/w\/tienda\s*Cambiar/);
  // A file's pick leaves its folder as the last one.
  await pickFrom('flow-p1-out', 'salida', 'folder');
  // «Cambiar» on a ficha that has a folder opens in that folder.
  await click(ficha('flow-p1-in-facturas').querySelector('.fc-ficha-place button')!);
  assert.equal(pickerAt(), 'facturas', 'the ficha\'s own folder');
  await click(buttonIn(document.querySelector('.folder-picker')!, 'Cancelar'));
  assert.doesNotMatch(text(box), /Falta/);

  const create = buttonIn(box, 'Crear el flujo');
  assert.equal(create.disabled, false, 'all chosen');
  let sent: unknown = null;
  server.routes['POST /api/routines/proposals/p1/accept'] = (c: { body: unknown }) => { sent = c.body; return { id: 'r1', name: 'Revisar facturas' }; };
  await click(create);
  assert.deepEqual(sent, {
    flowPrint: PRINT, flowInputs: { facturas: '/w/tienda/facturas', pedidos: '/w/tienda/pedidos.csv' }, flowOutput: '/w/tienda/salida',
  }, 'the places picked; no «mover» and no tops when they are the ones by default');
  await close();
});

test('«mover» ticked says it moves the original and is sent; tops changed are sent in bytes, and a bad one keeps «Crear» off', async () => {
  await openCard(card({ inputs: [asks.inputs[0]!], input: asks.inputs[0]! }));
  await pickFrom('flow-p1-in-facturas', 'facturas', 'folder');
  await pickFrom('flow-p1-out', 'salida', 'folder', { up: true });
  await click(ficha('flow-p1-out').querySelector('input[type="checkbox"]')!);
  assert.match(text(ficha('flow-p1-out')), /Mueve tu original: deja de estar donde lo tenías/);
  await click(buttonIn(box.querySelector('.fc-safety')!, 'Cambiar los topes'));
  const { act } = await import('preact/test-utils');
  const type = async (id: string, v: string) => {
    const input = document.getElementById(id) as HTMLInputElement;
    await act(async () => { input.value = v; input.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { await settle(); });
  };
  await type('flow-p1-top-files', '5000');
  assert.match(text(box.querySelector('.fc-safety')!), /Un número entero entre 1 y el máximo/);
  assert.equal(buttonIn(box, 'Crear el flujo').disabled, true, 'a top past its ceiling');
  await type('flow-p1-top-files', '10');
  await type('flow-p1-top-fileMb', '30');
  let sent: unknown = null;
  server.routes['POST /api/routines/proposals/p1/accept'] = (c: { body: unknown }) => { sent = c.body; return { id: 'r1', name: 'Revisar facturas' }; };
  await click(buttonIn(box, 'Crear el flujo'));
  assert.deepEqual(sent, { flowPrint: PRINT, flowInputs: { facturas: '/w/tienda/facturas' }, flowOutput: '/w/tienda/salida', flowLimits: { files: 10, fileBytes: 30 * MB }, flowMove: true });
  await close();
});

test('a flow that leaves no case elsewhere has no «mover»; the server\'s refusal of a place goes on its ficha', async () => {
  await openCard(card({ output: { ...asks.output, places: false } }));
  assert.equal(ficha('flow-p1-out').querySelector('.fc-move'), null, 'nothing to move');
  await pickFrom('flow-p1-in-facturas', 'facturas', 'folder');
  await pickFrom('flow-p1-in-pedidos', 'pedidos.csv', 'file', { up: true });
  await pickFrom('flow-p1-out', 'salida', 'folder');
  server.routes['POST /api/routines/proposals/p1/accept'] = () => failure(400, 'flow-input', { reason: 'forbidden', entry: 'pedidos' });
  await click(buttonIn(box, 'Crear el flujo'));
  assert.match(text(ficha('flow-p1-in-pedidos')), /Ese sitio está protegido/);
  assert.equal(ficha('flow-p1-in-facturas').querySelector('[role="alert"]'), null, 'only on the ficha it belongs to');
  await close();
});

test('the same folder for what it reads and where it leaves: the output ficha says that is fine, and only then', async () => {
  await openCard(card({ inputs: [asks.inputs[0]!], input: asks.inputs[0]! }));
  await pickFrom('flow-p1-in-facturas', 'facturas', 'folder');
  assert.doesNotMatch(text(ficha('flow-p1-out')), /misma carpeta/);
  // The picker opens in the folder just chosen: «Elegir esta carpeta» takes it as it is.
  await click(ficha('flow-p1-out').querySelector('.fc-ficha-place button')!);
  await click(buttonIn(document.querySelector('.folder-picker')!, 'Elegir esta carpeta'));
  assert.match(text(ficha('flow-p1-out')), /Es la misma carpeta que mira, y está bien: lo que deja el flujo no vuelve a entrar como caso\./);
  await pickFrom('flow-p1-out', 'salida', 'folder', { up: true });
  assert.doesNotMatch(text(ficha('flow-p1-out')), /misma carpeta/, 'another folder: no line');
  await close();
});

test('a flow of the first form (a folder of the project) shows no fichas and «Crear» sends no places', async () => {
  await openCard(card({ cases: { folder: 'facturas', pattern: '*.pdf' }, input: null, inputs: [], output: null, libraries: [] }));
  assert.equal(box.querySelector('.fc-choices'), null);
  assert.match(text(box), /La carpeta «facturas» del proyecto/);
  assert.doesNotMatch(text(box), /Instala/);
  let sent: unknown = null;
  server.routes['POST /api/routines/proposals/p1/accept'] = (c: { body: unknown }) => { sent = c.body; return { id: 'r1', name: 'Revisar facturas' }; };
  await click(buttonIn(box, 'Crear el flujo'));
  assert.deepEqual(sent, { flowPrint: PRINT });
  await close();
});

test('a change of a routine already created starts with what it has, «listo» and editable; an entry it did not have stays to complete', async () => {
  // The new version keeps «facturas», drops «pedidos» and adds «clientes»; the routine moves its files and has its own tops.
  const clientes = { id: 'clientes', kind: 'file' as const, explica: 'Tu hoja de clientes.', accept: ['.csv'] };
  const had = what({ chosen: { inputs: [{ id: 'facturas', path: '/w/tienda/facturas' }, { id: 'pedidos', path: '/w/tienda/pedidos.csv' }], output: '/w/tienda/salida', limits: { ...LIMITS, files: 10 }, move: true } });
  await openCard(card({ inputs: [asks.inputs[0]!, clientes] }), { 'GET /api/routines/rf/flow': had }, 'rf');
  assert.match(text(ficha('flow-p1-in-facturas')), /listo.*facturas\s*\/w\/tienda.*Lo que ya tenía el flujo/);
  assert.match(text(ficha('flow-p1-in-clientes')), /por completar.*Sin elegir/, 'an entry the routine did not have');
  assert.match(text(ficha('flow-p1-out')), /listo.*salida.*Lo que ya tenía el flujo/);
  assert.equal(ficha('flow-p1-out').querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked, true, '«mover» as the routine had it');
  assert.match(text(box.querySelector('.fc-safety')!), /hasta 10 ficheros/);
  assert.match(text(box), /Falta 1/);
  assert.equal(buttonIn(box, 'Aplicar el cambio').disabled, true);
  await pickFrom('flow-p1-in-clientes', 'pedidos.csv', 'file');
  // Editable: the picker opens where the routine left files; another folder there, and it no longer says it is what it had.
  await pickFrom('flow-p1-out', '2026', 'folder');
  assert.doesNotMatch(text(ficha('flow-p1-out')), /Lo que ya tenía/);
  let sent: unknown = null;
  server.routes['POST /api/routines/proposals/p1/accept'] = (c: { body: unknown }) => { sent = c.body; return { id: 'rf', name: 'Revisar facturas' }; };
  await click(buttonIn(box, 'Aplicar el cambio'));
  assert.deepEqual(sent, {
    flowPrint: PRINT, flowInputs: { facturas: '/w/tienda/facturas', clientes: '/w/tienda/pedidos.csv' }, flowOutput: '/w/tienda/salida/2026', flowLimits: { files: 10 }, flowMove: true,
  });
  await close();
});

test('a change where the new flow no longer leaves cases elsewhere does not carry «mover», and an entry that changed kind stays to complete', async () => {
  const had = what({ chosen: { inputs: [{ id: 'facturas', path: '/w/tienda/facturas' }, { id: 'pedidos', path: '/w/tienda/pedidos.csv' }], output: '/w/tienda/salida', limits: LIMITS, move: true } });
  const pedidosFolder = { id: 'pedidos', kind: 'folder' as const, explica: 'La carpeta de los pedidos.' };
  await openCard(card({ inputs: [asks.inputs[0]!, pedidosFolder], output: { ...asks.output, places: false } }), { 'GET /api/routines/rf/flow': had }, 'rf');
  assert.match(text(ficha('flow-p1-in-pedidos')), /por completar/, 'a file before, a folder now');
  assert.equal(ficha('flow-p1-out').querySelector('.fc-move'), null);
  await pickFrom('flow-p1-in-pedidos', 'salida', 'folder');
  let sent: { flowMove?: boolean } | null = null;
  server.routes['POST /api/routines/proposals/p1/accept'] = (c: { body: { flowMove?: boolean } }) => { sent = c.body; return { id: 'rf', name: 'Revisar facturas' }; };
  await click(buttonIn(box, 'Aplicar el cambio'));
  assert.equal(sent!.flowMove, undefined, 'never sent where the flow moves nothing');
  await close();
});

const routine: RoutineView = {
  id: 'rf', name: 'Revisar facturas', projectPath: '/w/tienda', kind: 'flow', flow: { name: 'facturas', version: PRINT },
  schedule: '0 8 * * *', missed: 'once', notify: 'files', paused: false, createdAt: 1, lastCheck: 1, next: 2, runs: [],
};
const what = (over: Partial<FlowRoutineView> = {}): FlowRoutineView => {
  const { changedSinceProposed: _c, trying: _t, ...base } = card();
  return {
    ...base, acceptance: 'enclosed', acceptedBy: 'local', acceptedAt: 1, draftChanged: false, runs: 'ok',
    chosen: { inputs: [{ id: 'facturas', path: '/w/tienda/facturas' }, { id: 'pedidos', path: '/w/tienda/pedidos.csv' }], output: '/w/tienda/salida', limits: LIMITS, move: false },
    ...over,
  };
};

async function openWhat(view: FlowRoutineView, routes: Routes = {}) {
  server = fakeServer({ ...EMPTY_STATE_ROUTES, 'GET /api/routines/rf/flow': view, 'GET /api/projects/browse': browse, ...routes });
  const { appState } = await import('../web/src/store.ts');
  const { render, h } = await import('preact');
  const { act } = await import('preact/test-utils');
  const { FlowWhat } = await import('../web/src/screens/routines/flow-what.tsx');
  appState.value = stateOf({ lang: 'es' });
  document.body.replaceChildren();
  box = document.createElement('div');
  document.body.append(box);
  await act(async () => { render(h(FlowWhat, { r: routine }), box); });
  await act(async () => { await settle(); });
}

test('«Qué hace»: what it reads, where it leaves, whether it moves, its tops and what it installs; «Cambiar» saves through the same checks', async () => {
  await openWhat(what());
  const facts = text(box.querySelector('.fc-chosen')!);
  assert.match(facts, /Lee la carpeta\s*facturas\s*\/w\/tienda/);
  assert.match(facts, /Lee el fichero\s*pedidos\.csv/);
  assert.match(facts, /Deja en\s*salida/);
  assert.match(facts, /Copia o mueve\s*Copia: tu original se queda donde está/);
  assert.match(facts, /Topes\s*Hasta 100 ficheros por ejecución/);
  assert.match(facts, /Instala\s*openpyxl 3\.1\.5 · et-xmlfile 2\.0\.0/);

  await click(buttonIn(box, 'Cambiar'));
  const dialog = document.querySelector('.ds-dialog')!;
  assert.match(text(dialog), /Cambiar lo que elegiste/);
  const save = buttonIn(dialog, 'Guardar');
  assert.equal(save.disabled, true, 'nothing changed yet');
  await click(document.querySelector('[data-choice="fc-rf-out"] input[type="checkbox"]')!);
  assert.equal(buttonIn(document.querySelector('.ds-dialog')!, 'Guardar').disabled, false);

  server.routes['POST /api/routines/rf/flow/chosen'] = () => failure(400, 'flow-output', { reason: 'hidden' });
  await click(buttonIn(document.querySelector('.ds-dialog')!, 'Guardar'));
  assert.match(text(document.querySelector('[data-choice="fc-rf-out"]')!), /dentro de una carpeta oculta/, 'the refusal on its ficha; nothing saved');

  let sent: unknown = null;
  server.routes['POST /api/routines/rf/flow/chosen'] = (c: { body: unknown }) => { sent = c.body; return what({ chosen: { ...what().chosen!, move: true } }); };
  await click(buttonIn(document.querySelector('.ds-dialog')!, 'Guardar'));
  assert.deepEqual(sent, { flowInputs: { facturas: '/w/tienda/facturas', pedidos: '/w/tienda/pedidos.csv' }, flowOutput: '/w/tienda/salida', flowMove: true });
  assert.equal(document.querySelector('.ds-dialog'), null, 'closed once saved');
  assert.match(text(box.querySelector('.fc-chosen')!), /Mueve tu original a la carpeta de salida/);
  await close();
});

test('«Qué hace» of a routine of the first form keeps its facts, with «Instala» when it declares libraries, and no «Cambiar»', async () => {
  await openWhat(what({ cases: { folder: 'facturas', pattern: '*.pdf' }, input: null, inputs: [], output: null, writes: ['salida'] }));
  assert.equal(box.querySelector('.fc-chosen'), null);
  assert.match(text(box), /La carpeta «facturas» del proyecto/);
  assert.match(text(box), /Instala\s*openpyxl 3\.1\.5/);
  assert.equal([...box.querySelectorAll('button')].some((b) => text(b) === 'Cambiar'), false);
  await close();
});

const WRITES = {
  writes: [
    { step: 'hoja', explica: 'La hoja de registro.', perRun: true, mode: 'nuevo' as const, keep: 30 },
  ],
  versions: { perFile: 20, days: 90 },
};

test('how it leaves each file: proposed by the flow, changed on the card; only what differs is sent, and a bad number keeps «Crear» off', async () => {
  const { act } = await import('preact/test-utils');
  await openCard(card({ inputs: [asks.inputs[0]!], input: asks.inputs[0]!, output: { ...asks.output, places: false, ...WRITES } }));
  await pickFrom('flow-p1-in-facturas', 'facturas', 'folder');
  await pickFrom('flow-p1-out', 'salida', 'folder', { up: true });
  const out = () => ficha('flow-p1-out');
  const select = out().querySelector<HTMLSelectElement>('[data-writing="hoja"] select')!;
  assert.equal(select.value, 'nuevo', 'what the flow proposes');
  assert.deepEqual([...select.options].map((o) => o.text), ['Siempre el mismo, reemplazado', 'Uno nuevo cada ejecución'], 'a sheet of the whole run: never «uno por caso»');
  const keepOn = out().querySelector<HTMLInputElement>('[data-writing="hoja"] input[type="checkbox"]')!;
  assert.equal(keepOn.checked, true, '«Guardar solo los de las últimas ejecuciones» on');
  assert.equal(out().querySelector<HTMLInputElement>('#flow-p1-write-hoja-keep')!.value, '30');
  assert.match(text(out()), /los anteriores van a la Papelera de Battuta/);
  const type = async (el: HTMLInputElement, v: string) => {
    await act(async () => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { await settle(); });
  };
  await type(out().querySelector<HTMLInputElement>('#flow-p1-write-hoja-keep')!, '0');
  assert.equal(buttonIn(box, 'Crear el flujo').disabled, true, 'not a number of files');
  assert.match(text(out()), /Un número entero desde 1/);
  await type(out().querySelector<HTMLInputElement>('#flow-p1-write-hoja-keep')!, '5000');
  assert.equal(buttonIn(box, 'Crear el flujo').disabled, false, 'no top: any whole number');
  await type(out().querySelector<HTMLInputElement>('#flow-p1-write-hoja-keep')!, '30');
  assert.equal(buttonIn(box, 'Crear el flujo').disabled, false);
  // «Siempre el mismo»: it says where the versions go and how many.
  await act(async () => { select.value = 'mismo'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await act(async () => { await settle(); });
  assert.match(text(out()), /guarda la versión anterior en sus datos, nunca en tu carpeta \(20 versiones, 90 días\)/);
  assert.match(text(out()), /Solo reemplaza lo que dejó él mismo/);
  let sent: unknown = null;
  server.routes['POST /api/routines/proposals/p1/accept'] = (c: { body: unknown }) => { sent = c.body; return { id: 'r1', name: 'Revisar facturas' }; };
  await click(buttonIn(box, 'Crear el flujo'));
  assert.deepEqual(sent, { flowPrint: PRINT, flowInputs: { facturas: '/w/tienda/facturas' }, flowOutput: '/w/tienda/salida', flowWriting: { hoja: { mode: 'mismo', keep: null } } });
  await close();
});

test('several steps leave files: «Qué hace» names each by its number, with its sentence under the value, not in the label', async () => {
  const long = 'Busca gestorías de Valencia barrio a barrio, se queda con las webs que no están ni en el fichero ni en Odoo y lee de cada una el contacto.';
  const two = {
    writes: [
      { step: 'buscar', explica: long, perRun: false, mode: 'por_caso' as const, keep: null },
      { step: 'hoja', explica: 'La hoja de registro.', perRun: true, mode: 'nuevo' as const, keep: 30 },
    ],
    versions: { perFile: 20, days: 90 },
  };
  await openWhat(what({ steps: [{ id: 'buscar', kind: 'code', explica: long }, { id: 'hoja', kind: 'code', explica: 'La hoja.' }], output: { ...asks.output, ...two } }));
  const labels = [...box.querySelectorAll('.fc-chosen [data-writing] dt')].map(text);
  assert.deepEqual(labels, ['Cómo deja el paso 1', 'Cómo deja el paso 2'], 'short labels: the column stays a column');
  assert.match(text(box.querySelector('.fc-chosen [data-writing="buscar"] dd')!), /barrio a barrio/, 'the sentence goes with the value');
  await close();
});

test('«Qué hace» says how it leaves each file, and «Cambiar» sends «guardar todos»', async () => {
  await openWhat(what({ output: { ...asks.output, ...WRITES }, chosen: { ...what().chosen!, writing: { hoja: { mode: 'nuevo', keep: 30 } } } }));
  assert.match(text(box.querySelector('.fc-chosen')!), /Cómo deja cada fichero\s*Uno nuevo cada ejecución; guarda los de las últimas 30/);
  await click(buttonIn(box, 'Cambiar'));
  await click(document.querySelector('.ds-dialog [data-writing="hoja"] input[type="checkbox"]')!);
  assert.match(text(document.querySelector('.ds-dialog [data-writing="hoja"]')!), /Se quedan todos/);
  let sent: unknown = null;
  server.routes['POST /api/routines/rf/flow/chosen'] = (c: { body: unknown }) => { sent = c.body; return what({ output: { ...asks.output, ...WRITES }, chosen: { ...what().chosen!, writing: { hoja: { mode: 'nuevo', keep: null } } } }); };
  await click(buttonIn(document.querySelector('.ds-dialog')!, 'Guardar'));
  assert.deepEqual(sent, { flowInputs: { facturas: '/w/tienda/facturas', pedidos: '/w/tienda/pedidos.csv' }, flowOutput: '/w/tienda/salida', flowWriting: { hoja: { mode: 'nuevo', keep: null } } });
  assert.match(text(box.querySelector('.fc-chosen')!), /Uno nuevo cada ejecución; se quedan todos/);
  await close();
});

/** A box of the brakes by its label. */
const brakeBox = (root: ParentNode, label: string): HTMLInputElement => {
  const l = [...root.querySelectorAll('label')].find((x) => text(x) === label);
  assert.ok(l, `the box «${label}»`);
  return document.getElementById(l.getAttribute('for')!) as HTMLInputElement;
};

test('the brakes on the card: on by default with what each keeps out; ticked, what it lets through, and «Crear» sends only those', async () => {
  await openCard(card({ inputs: [asks.inputs[0]!], input: asks.inputs[0]! }));
  // Folded in «Seguridad» under one line while all come on; a click opens it.
  const safety = box.querySelector<HTMLElement>('.fc-safety')!;
  const fold = safety.querySelector<HTMLButtonElement>('.ds-sheet-fold')!;
  assert.equal(fold.getAttribute('aria-expanded'), 'false');
  assert.match(text(safety.querySelector('.ds-sheet-head')!), /Seguridad\s*Todo puesto de serie: frenos y topes de tamaño\./);
  await click(fold);
  assert.equal(fold.getAttribute('aria-expanded'), 'true');
  const brakes = ficha('brakes');
  assert.match(text(brakes), /Frenos\s*Vienen puestos/);
  assert.match(text(brakes), /Permitir cualquier fórmula\s*Puesto: en Excel, solo cálculos dentro del propio libro/);
  assert.match(text(brakes), /Permitir documentos con macros y ficheros que se ejecutan\s*Puesto: no deja documentos con macros/);
  assert.match(text(brakes), /Siempre puestos: las carpetas del sistema y de Battuta quedan fuera, y Battuta no pasa tus claves a un paso automático/);
  assert.equal(brakeBox(brakes, 'Permitir cualquier fórmula').checked, false);
  assert.doesNotMatch(text(brakes), /otros índices/, 'no library from another index: no such brake');
  await click(brakeBox(brakes, 'Permitir cualquier fórmula'));
  assert.match(text(ficha('brakes')), /Deja pasar cualquier fórmula y lo que un documento trae de fuera al abrirse/);
  assert.match(text(ficha('brakes')), /Un CSV sale con sus fórmulas, sin neutralizar\. Las llamadas a otro programa siguen fuera/);
  assert.match(text(ficha('brakes')), /Puesto: no deja documentos con macros o fórmulas que abren otros programas/);
  // «Sin topes» with the tops: the fields go, and it says what it lets through.
  await click(brakeBox(box.querySelector('.fc-safety')!, 'Sin topes'));
  assert.match(text(box.querySelector('.fc-safety')!), /Sin topes: deja los ficheros que haga, del tamaño que sean, mientras quede sitio en el disco/);
  assert.doesNotMatch(text(box.querySelector('.fc-safety')!), /Cambiar los topes/);
  assert.match(text(box.querySelector('.fc-safety .ds-sheet-head')!), /Frenos quitados: 2/, 'the line says what was taken off');
  assert.equal(box.querySelector('.fc-safety .ds-sheet-fold'), null, 'a brake off: open, with no fold to hide it');
  await pickFrom('flow-p1-in-facturas', 'facturas', 'folder');
  await pickFrom('flow-p1-out', 'salida', 'folder', { up: true });
  let sent: unknown = null;
  server.routes['POST /api/routines/proposals/p1/accept'] = (c: { body: unknown }) => { sent = c.body; return { id: 'r1', name: 'Revisar facturas' }; };
  await click(buttonIn(box, 'Crear el flujo'));
  assert.deepEqual(sent, { flowPrint: PRINT, flowInputs: { facturas: '/w/tienda/facturas' }, flowOutput: '/w/tienda/salida', flowAllow: { anyFormula: true, noTops: true } });
  await close();
});

test('a refusal of the tops by the server opens «Seguridad» with its reason in sight, even when it was folded', async () => {
  await openCard(card({ inputs: [asks.inputs[0]!], input: asks.inputs[0]! }));
  const safety = box.querySelector<HTMLElement>('.fc-safety')!;
  assert.equal(safety.querySelector('.ds-sheet-fold')!.getAttribute('aria-expanded'), 'false', 'all on: folded');
  await pickFrom('flow-p1-in-facturas', 'facturas', 'folder');
  await pickFrom('flow-p1-out', 'salida', 'folder', { up: true });
  server.routes['POST /api/routines/proposals/p1/accept'] = () => failure(400, 'flow-limits');
  await click(buttonIn(box, 'Crear el flujo'));
  const now = box.querySelector<HTMLElement>('.fc-safety')!;
  assert.equal(now.querySelector('.ds-sheet-fold'), null, 'no fold while the refusal stands');
  assert.equal(now.querySelector<HTMLElement>('.ds-sheet-body')!.hidden, false);
  assert.match(text(now), /Algún tope pasa del máximo: revísalos\./);
  await close();
});

test('libraries from another index: shown with their host, and «Crear» waits until the person turns that brake off', async () => {
  const indexed = card({ inputs: [], input: null, output: null, cases: { folder: 'facturas', pattern: '*.pdf' }, libraries: [{ name: 'propia', version: '1.0.0', index: 'https://indice.ejemplo.invalid/simple/' }, { name: 'openpyxl', version: '3.1.5' }] });
  await openCard(indexed);
  assert.match(text(box), /Instala:\s*propia 1\.0\.0 \(indice\.ejemplo\.invalid\) · openpyxl 3\.1\.5/);
  // The index blocks «Crear»: «Seguridad» is open and has no fold, so it cannot be hidden.
  assert.equal(box.querySelector('.fc-safety .ds-sheet-fold'), null);
  assert.equal(box.querySelector<HTMLElement>('.fc-safety .ds-sheet-body')!.hidden, false);
  const brakes = ficha('brakes');
  assert.doesNotMatch(text(brakes), /fórmula/, 'it leaves no files for the person: no brakes of what leaves');
  assert.match(text(brakes), /Puesto: solo instala librerías del sitio habitual \(PyPI\)\. Este flujo las pide de https:\/\/indice\.ejemplo\.invalid\/simple\/: quítalo para poder probarlo o crearlo/);
  assert.match(text(box), /Falta 1/);
  assert.match(text(box), /Este flujo instala librerías de otro sitio: quita ese freno para poder probarlo o crearlo/);
  assert.equal(buttonIn(box, 'Crear el flujo').disabled, true);
  await click(brakeBox(brakes, 'Permitir librerías de otros índices'));
  assert.match(text(ficha('brakes')), /Instala librerías de https:\/\/indice\.ejemplo\.invalid\/simple\/, además de PyPI\. Cada una se comprueba por su huella/);
  let sent: unknown = null;
  server.routes['POST /api/routines/proposals/p1/accept'] = (c: { body: unknown }) => { sent = c.body; return { id: 'r1', name: 'Revisar facturas' }; };
  await click(buttonIn(box, 'Crear el flujo'));
  assert.deepEqual(sent, { flowPrint: PRINT, flowAllow: { otherIndex: true } });
  await close();
});

test('«Qué hace» says each brake turned off with what it lets through; «Cambiar» puts one back on', async () => {
  await openWhat(what({ chosen: { ...what().chosen!, allow: { runnable: true, noTops: true } } }));
  const facts = text(box.querySelector('.fc-chosen')!);
  assert.match(facts, /Topes\s*Sin topes: deja los ficheros que haga/);
  assert.match(facts, /Frenos quitados\s*Deja pasar documentos con macros, fórmulas o campos que llaman a otro programa \(DDE\) y ficheros que se ejecutan al abrirlos/);
  await click(buttonIn(box, 'Cambiar'));
  const dialog = document.querySelector('.ds-dialog')!;
  assert.equal(brakeBox(dialog, 'Permitir documentos con macros y ficheros que se ejecutan').checked, true);
  await click(brakeBox(dialog, 'Permitir documentos con macros y ficheros que se ejecutan'));
  let sent: unknown = null;
  server.routes['POST /api/routines/rf/flow/chosen'] = (c: { body: unknown }) => { sent = c.body; return what({ chosen: { ...what().chosen!, allow: { noTops: true } } }); };
  await click(buttonIn(document.querySelector('.ds-dialog')!, 'Guardar'));
  assert.deepEqual(sent, { flowInputs: { facturas: '/w/tienda/facturas', pedidos: '/w/tienda/pedidos.csv' }, flowOutput: '/w/tienda/salida', flowAllow: { noTops: true } });
  await close();
  // All on: said so.
  await openWhat(what());
  assert.match(text(box.querySelector('.fc-chosen')!), /Frenos\s*Todos puestos\./);
  await close();
});

test('«Probar» on the card tries with the brakes and tops the card has now', async () => {
  await openCard({ ...card({ inputs: [asks.inputs[0]!], input: asks.inputs[0]! }), examples: { count: 2, print: 'e'.repeat(64), trial: null, changed: null } });
  const sent: unknown[] = [];
  server.routes['POST /api/routines/proposals/p1/flow/try'] = (c: { body: unknown }) => { sent.push(c.body); return failure(409, 'session-closed'); };
  const tryButton = () => [...box.querySelectorAll('button')].find((b) => text(b).startsWith('Probar'))!;
  await click(tryButton());
  await click(brakeBox(ficha('brakes'), 'Permitir documentos con macros y ficheros que se ejecutan'));
  await click(brakeBox(box.querySelector('.fc-safety')!, 'Sin topes'));
  await click(tryButton());
  assert.deepEqual(sent, [{}, { flowAllow: { runnable: true, noTops: true } }]);
  await close();
});

test('«Probar» with libraries from another index: nothing is tried while that brake is on, and it goes with the trial once off', async () => {
  const indexed = card({ inputs: [], input: null, output: null, cases: { folder: 'facturas', pattern: '*.pdf' }, libraries: [{ name: 'propia', version: '1.0.0', index: 'https://indice.ejemplo.invalid/simple/' }] });
  await openCard({ ...indexed, examples: { count: 2, print: 'e'.repeat(64), trial: null, changed: null } });
  const sent: unknown[] = [];
  server.routes['POST /api/routines/proposals/p1/flow/try'] = (c: { body: unknown }) => { sent.push(c.body); return failure(409, 'session-closed'); };
  const tryButton = () => [...box.querySelectorAll('button')].find((b) => text(b).startsWith('Probar'))!;
  await click(tryButton());
  assert.deepEqual(sent, []);
  assert.match(text(ficha('brakes')), /Este flujo instala librerías de otro sitio: quita ese freno\./);
  await click(brakeBox(ficha('brakes'), 'Permitir librerías de otros índices'));
  await click(tryButton());
  assert.deepEqual(sent, [{ flowAllow: { otherIndex: true } }]);
  await close();
});
