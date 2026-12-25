import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { failure, fakeServer, later, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { MODULES } from '../src/shared/modules.ts';
import type { DocHit, ProjectView } from '../src/shared/api.ts';

/**
 * ⌘K and what is only inside a document: with two letters or more there is always
 * «Buscar «X» en todo», and Documental on, an «En los documentos» group of its own, asked after a
 * pause, that never holds the rest. Drawn in jsdom against a fake server; made-up projects only.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, openFile } = await import('../web/src/store.ts');
const { projects } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Palette, paletteOpen } = await import('../web/src/components/Palette.tsx');

const built = MODULES.map((m) => m.id);
const withModules = (on: string[]) => stateOf({ lang: 'es', modules: { profile: 'custom', start: 'development', on, ask: false } });
const project = { id: 'p1', path: '/w/cuentos', name: 'cuentos', exists: true, hidden: false } as ProjectView;
const hit: DocHit = { projectId: 'p1', projectPath: '/w/cuentos', path: 'libros/cuentos.epub', name: 'cuentos.epub', at: Date.now() - 60_000, snippet: 'el niño encontró una \u0002castaña\u0003 bajo el banco', hits: 2 };

const box = document.createElement('div');
document.body.append(box);
const rows = () => [...box.querySelectorAll('.palette-row')];
async function open() {
  await act(async () => { render(h(Palette, {}), box); });
  await act(async () => { paletteOpen.value = true; });
  await act(async () => { await settle(); });
}
async function typeIn(q: string, wait = 320) {
  const input = box.querySelector('.palette-input') as HTMLInputElement;
  await act(async () => { input.value = q; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await new Promise((r) => setTimeout(r, wait));
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
async function key(q: string) {
  const input = box.querySelector('.palette-input') as HTMLInputElement;
  await act(async () => { input.value = q; input.dispatchEvent(new Event('input', { bubbles: true })); });
}
async function shut() {
  await act(async () => { paletteOpen.value = false; });
  await act(async () => { render(null, box); });
}

test('a word only in a document: found from ⌘K, opened in Ficheros; «Buscar en todo» even with no conversation', async () => {
  appState.value = withModules(built);
  projects.value = [project];
  server.routes['GET /api/search'] = { hits: [], indexing: false };
  server.routes['GET /api/search/documents'] = [hit];
  server.calls.length = 0;
  await open();
  await typeIn('castaña');
  const asked = server.to('GET /api/search/documents');
  assert.equal(asked.length, 1, 'one ask, after the pause');
  assert.equal(asked[0]!.query.get('q'), 'castaña');
  assert.equal(asked[0]!.query.get('limit'), '10', 'a few more than the three shown');
  assert.ok(text(box).includes('En los documentos'), 'its group');
  const doc = rows().find((r) => text(r).includes('cuentos.epub'))!;
  assert.ok(doc, 'the document row');
  assert.deepEqual([...doc.querySelectorAll('mark')].map((m) => m.textContent), ['castaña']);
  assert.match(text(doc), /documento/);
  const all = rows().find((r) => r.classList.contains('all'))!;
  assert.equal(text(all), 'Buscar «castaña» en todo, con filtros');
  await act(async () => { (doc as HTMLElement).click(); });
  assert.deepEqual(openFile.value, { path: 'libros/cuentos.epub', to: 'project:p1' });
  assert.equal(location.hash, '#/project/p1/files');
  assert.equal(paletteOpen.value, false);
  // Again, and the «Buscar en todo» row: Buscar with the word.
  await open();
  await typeIn('castaña');
  await act(async () => { (rows().find((r) => r.classList.contains('all')) as HTMLElement).click(); });
  assert.equal(location.hash, '#/search/casta%C3%B1a');
  await shut();
});

test('the selection stays on its row when the documents arrive later', async () => {
  appState.value = withModules(built);
  server.routes['GET /api/search'] = { hits: [], indexing: false };
  const slow = later<unknown>();
  server.routes['GET /api/search/documents'] = () => slow.promise;
  location.hash = '#/your-turn';
  await open();
  await typeIn('castaña');
  const input = box.querySelector('.palette-input') as HTMLInputElement;
  const down = () => act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); });
  for (let i = 0; i < rows().length; i++) await down();
  assert.ok(box.querySelector('.palette-row.on')!.classList.contains('all'), 'on «Buscar en todo»');
  slow.resolve([hit]);
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  assert.ok(text(box).includes('cuentos.epub'), 'the documents came');
  assert.ok(box.querySelector('.palette-row.on')!.classList.contains('all'), 'still on «Buscar en todo»');
  await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  assert.equal(location.hash, '#/search/casta%C3%B1a');
  await shut();
});

test('typing fast asks the documents once; one letter asks nothing and offers no «Buscar en todo»', async () => {
  appState.value = withModules(built);
  server.calls.length = 0;
  await open();
  await typeIn('c', 0);
  assert.equal(rows().some((r) => r.classList.contains('all')), false);
  // Keys with no pause between them (no real time passes): only the last one is asked.
  for (const q of ['ca', 'cas', 'cast']) await key(q);
  await typeIn('cast', 320);
  const asked = server.to('GET /api/search/documents');
  assert.deepEqual(asked.map((c) => c.query.get('q')), ['cast'], 'only after the pause');
  await shut();
});

test('Documental off: no ask and no group; failing or slow: no group, the rest as it was', async () => {
  appState.value = withModules(built.filter((id) => id !== 'documents'));
  server.calls.length = 0;
  await open();
  await typeIn('castaña');
  assert.equal(server.to('GET /api/search/documents').length, 0);
  assert.ok(!text(box).includes('En los documentos'));
  assert.ok(rows().some((r) => r.classList.contains('all')), '«Buscar en todo» still there');
  await shut();

  appState.value = withModules(built);
  server.routes['GET /api/search/documents'] = () => failure(503, 'unavailable');
  await open();
  await typeIn('castaña');
  assert.ok(!text(box).includes('En los documentos'));
  assert.ok(rows().some((r) => r.classList.contains('all')));
  await shut();

  // One that never answers: the other groups are drawn meanwhile.
  const never = later<unknown>();
  server.routes['GET /api/search/documents'] = () => never.promise;
  server.routes['GET /api/search'] = { hits: [{ sessionId: 's1', kind: 'battuta', status: 'open', role: 'user', name: 'otoño', snippet: 'una \u0002castaña\u0003 asada', at: Date.now(), projectPath: '/w/cuentos', hits: 1 }], indexing: false };
  await open();
  await typeIn('castaña');
  assert.ok(text(box).includes('En las conversaciones'), 'the conversations do not wait for the documents');
  assert.ok(!text(box).includes('En los documentos'));
  await shut();

  // Found for one text, then another that does not answer: the first one's documents go at once.
  server.routes['GET /api/search/documents'] = [hit];
  await open();
  await typeIn('castaña');
  assert.ok(text(box).includes('cuentos.epub'));
  server.routes['GET /api/search/documents'] = () => never.promise;
  await typeIn('pera', 0);
  assert.ok(!text(box).includes('cuentos.epub'), 'no documents of an older text');
  await shut();
});

test('«en marcha», the old name, still finds Sesiones', async () => {
  appState.value = withModules(built);
  server.routes['GET /api/search/documents'] = { hits: [], truncated: false };
  await open();
  await typeIn('en marcha', 0);
  const go = rows().find((r) => text(r).includes('Ir a Sesiones'));
  assert.ok(go, 'the destination, by its old name');
  await shut();
});

test('«Ir a Todas las sesiones» opens its page, not Sesiones', async () => {
  appState.value = withModules(built);
  server.routes['GET /api/search/documents'] = { hits: [], truncated: false };
  await open();
  await typeIn('todas las ses', 0);
  const all = rows().find((r) => text(r) === 'Ir a Todas las sesiones');
  assert.ok(all, 'found by its name');
  await act(async () => { (all as HTMLElement).click(); });
  assert.equal(location.hash, '#/sessions/all');
});

test('Tareas is a destination of the palette, and only with its module on', async () => {
  appState.value = withModules(built);
  await open();
  const tasks = rows().find((r) => text(r) === 'Ir a Tareas');
  assert.ok(tasks, 'with Tareas on, the destination');
  await act(async () => { (tasks as HTMLElement).click(); });
  assert.equal(location.hash, '#/tasks', 'it opens Tareas');
  assert.equal(paletteOpen.value, false, 'and closes the palette');
  await shut();

  appState.value = withModules(built.filter((id) => id !== 'tasks'));
  await open();
  assert.equal(rows().some((r) => text(r) === 'Ir a Tareas'), false, 'with Tareas off, not offered');
  await shut();
});

test('Correo is a destination of the palette, and only with its module on', async () => {
  appState.value = withModules(built);
  await open();
  const mail = rows().find((r) => text(r) === 'Ir a Correo');
  assert.ok(mail, 'with Correo on, the destination');
  await act(async () => { (mail as HTMLElement).click(); });
  assert.equal(location.hash, '#/mail', 'it opens Correo');
  assert.equal(paletteOpen.value, false, 'and closes the palette');
  await shut();

  appState.value = withModules(built.filter((id) => id !== 'mail'));
  await open();
  assert.equal(rows().some((r) => text(r) === 'Ir a Correo'), false, 'with Correo off, not offered');
  await shut();
});
