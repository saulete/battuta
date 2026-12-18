import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { DeliverableRow, ProjectView } from '../src/shared/api.ts';

/**
 * Entregables in the redesigned shell (spec 9.1 and 9.2): a filterable list as wide as the inbox and the shared
 * `DeliverableReader` in the wide column. A row opens the document in place, with its kept copy,
 * versions, download, reveal, «Pedir un cambio» and remove. Made-up data only.
 */
mock.timers.enable({ apis: ['setInterval'] });
const row = (over: Partial<DeliverableRow> = {}): DeliverableRow => ({
  id: 'd1', marked: true, path: '/w/informes/.battuta-tmp/informe.pdf', rel: '.battuta-tmp/informe.pdf', kind: 'pdf', at: Date.now(), caption: 'El informe',
  origin: 'session', sessionId: null, sessionName: null, handedOut: null, routineId: null, routineName: null,
  projectPath: '/w/informes', exists: false, kept: true, notKept: null, state: null,
  open: { kind: 'deliverable', id: 'informes', path: '2026-11-13 informe.pdf' }, ...over,
});
let rows: DeliverableRow[] = [row()];
/** «Superados»: what the server lists with `superseded=1`, and how many there are. */
let superseded: DeliverableRow[] = [];
const fileReply = (c: { query: URLSearchParams }) => {
  const path = c.query.get('path') ?? '2026-11-13 informe.pdf';
  if (path.endsWith('.pdf')) {
    return { path, text: null, binary: true, tooBig: false, size: 8, etag: 'e1', preview: 'pdf', openable: true, sniffed: null, wrongType: false, encoding: 'utf-8', damaged: false };
  }
  return {
    path,
    text: path.includes('borrador') ? '# Borrador\n\nTexto.' : '# Informe Q4\n\nResultados **favorables**.',
    binary: false,
    tooBig: false,
    size: 42,
    etag: 'e2',
    preview: null,
    openable: false,
    sniffed: null,
    wrongType: false,
    encoding: 'utf-8',
    damaged: false,
  };
};
const defaultRoutes = {
  ...EMPTY_STATE_ROUTES,
  'GET /api/deliverables': (c: { query: URLSearchParams }) => (c.query.get('superseded') === '1'
    ? { delivered: superseded, deliveredTotal: superseded.length, suggested: [], projects: ['/w/informes'] }
    : { delivered: rows, deliveredTotal: rows.length, suggested: [], projects: ['/w/informes'], supersededTotal: superseded.length }),
  'POST /api/deliverables/recover': () => new Response(null, { status: 204 }),
  'POST /api/deliverables/state': { before: [] },
  'POST /api/deliverables/change': { queued: false, created: false },
  'GET /api/panel/deliverable/informes/fs/file': fileReply,
  'GET /api/panel/deliverable/informes/fs/raw': () => new Response(new TextEncoder().encode('%PDF-1.4'), { headers: { 'content-type': 'application/pdf' } }),
  'GET /api/panel/deliverable/informes/fs/view': () => new Response(new TextEncoder().encode('%PDF-1.4'), { headers: { 'content-type': 'application/pdf' } }),
  'POST /api/panel/deliverable/informes/fs/meta': { gone: [] },
  'POST /api/deliverables/reveal': undefined,
};
const server = fakeServer(defaultRoutes);
const { appState } = await import('../web/src/store.ts');
const { projects, sessions, sessionsLoaded } = await import('../web/src/sessions.ts');
const { toast } = await import('../web/src/toast.ts');
const { DeliverablesScreen } = await import('../web/src/screens/DeliverablesScreen.tsx');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');

URL.createObjectURL = () => 'blob:http://127.0.0.1/1';
URL.revokeObjectURL = () => {};
const saved: string[] = [];
HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
  saved.push(this.download);
};

const box = document.createElement('div');
document.body.append(box);
const project: ProjectView = {
  id: 'p1',
  path: '/w/informes',
  name: 'informes',
  exists: true,
  hidden: false,
  starred: false,
  worktrees: [],
  transcripts: 1,
  lastActivity: Date.now(),
};

async function flush() { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); }
async function waitFor(selector: string) {
  const end = Date.now() + 3000;
  do { await flush(); } while (!box.querySelector(selector) && Date.now() < end);
}
async function settled() { await act(async () => { await new Promise((r) => setTimeout(r, 350)); }); await flush(); }

async function show(capabilities: { openLocal: boolean; server?: boolean; platform?: string } = { openLocal: false }) {
  // The filters live in the address: each screen starts without any.
  location.hash = '#/deliverables';
  await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
  appState.value = stateOf({ lang: 'es', capabilities });
  projects.value = [project];
  sessionsLoaded.value = true;
  sessions.value = [];
  await act(async () => { render(null, box); });
  await act(async () => { render(h(DeliverablesScreen, {}), box); });
  await waitFor('.bt-deliv-screen .ds-md-list .ds-row');
  // Entering opens nothing; the first row, opened by hand, as a person does.
  assert.equal(box.querySelector('.bt-deliv-reader.bt-reader'), null, 'nothing open on entering');
  await act(async () => { box.querySelector<HTMLButtonElement>('.bt-deliv-screen .ds-md-list .ds-row')!.click(); });
  await waitFor('.bt-deliv-reader.bt-reader');
}

const listRows = () => [...box.querySelectorAll<HTMLButtonElement>('.bt-deliv-screen .ds-md-list .ds-row')];
async function pickRow(i: number) {
  await act(async () => { listRows()[i]!.click(); });
  await flush();
}
/** A button by its words, or by its name when it is only an icon («Descargar», «Abrir el original»). */
const named = (b: HTMLButtonElement, label: string) => text(b) === label || b.getAttribute('aria-label') === label;
const readerButton = (label: string) =>
  [...box.querySelectorAll<HTMLButtonElement>('.bt-deliv-reader button')].find((b) => named(b, label));
/** «Mostrar en el Finder», «Separar», «Versiones» and «Borrar» live behind «Más acciones». */
async function readerMenu(label: string): Promise<HTMLButtonElement | undefined> {
  const more = box.querySelector<HTMLElement>('.bt-deliv-reader .ds-action-trigger');
  if (!more) return undefined;
  await act(async () => { more.click(); });
  await flush();
  return [...box.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => text(b) === label);
}
/** A type in «Filtros» (it goes to the address, and the list reads again from it). */
async function pickKind(label: string) {
  if (!box.querySelector('.ds-filter-pop')) await act(async () => { box.querySelector<HTMLButtonElement>('.ds-filter-trigger')!.click(); });
  const radio = [...box.querySelectorAll<HTMLInputElement>('.ds-filter-pop input[type="radio"]')].find((i) => text(i.closest('label')) === label)!;
  await act(async () => { radio.click(); });
  await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
  await settled();
}
afterEach(async () => {
  await act(async () => { render(null, box); });
  toast.value = null;
  rows = [row()];
  superseded = [];
  saved.length = 0;
  server.calls.length = 0;
  server.routes = { ...defaultRoutes };
  location.hash = '#/deliverables';
});

test('a row whose original is gone still opens its kept copy in the reader, and «Descargar» saves it with its own name', async () => {
  await show();
  assert.equal(box.querySelector('.bt-deliv-reader .bt-reader-problem'), null, 'no «Ya no está»: there is a copy');
  assert.match(text(box.querySelector('.bt-deliv-reader .copy-gone')), /El original ya no está: esta es la copia que guardó Battuta/);
  await act(async () => { readerButton('Descargar')!.click(); });
  await flush();
  assert.equal(server.to('GET /api/panel/deliverable/informes/fs/raw').at(-1)?.query.get('path'), '2026-11-13 informe.pdf');
  assert.deepEqual(saved, ['informe.pdf'], 'saved with the name the session gave it');
});

test('a row shown without a copy says why, in the list', async () => {
  rows = [row({ id: 'd2', rel: '.env', path: '/w/informes/.env', kind: 'file', exists: true, kept: false, notKept: 'secret', open: { kind: 'project', id: 'p1', path: '.env' } }),
    row({ id: 'd3', rel: 'video.mp4', path: '/w/informes/video.mp4', kind: 'file', exists: true, kept: false, notKept: 'too-big', open: { kind: 'project', id: 'p1', path: 'video.mp4' } })];
  await show();
  const tags = [...box.querySelectorAll('.bt-deliv-screen .ds-md-list .ds-badge')].map((x) => text(x));
  assert.deepEqual(tags, ['No guardado: parece un secreto', 'No guardado: demasiado grande']);
});

test('what is new and what was set aside carry a quiet mark in words; opening a row ends «Nuevo»', async () => {
  rows = [
    row({ id: 'n1', state: 'new' }),
    row({ id: 'g1', rel: 'b.pdf', state: 'glimpsed', open: { kind: 'deliverable', id: 'informes', path: '2026-11-13 b.pdf' } }),
    row({ id: 'l1', rel: 'c.pdf', state: 'later', open: { kind: 'deliverable', id: 'informes', path: '2026-11-13 c.pdf' } }),
    row({ id: 's1', rel: 'd.pdf', state: null, open: { kind: 'deliverable', id: 'informes', path: '2026-11-13 d.pdf' } }),
  ];
  await show();
  const marks = listRows().map((c) => {
    const badge = c.querySelector('.ds-row-head .ds-badge');
    return badge ? text(badge) : null;
  });
  assert.deepEqual(marks, ['Nuevo', 'Nuevo', 'Para luego', null], 'seen in its chat is still new here');
  server.calls.length = 0;
  await pickRow(1);
  assert.deepEqual(server.to('POST /api/deliverables/state').map((c) => c.body), [{ ids: ['g1'], action: 'opened' }]);
  server.calls.length = 0;
  await pickRow(0);
  assert.deepEqual(server.to('POST /api/deliverables/state').map((c) => c.body), [{ ids: ['n1'], action: 'opened' }]);
  server.calls.length = 0;
  await pickRow(3);
  await pickRow(2);
  assert.deepEqual(server.to('POST /api/deliverables/state'), [], 'seen already, or set aside: opening moves nothing');
});

test('by type: «Documentos» and «Imágenes» are asked to the server', async () => {
  await show();
  await pickKind('Imágenes');
  const group = [...box.querySelectorAll('.ds-filter-pop fieldset')].find((f) => text(f.querySelector('legend')) === 'Tipo');
  assert.ok(group, 'a group of its own, named for screen readers');
  assert.equal(server.to('GET /api/deliverables').at(-1)?.query.get('kind'), 'image');
  await pickKind('Documentos');
  assert.equal(server.to('GET /api/deliverables').at(-1)?.query.get('kind'), 'document');
  await pickKind('Todo');
});

test('«Mostrar en el Finder» only on Battuta\'s own machine: on a Mac it says Finder, on Windows Explorador; never from another machine or on a server', async () => {
  await show({ openLocal: true, server: false, platform: 'darwin' });
  assert.ok(await readerMenu('Mostrar en el Finder'));
  await act(async () => { (await readerMenu('Mostrar en el Finder'))!.click(); });
  await flush();
  assert.deepEqual(server.to('POST /api/deliverables/reveal').map((c) => c.body), [{ id: 'd1' }]);

  await show({ openLocal: true, server: false, platform: 'win32' });
  assert.ok(await readerMenu('Mostrar en el Explorador'));
  // On Linux, its own words: the folder, not another system's file manager.
  await show({ openLocal: true, server: false, platform: 'linux' });
  assert.ok(await readerMenu('Mostrar en la carpeta'));

  await show({ openLocal: false, server: false, platform: 'darwin' });
  assert.equal(await readerMenu('Mostrar en el Finder'), undefined, 'from another machine');
  await show({ openLocal: true, server: true, platform: 'linux' });
  assert.equal(box.querySelector('.dl-reveal'), null, 'in the container or behind a public address');
  // Nothing to show: neither the copy nor the original.
  rows = [row({ kept: false, exists: false, open: null })];
  await show({ openLocal: true, server: false, platform: 'darwin' });
  assert.equal(await readerMenu('Mostrar en el Finder'), undefined);
});

test('on the phone the section opens on the document named by the address', async () => {
  await show();
  location.hash = '#/deliverables?doc=d1';
  await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
  await waitFor('.bt-deliv-reader.bt-reader');
  assert.equal(box.querySelector('.bt-deliv-screen.ds-md')?.getAttribute('data-pane'), 'detail');
});

test('Estado says what the kept copies take, and «at least» when the disk was too slow to count it all', async () => {
  const { deliverablesStatus } = await import('../web/src/screens/Status.tsx');
  appState.value = stateOf({ lang: 'es' });
  assert.equal(deliverablesStatus({ bytes: 2 * 1024 * 1024, complete: true }).detail, '2 MB en la carpeta de datos');
  assert.equal(deliverablesStatus({ bytes: 2 * 1024 * 1024, complete: false }).detail, 'Al menos 2 MB en la carpeta de datos');
});

test('one document: its earlier versions fold in the reader, each opens its own copy; «Borrar» takes them all and says so', async () => {
  server.routes['POST /api/deliverables/remove'] = { trashId: 't1', trashIds: ['t1'] };
  const earlier = (id: string, at: number, caption: string, sameContent: boolean, day: string) =>
    row({ id, at, caption, sameContent, open: { kind: 'deliverable', id: 'informes', path: `2026-11-${day} informe.pdf` } });
  rows = [row({ versions: [earlier('v2', Date.now() - 86_400_000, 'Primera', true, '12'), earlier('v3', Date.now() - 2 * 86_400_000, 'Borrador', false, '11')] })];
  await show();
  assert.equal(server.to('GET /api/deliverables').at(-1)?.query.get('group'), '1', 'the screen asks for one row per document');
  assert.equal(box.querySelector('.bt-deliv-reader .dl-versions-list'), null, 'folded away behind «Más acciones»');
  await act(async () => { (await readerMenu('Versiones (3)'))!.click(); });
  await flush();
  const toggle = box.querySelector('.bt-deliv-reader button.dl-versions-toggle') as HTMLButtonElement;
  assert.equal(toggle.textContent?.trim(), 'Versiones (3)');
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  const list = box.querySelector('.bt-deliv-reader .dl-versions-list') as HTMLElement;
  assert.equal(list.hidden, false);
  const items = [...list.querySelectorAll<HTMLButtonElement>('.dl-version-open')];
  assert.equal(items.length, 3, 'the latest and the two before');
  // The hour has one digit before 10:00 («ayer 0:05»), so the check must not ask for two.
  for (const item of items) assert.match(text(item), /\d{1,2}:\d{2}/, 'each with its date');
  await act(async () => { items[2]!.click(); });
  await flush();
  assert.equal(server.to('GET /api/panel/deliverable/informes/fs/file').at(-1)?.query.get('path'), '2026-11-11 informe.pdf', 'its own copy');
  await act(async () => { readerButton('Descargar')!.click(); });
  await flush();
  assert.equal(server.to('GET /api/panel/deliverable/informes/fs/raw').at(-1)?.query.get('path'), '2026-11-11 informe.pdf', 'downloaded from the picked version');
  // «Borrar»: the whole document, every version, said so after.
  await act(async () => { (await readerMenu('Borrar'))!.click(); });
  await flush();
  assert.deepEqual(server.to('POST /api/deliverables/remove').at(-1)?.body, { id: 'd1', whole: true });
  assert.match(toast.value?.text ?? '', /^informe\.pdf y sus 3 versiones, a la papelera/);
  toast.value = null;
});

test('an automatic version says when and who changed it, in the reader and under its versions', async () => {
  const { updatedLine } = await import('../web/src/deliverables.ts');
  const { t: tr } = await import('../web/src/store.ts');
  const say = tr.value;
  assert.equal(updatedLine(row(), say, 'hoy'), null, 'a version a session showed says nothing');
  assert.equal(updatedLine(row({ auto: true, updatedBy: { kind: 'session', name: 'uno', same: true } }), say, 'hoy'), 'Actualizado el hoy');
  assert.equal(updatedLine(row({ auto: true, updatedBy: { kind: 'session', name: 'dos', same: false } }), say, 'hoy'), 'Actualizado el hoy por la sesión dos');
  assert.equal(updatedLine(row({ auto: true, updatedBy: { kind: 'outside' } }), say, 'hoy'), 'Actualizado el hoy, fuera de tus sesiones');
  rows = [row({ auto: true, updatedBy: { kind: 'outside' }, downloadName: '2026-11-11 informe.pdf', versions: [row({ id: 'v2', auto: true, updatedBy: { kind: 'outside' } })] })];
  await show();
  assert.match(text(box.querySelector('.bt-reader-meta')), /fuera de tus sesiones/);
  await act(async () => { (await readerMenu('Versiones (2)'))!.click(); });
  await flush();
  assert.equal(text(box.querySelector('.bt-deliv-reader .dl-version .dl-auto')), 'Automática');
});

test('an earlier version without a copy never opens what the file is today; its own state is shown', async () => {
  rows = [row({ versions: [
    row({ id: 'v2', caption: 'Sin copia', kept: false, exists: true, open: { kind: 'project', id: 'p1', path: '.battuta-tmp/informe.pdf' } }),
    row({ id: 'v3', caption: 'Apartada', state: 'later', open: { kind: 'deliverable', id: 'informes', path: '2026-11-10 informe.pdf' } }),
  ] })];
  await show();
  await act(async () => { (await readerMenu('Versiones (3)'))!.click(); });
  await flush();
  const [, noCopy, later] = [...box.querySelectorAll('.bt-deliv-reader .dl-version')];
  assert.equal(noCopy!.querySelector<HTMLButtonElement>('.dl-version-open')!.disabled, true, 'no copy of its own to open');
  assert.equal(text(noCopy!.querySelector('.dl-notkept')), 'Sin copia guardada');
  // The one set aside still opens its own copy, never today's file.
  await act(async () => { later!.querySelector<HTMLButtonElement>('.dl-version-open')!.click(); });
  await flush();
  assert.equal(server.to('GET /api/panel/deliverable/informes/fs/file').at(-1)?.query.get('path'), '2026-11-10 informe.pdf');
});

test('the versions list, folded, is not drawn: its own display never wins over hidden', async () => {
  const css = await readFile('web/styles/routines.css', 'utf8');
  assert.match(css, /\.dl-versions-list\[hidden\]\s*\{\s*display:\s*none;?\s*\}/);
});

test('«El original ha cambiado» in the reader: said as a live status, «Actualizar» keeps a new version and says so', async () => {
  server.routes['POST /api/deliverables/refresh'] = { kept: 'saved', id: 'd9' };
  rows = [row({ changed: true, canRefresh: true })];
  await show();
  const notice = box.querySelector('.bt-deliv-reader .dl-changed')!;
  assert.equal(notice.getAttribute('role'), 'status', 'one reader, one announcement');
  assert.match(text(notice), /El original ha cambiado desde que se guardó esta copia\./);
  const update = notice.querySelector('button') as HTMLButtonElement;
  assert.equal(text(update), 'Actualizar');
  assert.match(update.getAttribute('aria-label') ?? '', /^Guardar una versión nueva de informe\.pdf desde el original; la de ahora se queda/);
  await act(async () => { update.click(); });
  await flush();
  assert.deepEqual(server.to('POST /api/deliverables/refresh').map((c) => c.body), [{ id: 'd1' }]);
  assert.equal(toast.value?.text, 'Guardada una versión nueva de informe.pdf');
  toast.value = null;
});

test('«Actualizar» that finds the same content says it was up to date; an original no longer a regular file offers no button', async () => {
  server.routes['POST /api/deliverables/refresh'] = { kept: 'same', id: 'd1' };
  rows = [row({ changed: true, canRefresh: true }), row({ id: 'd2', rel: 'otro.pdf', changed: true, open: { kind: 'deliverable', id: 'informes', path: '2026-11-13 otro.pdf' } })];
  await show();
  await pickRow(1);
  assert.equal(box.querySelector('.bt-deliv-reader .dl-changed button'), null, 'said, but nothing to copy');
  await pickRow(0);
  await act(async () => { (box.querySelector('.bt-deliv-reader .dl-changed button') as HTMLButtonElement).click(); });
  await flush();
  assert.equal(toast.value?.text, 'informe.pdf ya estaba al día');
  toast.value = null;
});

test('«Actualizar» refused: each reason in words, never a raw code; out of date reads the list again', async () => {
  rows = [row({ changed: true, canRefresh: true })];
  await show();
  const said: Record<string, string> = {
    stale: 'informe.pdf tiene una versión más reciente: la lista se ha puesto al día',
    off: 'No se pudo actualizar informe.pdf: el módulo Entregables está apagado',
    'disk-full': 'No se pudo actualizar informe.pdf: no queda sitio en el disco; no se guardó nada',
    empty: 'No se guardó: el original de informe.pdf está vacío',
    gone: 'No se pudo actualizar informe.pdf: su proyecto ya no está entre los tuyos en Battuta',
    outside: 'No se pudo actualizar informe.pdf: el original ya no se puede leer donde estaba',
    moved: 'No se pudo actualizar informe.pdf: el original ya no se puede leer donde estaba',
  };
  for (const [code, text] of Object.entries(said)) {
    server.routes['POST /api/deliverables/refresh'] = () => new Response(JSON.stringify({ error: code }), { status: 409, headers: { 'content-type': 'application/json' } });
    const reads = server.to('GET /api/deliverables').length;
    await act(async () => { (box.querySelector('.bt-deliv-reader .dl-changed button') as HTMLButtonElement).click(); });
    await settled();
    assert.equal(toast.value?.text, text, code);
    if (code === 'stale') {
      const end = Date.now() + 3000;
      while (server.to('GET /api/deliverables').length <= reads && Date.now() < end) await settled();
      assert.ok(server.to('GET /api/deliverables').length > reads, 'read again');
    }
    toast.value = null;
  }
});

test('«Superados»: folded at the end with its count, read when opened, each with «Recuperar»', async () => {
  superseded = [row({ id: 's1', rel: 'docs/analisis.md', path: '/w/informes/docs/analisis.md', supersededBy: '/w/informes/docs/decision.md' })];
  await show();
  const toggle = box.querySelector('.bt-deliv-superseded.dl-superseded button.dl-versions-toggle') as HTMLButtonElement;
  assert.equal(toggle.textContent?.trim(), 'Superados · 1');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(server.to('GET /api/deliverables').filter((c) => c.query.get('superseded') === '1').length, 0, 'not read until opened');
  await act(async () => { toggle.click(); });
  await flush();
  assert.match(text(box.querySelector('.dl-superseded .dl-version')), /analisis\.md · Sustituido por decision\.md/);
  const recover = [...box.querySelectorAll<HTMLButtonElement>('.dl-superseded button')].find((b) => text(b) === 'Recuperar')!;
  assert.equal(recover.getAttribute('aria-label'), 'Recuperar analisis.md: vuelve a la lista de Entregables');
  await act(async () => { recover.click(); });
  await flush();
  assert.deepEqual(server.to('POST /api/deliverables/recover').at(-1)?.body, { id: 's1' });
  assert.equal(toast.value?.text, 'analisis.md ha vuelto a Entregables');
  toast.value = null;
});

test('«Superados» growing says so: a document that just left the list is never lost from sight', async () => {
  const { deliverablesTick } = await import('../web/src/deliverables.ts');
  superseded = [row({ id: 's1', rel: 'a.md' })];
  await show();
  toast.value = null;
  superseded = [row({ id: 's1', rel: 'a.md' }), row({ id: 's2', rel: 'b.md' })];
  await act(async () => { deliverablesTick.value++; });
  await settled();
  assert.equal(toast.peek()?.text, '«Superados» ha cambiado: ahora tiene 2');
  toast.value = null;
  // Another filter is another count, not news, also when it has more.
  superseded = [row({ id: 's1', rel: 'a.md' }), row({ id: 's2', rel: 'b.md' }), row({ id: 's3', rel: 'c.md' })];
  await pickKind('Imágenes');
  assert.equal(toast.peek(), null);
});

test('the first document that goes to «Superados» is said too (from none to one)', async () => {
  const { deliverablesTick } = await import('../web/src/deliverables.ts');
  await show();
  assert.equal(box.querySelector('.dl-superseded'), null, 'nothing while there are none');
  toast.value = null;
  superseded = [row({ id: 's1', rel: 'a.md' })];
  await act(async () => { deliverablesTick.value++; });
  await settled();
  assert.equal(toast.peek()?.text, '«Superados» ha cambiado: ahora tiene 1');
  assert.ok(box.querySelector('.bt-deliv-superseded.dl-superseded button.dl-versions-toggle[aria-expanded]'), 'a toggle of its own');
  toast.value = null;
});

test('a document whose file is one of Battuta\'s copies brought back is named as the server says the session named it', async () => {
  const long = 'Informe trimestral de ventas por región y canal.pdf';
  rows = [row({ name: long, rel: '.battuta-tmp/2026-11-16 21.09 informe-trimestral.pdf', path: '/w/informes/.battuta-tmp/2026-11-16 21.09 informe-trimestral.pdf' })];
  await show();
  assert.equal(box.querySelector('.bt-deliv-screen .ds-md-list .ds-row-title')?.textContent, long);
});

test('the reader offers «Abrir el original» while it is there, in its Files; never when it is gone', async () => {
  const { openFile } = await import('../web/src/store.ts');
  rows = [row({ exists: true, original: { kind: 'project', id: 'p1', path: '.battuta-tmp/informe.pdf' } })];
  await show();
  await act(async () => { readerButton('Abrir el original')!.click(); });
  await flush();
  assert.deepEqual(openFile.value && { path: openFile.value.path, to: openFile.value.to }, { path: '.battuta-tmp/informe.pdf', to: 'project:p1' });
  await act(async () => { render(null, box); });
  rows = [row()];
  await show();
  assert.equal(readerButton('Abrir el original'), undefined);
});

test('«Pedir un cambio» that creates a session opens it and leaves the section behind', async () => {
  server.routes['POST /api/deliverables/change'] = { created: true, sessionId: 'new-sess-7' };
  rows = [row({ sessionId: null, sessionName: null })];
  await show();

  await act(async () => { readerButton('Pedir un cambio')!.click(); });
  await flush();
  const input = box.querySelector('.bt-reader-ask-input') as HTMLInputElement;
  await act(async () => {
    input.value = 'Crear nueva versión';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await flush();
  await act(async () => { readerButton('Pedir')!.click(); });
  await flush();

  assert.equal(location.hash, '#/session/new-sess-7?from=deliverables%3Ad1');
});
