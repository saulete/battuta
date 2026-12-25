import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FolderListingView, IncludedFlowView, ProjectView } from '../src/shared/api.ts';
import { EMPTY_STATE_ROUTES, failure, fakeServer, settle, stateOf, text, type Routes } from './web-dom.ts';

/**
 * «Incluidos en Battuta» in Flujos (plan of Flujos, C4): the flow with its one line and the two ways
 * to start; «Usar» opening its form with the project and each thing that enters and where it leaves,
 * chosen with the folder browser anywhere on this computer (a file one for the orders, a folder one
 * for the invoices and the sheet); and «Ver cómo funciona» with the demo's sentence when no assistant
 * is ready and with the run's screen when it starts. Exact elements, never a region's centre.
 */

const flow: IncludedFlowView = {
  id: 'invoices', name: 'facturas-pedidos', time: '08:00', demo: null,
  enclosure: { hasCode: true, coverage: 'partial', needsConfirmation: true },
};

const project: ProjectView = {
  id: 'p1', path: '/w/tienda', name: 'Tienda', exists: true, hidden: false, starred: false,
  worktrees: [], transcripts: 0, lastActivity: 1_700_000_000_000,
};

const card = {
  flow: 'facturas-pedidos', print: 'a'.repeat(64), noun: { one: 'factura', many: 'facturas' },
  steps: [], cases: { folder: '', pattern: '' },
  inputs: [
    { id: 'facturas', kind: 'folder', explica: 'La carpeta de las facturas.' },
    { id: 'pedidos', kind: 'file', explica: 'El fichero de pedidos.', accept: ['.csv'] },
  ],
  output: {
    explica: 'La carpeta donde deja la hoja.',
    limits: { files: 100, fileBytes: 20 * 1024 * 1024, totalBytes: 100 * 1024 * 1024 },
    ceilings: { files: 1000, fileBytes: 64 * 1024 * 1024, totalBytes: 512 * 1024 * 1024 },
  },
  reads: [], writes: [], libraries: [], examples: null,
  enclosure: { hasCode: true, coverage: 'partial', needsConfirmation: true },
  changedSinceProposed: false, trying: false,
};

const listing = (path: string, parent: string | null, entries: FolderListingView['entries']): FolderListingView =>
  ({ path, parent, isProject: false, entries, truncated: false });
const dir = (path: string) => ({ name: path.split('/').pop()!, path, kind: 'dir' as const, isProject: false, isRepo: false });
const file = (path: string, size = 10) => ({ name: path.split('/').pop()!, path, kind: 'file' as const, size, isProject: false, isRepo: false });

/** The folders and files of the test's computer, by path: the project's and one outside it. */
const browse = (c: { query: URLSearchParams }): FolderListingView => {
  const path = c.query.get('path') ?? '/w/tienda';
  if (path === '/w/tienda') return listing(path, '/w', [dir('/w/tienda/facturas')]);
  if (path === '/w') return listing(path, '/', [dir('/w/fuera')]);
  if (path === '/w/fuera') return listing(path, '/w', [dir('/w/fuera/facturas'), file('/w/fuera/pedidos.csv'), dir('/w/fuera/salida')]);
  if (path === '/w/fuera/facturas') return listing(path, '/w/fuera', []);
  return listing(path, path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : null, []);
};

let server!: ReturnType<typeof fakeServer>;
let box!: HTMLDivElement;

async function open(routes: Routes = {}) {
  server = fakeServer({
    ...EMPTY_STATE_ROUTES,
    'GET /api/flows/included': { flows: [flow] },
    'POST /api/flows/included/invoices/card': { card },
    'GET /api/projects/browse': browse,
    ...routes,
  });
  const { appState } = await import('../web/src/store.ts');
  const { projects } = await import('../web/src/sessions.ts');
  const { render, h } = await import('preact');
  const { act } = await import('preact/test-utils');
  const { IncludedFlows } = await import('../web/src/screens/routines/included-flows.tsx');
  appState.value = stateOf({ lang: 'es' });
  projects.value = [project];
  document.body.replaceChildren();
  box = document.createElement('div');
  document.body.append(box);
  await act(async () => { render(h(IncludedFlows, {}), box); });
  await act(async () => { await settle(); });
}

const close = async () => {
  const { render } = await import('preact');
  const { act } = await import('preact/test-utils');
  await act(async () => { render(null, box); });
  box.remove();
  location.hash = '';
  (await import('../web/src/automate-kept.ts')).forgetAutomateDrafts();
};

const button = (name: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.getAttribute('aria-label') ?? text(b)) === name);
  assert.ok(found, `the button «${name}» is there`);
  return found;
};

const click = async (el: Element) => {
  const { act } = await import('preact/test-utils');
  await act(async () => { (el as HTMLElement).click(); });
  // «Usar» has its own address: the page reads it when the browser says it changed.
  await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
  await act(async () => { await settle(); });
};

const submit = async (form: HTMLFormElement) => {
  const { act } = await import('preact/test-utils');
  await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  await act(async () => { await settle(); });
};

/** Goes to a full path in the folder browser and opens it, through «Ir a una ruta». */
async function goTo(picker: Element, path: string) {
  const input = picker.querySelector<HTMLInputElement>('.picker-paste input')!;
  const { act } = await import('preact/test-utils');
  await act(async () => { input.value = path; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => { (picker.querySelector('.picker-paste') as HTMLFormElement).requestSubmit(); });
  await act(async () => { await settle(); });
}

const row = (picker: Element, name: string): HTMLButtonElement => {
  const found = [...picker.querySelectorAll<HTMLButtonElement>('.picker-row')].find((b) => text(b).includes(name));
  assert.ok(found, `the row «${name}» is there`);
  return found;
};

test('the group: the flow, what it does, «Usar» and «Ver cómo funciona»', async () => {
  await open();
  const body = text(box);
  assert.match(body, /Incluidos en Battuta/);
  assert.match(body, /Revisar facturas contra pedidos/);
  assert.match(body, /Trae solo las facturas que no cuadran/);
  assert.match(body, /Usar/);
  assert.match(body, /Ver cómo funciona/);
  await close();
});

test('«Usar»: the project, the invoices and the orders, picked anywhere on this computer, and where it leaves', async () => {
  await open({
    'POST /api/flows/included/invoices/use': (c: { body: unknown }) => {
      assert.deepEqual(c.body, {
        projectPath: '/w/tienda',
        inputs: { facturas: '/w/fuera/facturas', pedidos: '/w/fuera/pedidos.csv' },
        output: '/w/fuera/salida',
        time: '08:00', flowPrint: 'a'.repeat(64),
      });
      return { routineId: 'r-1', projectId: 'p1' };
    },
  });
  await click(button('Usar «Revisar facturas contra pedidos»'));
  const form = document.querySelector('[role="dialog"]')!;
  assert.match(text(form), /Elige con qué trabaja y dónde deja el resultado/);
  assert.doesNotMatch(text(form), /Todo queda dentro del proyecto/);
  assert.match(text(form), /Proyecto/);
  assert.match(text(form.querySelector('select')!), /Tienda/);
  assert.match(text(form), /La carpeta de las facturas/);
  assert.match(text(form), /El fichero de pedidos/);
  // Each place: a short question for its label, the flow's words below, «Sin elegir» and one «Elegir…».
  assert.match(text(form), /¿Qué carpeta mira\?\s*Sin elegir\s*Elegir…\s*La carpeta de las facturas/);
  assert.match(text(form), /¿Qué fichero mira\?/);
  assert.match(text(form), /¿Dónde lo deja\?/);
  assert.doesNotMatch(text(form), /Elegir…\s*Elegir…/, 'the picker is named once');
  assert.match(text(form), /Qué hace, paso a paso/, 'what the flow does is in sight before «Crear»');
  assert.match(text(form.querySelector('.rt-facts')!), /De lunes a viernes a las 08:00.*ninguno de sus pasos usa IA.*Solo corre con Battuta en marcha.*Ver cómo funciona/s, 'when, what it spends, when it does not run and how to see it work');

  // The invoices: the folder browser starts in the project and goes anywhere; one folder, no files offered.
  const pickerButton = (label: string) => [...form.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? '').includes(label))!;
  await click(pickerButton('La carpeta de las facturas'));
  const picker = document.querySelector('.folder-picker')!;
  assert.ok(picker, 'the folder browser opened');
  assert.match(text(picker), /\/w\/tienda/);
  assert.match(picker.querySelector('.picker-list')!.getAttribute('aria-label') ?? '', /Carpetas/);
  await goTo(picker, '/w/fuera');
  assert.match(text(picker), /pedidos\.csv/);
  await click(row(picker, 'facturas'));
  await click([...picker.querySelectorAll('button')].find((b) => text(b) === 'Elegir esta carpeta')!);
  assert.match(text(form), /\/w\/fuera\/facturas/);
  assert.equal(text(pickerButton('La carpeta de las facturas')), 'Cambiar', 'once chosen, the button changes it');

  // The orders: a file browser, filtered to the extensions the flow takes.
  await click(pickerButton('El fichero de pedidos'));
  const files = document.querySelector('.folder-picker')!;
  assert.ok(files, 'the file browser opened');
  await goTo(files, '/w/fuera');
  assert.match(files.querySelector('.picker-list')!.getAttribute('aria-label') ?? '', /Carpetas y ficheros/);
  await click(row(files, 'pedidos.csv'));
  await click([...files.querySelectorAll('button')].find((b) => text(b) === 'Elegir este fichero')!);
  assert.match(text(form), /\/w\/fuera\/pedidos\.csv/);

  // Where it leaves: another folder outside the project, and «Crear» sends the three paths.
  await click(pickerButton('La carpeta donde deja la hoja'));
  const out = document.querySelector('.folder-picker')!;
  await goTo(out, '/w/fuera');
  await click(row(out, 'salida'));
  await click([...out.querySelectorAll('button')].find((b) => text(b) === 'Elegir esta carpeta')!);
  const create = [...form.querySelectorAll('button')].find((b) => text(b) === 'Crear el flujo') as HTMLButtonElement;
  assert.equal(create.disabled, true, 'the box is needed here: this computer does not enclose the code steps');
  await click(form.querySelector('input[type="checkbox"]')!);
  assert.equal(create.disabled, false);
  await submit(form.querySelector('form')!);
  assert.equal(server.to('POST /api/flows/included/invoices/use').length, 1);
  await close();
});

test('«Usar» has its own address: opened from it, and closed it is Flujos again; «Ver cómo funciona» inside goes to the demo', async () => {
  await open();
  const { act } = await import('preact/test-utils');
  const goTo = async (hash: string) => { location.hash = hash; await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); }); await act(async () => { await settle(); }); };
  await goTo('#/flows/use-invoices?project=p1');
  assert.ok(document.querySelector('[role="dialog"] form'), 'the form');
  await click(button('Cancelar'));
  assert.equal(location.hash, '#/flows?project=p1');
  assert.equal(document.querySelector('[role="dialog"]'), null);
  await goTo('#/flows/use-invoices');
  await click(button('Ver cómo funciona'));
  assert.equal(document.querySelectorAll('[role="dialog"]').length, 1);
  assert.match(text(document.querySelector('[role="dialog"]')!), /Con unas pocas facturas inventadas/);
  await close();
});

test('«Usar»: what was filled is there after «Ver cómo funciona», closed or gone on to its run; «Cancelar» empties it', async () => {
  const two = { ...project, id: 'p2', path: '/w/otra', name: 'Otra' };
  await open({ 'POST /api/flows/included/invoices/demo': { routineId: 'r-demo', projectId: 'pd' } });
  const { act } = await import('preact/test-utils');
  const { projects } = await import('../web/src/sessions.ts');
  const { t } = await import('../web/src/store.ts');
  await act(async () => { projects.value = [project, two]; });
  const goTo = async (hash: string) => { location.hash = hash; await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); }); await act(async () => { await settle(); }); };
  const dialog = () => document.querySelector('[role="dialog"]')!;
  const put = async (el: HTMLInputElement | HTMLSelectElement, value: string, event: string) => { await act(async () => { el.value = value; el.dispatchEvent(new Event(event, { bubbles: true })); }); await act(async () => { await settle(); }); };
  const has = () => [dialog().querySelector('select')!.value, dialog().querySelector<HTMLInputElement>('input[type="time"]')!.value, /\/w\/otra/.test(text(dialog().querySelector('.fi-places')!))];
  await goTo('#/flows/use-invoices?project=p2');
  assert.deepEqual(has(), ['/w/otra', '08:00', false], 'it starts in the project of the filter');
  await put(dialog().querySelector<HTMLInputElement>('input[type="time"]')!, '07:15', 'input');
  await click([...dialog().querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? '').includes('La carpeta de las facturas'))!);
  await click([...document.querySelectorAll('.folder-picker button')].find((b) => text(b) === 'Elegir esta carpeta')!);
  const FILLED = ['/w/otra', '07:15', true];
  assert.deepEqual(has(), FILLED);
  await click(button('Ver cómo funciona'));
  assert.equal(location.hash, '#/flows/use-invoices?project=p2', 'the same address: Back leaves the form, not a step in between');
  await click([...dialog().querySelectorAll('button')].find((b) => text(b) === t.value('flows.included.demo.cancel'))!);
  assert.deepEqual(has(), FILLED, 'closed, the form as it was');
  await click(button('Ver cómo funciona'));
  await click(dialog().querySelector('input[type="checkbox"]')!);
  await click([...dialog().querySelectorAll('button')].find((b) => text(b) === 'Empezar')!);
  await goTo(location.hash);
  assert.match(location.hash, /r-r-demo/);
  assert.equal(document.querySelector('[role="dialog"]'), null, 'gone on to its run');
  await goTo('#/flows/use-invoices');
  assert.deepEqual(has(), FILLED, 'back from the run');
  await click(button('Cancelar'));
  await goTo('#/flows/use-invoices');
  assert.deepEqual(has(), ['/w/tienda', '08:00', false], 'cancelled');
  await close();
});

test('«Ver cómo funciona» without an assistant: the sentence and the way to set one up', async () => {
  await open({ 'POST /api/flows/included/invoices/demo': () => failure(409, 'no-assistant') });
  await click(button('Ver cómo funciona «Revisar facturas contra pedidos»'));
  const dialog = document.querySelector('[role="dialog"]')!;
  assert.match(text(dialog), /Con unas pocas facturas inventadas, de verdad/);
  const check = dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  await click(check);
  await click([...dialog.querySelectorAll('button')].find((b) => text(b) === 'Empezar')!);
  assert.match(text(dialog), /Para verlo funcionar de verdad hace falta un asistente listo/);
  assert.match(text(dialog), /No lo fingimos/);
  assert.ok([...dialog.querySelectorAll('button')].some((b) => text(b) === 'Preparar un asistente'));
  await close();
});

test('«Ver cómo funciona» with an assistant: the demo starts and opens its live run', async () => {
  await open({
    'POST /api/flows/included/invoices/demo': (c: { body: unknown }) => {
      assert.deepEqual(c.body, { confirm: true });
      return { routineId: 'r-demo', projectId: 'p-demo', runId: 'run-1' };
    },
  });
  await click(button('Ver cómo funciona «Revisar facturas contra pedidos»'));
  const dialog = document.querySelector('[role="dialog"]')!;
  await click(dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
  await click([...dialog.querySelectorAll('button')].find((b) => text(b) === 'Empezar')!);
  assert.match(location.hash, /^#\/flows\/r-r-demo/);
  assert.match(location.hash, /tab=runs/);
  await close();
});
