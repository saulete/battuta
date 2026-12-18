import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { MODULES } from '../src/shared/modules.ts';
import type { DocHit, ProjectView } from '../src/shared/api.ts';

/** Buscar's «Documentos» (Documental), drawn in jsdom against a fake server. */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, openFile } = await import('../web/src/store.ts');
const { projects } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Search } = await import('../web/src/screens/Search.tsx');
const { docsStatus } = await import('../web/src/screens/Status.tsx');

const built = MODULES.map((m) => m.id);
const withModules = (on: string[]) => stateOf({ lang: 'es', modules: { profile: 'custom', start: 'development', on, ask: false } });
const project = { id: 'p1', path: '/w/informes', name: 'informes', exists: true, hidden: false } as ProjectView;
// A document whose text looks like HTML and Markdown: it must stay text.
const hit: DocHit = { projectId: 'p1', projectPath: '/w/informes', path: 'documentos/acta.docx', name: 'acta.docx', at: Date.now() - 60_000, snippet: '<img src=x onerror="alert(1)"> **negrita** el \u0002abrigo\u0003 de [otoño](javascript:alert(1))', hits: 3 };

const box = document.createElement('div');
document.body.append(box);
async function typeIn(q: string) {
  const input = box.querySelector('input[type=search]') as HTMLInputElement;
  await act(async () => { input.value = q; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await new Promise((r) => setTimeout(r, 260));
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}

test('the documents group: its snippet is plain text with only the marks highlighted, and it opens the file in Ficheros', async () => {
  appState.value = withModules(built);
  projects.value = [project];
  server.routes['GET /api/search'] = { hits: [], indexing: false };
  server.routes['GET /api/search/documents'] = [hit];
  server.routes['GET /api/projects/p1/find'] = { files: [], branches: [] };
  await act(async () => { render(h(Search, {}), box); });
  await typeIn('abrigo');
  assert.equal(server.to('GET /api/search/documents').length, 1);
  const row = box.querySelector('.search-doc')!;
  assert.ok(row, 'a document row');
  assert.match(text(row), /acta\.docx/);
  assert.match(text(row), /3 pasajes/);
  const snippet = row.querySelector('.snippet')!;
  assert.equal(snippet.querySelectorAll('img, a, strong, b, script').length, 0, 'nothing of the text became an element');
  assert.deepEqual([...snippet.querySelectorAll('mark')].map((m) => m.textContent), ['abrigo']);
  assert.ok(snippet.textContent!.includes('<img src=x onerror="alert(1)"> **negrita**'), 'shown as written');
  assert.ok(text(box).includes('Documentos · 1'), 'its filter, with its count');
  await act(async () => { (row as HTMLButtonElement).click(); });
  assert.deepEqual(openFile.value, { path: 'documentos/acta.docx', to: 'project:p1' });
  assert.equal(location.hash, '#/project/p1/files');
  await act(async () => { render(null, box); });
});

test('Documental off: no request, no group, no filter', async () => {
  appState.value = withModules(built.filter((id) => id !== 'documents'));
  server.calls.length = 0;
  await act(async () => { render(h(Search, {}), box); });
  await typeIn('abrigo');
  assert.equal(server.to('GET /api/search/documents').length, 0);
  assert.equal(box.querySelector('.search-doc'), null);
  assert.ok(!text(box).includes('Documentos'));
  await act(async () => { render(null, box); });
});

test('Estado\'s line: size, documents and when the last pass ended; what was left out, said', () => {
  appState.value = withModules(built);
  const now = Date.now();
  assert.equal(docsStatus({ bytes: 2 * 1024 * 1024, documents: 12, skipped: 0, lastPass: now - 3 * 60_000, running: false }, 'es', now).detail, '2 MB · 12 documentos · última pasada hace 3 minutos');
  assert.match(docsStatus({ bytes: 1, documents: 1, skipped: 2, lastPass: now, running: false }, 'es', now).fix!, /2 sin leer/);
  assert.match(docsStatus({ bytes: 0, documents: 0, skipped: 0, lastPass: null, running: false }, 'es', now).detail, /Aún sin pasar/);
});

test('a project folder whose documents the system will not let Battuta read: said in Buscar, never a silent «nothing»', async () => {
  const folders = [{ path: '/w/informes', by: ['documents' as const], since: 1 }];
  appState.value = { ...withModules(built), unreadable: { mac: true, folders } };
  projects.value = [project];
  server.routes['GET /api/search'] = { hits: [], indexing: false };
  server.routes['GET /api/search/documents'] = [];
  await act(async () => { render(h(Search, {}), box); });
  await typeIn('castaña');
  const note = box.querySelector('.search-note');
  assert.ok(note, 'the note');
  assert.match(text(note), /No se pueden leer los documentos de \/w\/informes: macOS no da permiso a Battuta/);
  // Only Files saw it: not a word in Buscar's documents.
  await act(async () => { appState.value = { ...withModules(built), unreadable: { mac: true, folders: [{ ...folders[0]!, by: ['files' as const] }] } }; });
  assert.equal(box.querySelector('.search-note'), null);
  // Documental off: nothing about documents.
  await act(async () => { appState.value = { ...withModules(built.filter((id) => id !== 'documents')), unreadable: { mac: true, folders } }; });
  assert.equal(box.querySelector('.search-note'), null);
  await act(async () => { render(null, box); });
});
