import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { until } from './until.ts';
import type { DeliverableRow, ProjectView } from '../src/shared/api.ts';

/**
 * «Descargar como Word / Excel» in Entregables (spec 6, 9.1): offered only for Markdown and CSV,
 * saved with the name the person knows the file by, and what the conversion left out or why it
 * failed said in a toast, never in silence. Made-up data only.
 */
mock.timers.enable({ apis: ['setInterval'] });
const row = (over: Partial<DeliverableRow> = {}): DeliverableRow => ({
  id: 'd1', marked: true, path: '/w/informes/out/informe.md', rel: 'out/informe.md', kind: 'file', at: Date.now(), caption: 'El informe',
  origin: 'session', sessionId: null, sessionName: null, handedOut: null, routineId: null, routineName: null,
  projectPath: '/w/informes', exists: true, kept: true, notKept: null, state: null,
  open: { kind: 'deliverable', id: 'informes', path: '2026-11-13 informe.md' }, ...over,
});
let rows: DeliverableRow[] = [row()];
const docx = () => new Response(new Uint8Array([0x50, 0x4b, 3, 4]), { headers: { 'content-type': 'application/octet-stream', 'x-battuta-export-notes': 'image-missing=2' } });
const file = {
  path: '2026-11-13 informe.md', text: '# Informe', binary: false, tooBig: false, size: 9, etag: 'e1',
  preview: null, openable: false, sniffed: null, wrongType: false, encoding: 'utf-8', damaged: false,
};
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/deliverables': () => ({ delivered: rows, deliveredTotal: rows.length, suggested: [], projects: ['/w/informes'] }),
  'GET /api/panel/deliverable/informes/fs/file': file,
  'POST /api/panel/deliverable/informes/fs/meta': { gone: [] },
  'GET /api/panel/deliverable/informes/fs/export': docx,
});
const { appState } = await import('../web/src/store.ts');
const { projects } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { DeliverablesScreen } = await import('../web/src/screens/DeliverablesScreen.tsx');
const { toast } = await import('../web/src/toast.ts');
const { downloadAs, exportChoices } = await import('../web/src/export.ts');

URL.createObjectURL = () => 'blob:http://127.0.0.1/1';
URL.revokeObjectURL = () => {};
const saved: string[] = [];
HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) { saved.push(this.download); };

const box = document.createElement('div');
document.body.append(box);
const project: ProjectView = { id: 'p1', path: '/w/informes', name: 'informes', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: Date.now() };
async function flush() { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); }
afterEach(async () => {
  await act(async () => { render(null, box); });
  saved.length = 0; server.calls.length = 0; toast.value = null; rows = [row()];
});

async function show() {
  appState.value = stateOf({ lang: 'es', capabilities: { openLocal: false } });
  projects.value = [project];
  await act(async () => { render(h(DeliverablesScreen, {}), box); });
  // Entering opens nothing: the first row, opened by hand.
  await until(async () => { await flush(); return box.querySelector('.ds-md-list .ds-row'); }, 'the list');
  await act(async () => { box.querySelector<HTMLButtonElement>('.ds-md-list .ds-row')!.click(); });
  await until(async () => { await flush(); return exportItems().length > 0; }, '«Descargar como…» in the reader');
}
/** «Descargar como…» lives in the reader's «Más acciones». */
const exportItems = () => [...box.querySelectorAll<HTMLButtonElement>('.bt-deliv-reader [role="menuitem"]')].filter((b) => (b.textContent ?? '').startsWith('Descargar como'));

test('which files offer «Descargar como…», with a label that names the file', () => {
  appState.value = stateOf({ lang: 'es' });
  assert.deepEqual(exportChoices('out/informe.md').map((c) => [c.to, c.label, c.aria]), [['docx', 'Descargar como Word', 'Descargar como Word: informe.md']]);
  assert.deepEqual(exportChoices('datos/ventas.csv').map((c) => c.label), ['Descargar como Excel']);
  assert.deepEqual(exportChoices('foto.png'), []);
});

test('Entregables: a Markdown row has «Descargar como Word» in its reader; it saves the copy converted with the original name and says what was left out', async () => {
  rows = [row(), row({ id: 'd2', rel: 'out/foto.png', path: '/w/informes/out/foto.png', kind: 'image', open: { kind: 'deliverable', id: 'informes', path: '2026-11-13 foto.png' } })];
  await show();
  const asWord = exportItems();
  assert.equal(asWord.length, 1, 'only the Markdown row');
  assert.equal(asWord[0]!.getAttribute('aria-label'), 'Descargar como Word: informe.md');
  await act(async () => { asWord[0]!.click(); });
  await flush();
  const call = server.to('GET /api/panel/deliverable/informes/fs/export')[0]!;
  assert.equal(call.query.get('path'), '2026-11-13 informe.md');
  assert.equal(call.query.get('to'), 'docx');
  assert.deepEqual(saved, ['informe.docx']);
  assert.equal(toast.value?.text, 'informe.docx descargado. Imágenes que no están en la carpeta, puestas como texto: 2.');
});

test('a refused conversion says why, in the page\'s language', async () => {
  appState.value = stateOf({ lang: 'es' });
  server.routes['GET /api/panel/session/s1/fs/export'] = () => new Response(JSON.stringify({ error: 'too-many-rows' }), { status: 413, headers: { 'content-type': 'application/json' } });
  await downloadAs('session', 's1', 'datos/enorme.csv', 'xlsx');
  assert.deepEqual(saved, []);
  assert.equal(toast.value?.text, 'No se pudo convertir: el CSV tiene más filas de las que caben en Excel (1 048 576).');
  appState.value = stateOf({ lang: 'en' });
  server.routes['GET /api/panel/session/s1/fs/export'] = () => new Response(JSON.stringify({ error: 'busy' }), { status: 503, headers: { 'content-type': 'application/json' } });
  await downloadAs('session', 's1', 'datos/enorme.csv', 'xlsx');
  assert.equal(toast.value?.text, 'Other conversions are running. Try again in a moment.');
});
