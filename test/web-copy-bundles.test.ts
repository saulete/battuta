import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { CopyBundle } from '../src/shared/api.ts';

/**
 * The viewer of a document's copy shows the pieces kept with it (spec 6): a Markdown copy's pictures
 * and an HTML copy's pictures and style sheets, read from the copy's own pieces, never from the
 * project; and says, with why, every piece it could not keep: never a gap without a word. Drawn in
 * jsdom against a fake server; made-up files.
 */
const file = (path: string, text: string) => ({ path, text, binary: false, tooBig: false, size: text.length, etag: 'e1', preview: null, openable: false, sniffed: null, wrongType: false, encoding: 'utf-8', damaged: false });
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'POST /api/panel/deliverable/mi/fs/meta': { gone: [] } });
const { appState, openFile } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { FilesPanel } = await import('../web/src/panels/FilesPanel.tsx');
appState.value = stateOf({ lang: 'es' });
URL.createObjectURL = () => 'blob:http://127.0.0.1/1';
URL.revokeObjectURL = () => {};

const box = document.createElement('div');
document.body.append(box);
async function flush() { for (let i = 0; i < 8; i++) await act(async () => { await settle(); }); }
async function draw(name: string, text: string, bundle: CopyBundle | null) {
  server.routes['GET /api/panel/deliverable/mi/fs/file'] = file(name, text);
  server.routes['GET /api/deliverables/bundle'] = { bundle };
  await act(async () => { render(h(FilesPanel, { kind: 'deliverable', id: 'mi', single: { name }, writable: false, roReason: null, bundleOf: 'r1' }), box); });
  await act(async () => { openFile.value = { path: name, to: 'deliverable:mi' }; });
  await flush();
}
afterEach(async () => {
  await act(async () => { render(null, box); });
  server.calls.length = 0;
  for (const k of Object.keys(server.routes)) if (k.includes('/api/deliverables/') || k.includes('/fs/')) delete server.routes[k];
});
const LIMITS = { items: 30, item: 10 * 1024 * 1024, total: 50 * 1024 * 1024 };
const notice = () => box.querySelector('.copy-pieces')?.textContent ?? '';

test('a Markdown copy: its picture is read from the copy\'s pieces, never from the project; the one it could not keep is said', async () => {
  server.routes['GET /api/deliverables/asset'] = () => new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', { headers: { 'content-type': 'image/svg+xml' } });
  await draw('2026-11-22 sondeos.md', '# Sondeos\n\n![Media](graficos/media.svg)\n\n![Fuera](../../fuera.png)\n', { items: ['graficos/media.svg'], missing: [{ ref: '../../fuera.png', type: 'image', why: 'outside' }], limits: LIMITS });
  const asked = server.to('GET /api/deliverables/asset').map((c) => [c.query.get('id'), c.query.get('src')]);
  assert.ok(asked.some(([i, s]) => i === 'r1' && s === 'graficos/media.svg'), JSON.stringify(asked));
  assert.equal(server.calls.filter((c) => c.path.endsWith('/fs/view')).length, 0, 'never from the folder of copies by its path');
  assert.ok(box.querySelector('article.doc img[src]'));
  assert.match(notice(), /Falta 1 imagen/);
  assert.match(notice(), /\.\.\/\.\.\/fuera\.png/);
  assert.match(notice(), /fuera de la sesión y de su proyecto/);
});

test('an HTML copy: its pictures and style sheets go inside the page; its scripts never', async () => {
  server.routes['GET /api/deliverables/asset'] = (c: { query: URLSearchParams }) => (c.query.get('src') === 'css/estilo.css'
    ? new Response('body { color: navy }', { headers: { 'content-type': 'text/css' } })
    : new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'content-type': 'image/png' } }));
  await draw('2026-11-22 index.html', '<html><head><link rel="stylesheet" href="css/estilo.css"><script src="app.js"></script></head><body><img src="logo.png"></body></html>', { items: ['css/estilo.css', 'logo.png'], missing: [], limits: LIMITS });
  const frame = box.querySelector('iframe.page-view') as HTMLIFrameElement | null;
  const doc = frame?.getAttribute('srcdoc') ?? '';
  assert.match(doc, /<style[^>]*>body \{ color: navy \}<\/style>/);
  assert.match(doc, /<img src="data:image\/png;base64,/);
  assert.doesNotMatch(doc, /stylesheet/);
  assert.equal(notice(), '', 'nothing missing, nothing said');
});

test('a copy from before pieces were kept: what it names is said missing, never a gap without a word', async () => {
  await draw('2026-11-13 informe.md', '![Gráfica](graficos/a.svg)\n\n![Otra](graficos/b.svg)', null);
  assert.match(notice(), /Faltan 2 imágenes/);
  assert.match(notice(), /de antes de que Battuta guardara/);
});

test('downloading a document\'s copy is the document alone: the viewer says its pictures do not go inside', async () => {
  server.routes['GET /api/deliverables/asset'] = () => new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', { headers: { 'content-type': 'image/svg+xml' } });
  await draw('2026-11-22 sondeos.md', '![Media](graficos/media.svg)\n\n![Evolución](graficos/evolucion.svg)', { items: ['graficos/media.svg', 'graficos/evolucion.svg'], missing: [], limits: LIMITS });
  assert.match(box.querySelector('.copy-download-note')?.textContent ?? '', /Al descargar va solo el entregable: sus 2 piezas no van dentro/);
  assert.equal(notice(), '', 'nothing missing');
});

test('the words use the limits the copy was kept within, as configured; a way not followed and an unreadable index are said', async () => {
  await draw('2026-11-22 a.md', '![g](g.svg) ![s](s.png)', { items: [], missing: [{ ref: 'g.svg', type: 'image', why: 'too-big' }, { ref: 's.png', type: 'image', why: 'not-followed' }], limits: { items: 5, item: 2 * 1024 * 1024, total: 8 * 1024 * 1024 } });
  assert.match(notice(), /Faltan 2 imágenes/);
  assert.match(notice(), /pesaba más de 2 MB/);
  assert.match(notice(), /no sigue esta forma de enlazar/);
  await act(async () => { render(null, box); });
  await draw('2026-11-22 b.md', '![g](g.svg)', { items: [], missing: [], limits: LIMITS, unreadable: true });
  assert.match(notice(), /No se pudo leer el índice de las piezas/);
  assert.doesNotMatch(notice(), /de antes/);
});

test('one piece is said in the singular; a document read only in part says so', async () => {
  server.routes['GET /api/deliverables/asset'] = () => new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', { headers: { 'content-type': 'image/svg+xml' } });
  await draw('2026-11-22 uno.md', '![Media](graficos/media.svg)', { items: ['graficos/media.svg'], missing: [{ ref: '…', type: null, why: 'too-long' }], limits: LIMITS });
  assert.match(box.querySelector('.copy-download-note')?.textContent ?? '', /Al descargar va solo el entregable: su pieza no va dentro/);
  assert.match(notice(), /demasiado largo o enrevesado/);
});
