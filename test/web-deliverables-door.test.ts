import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { until } from './until.ts';
import type { DeliverableRow, ProjectView } from '../src/shared/api.ts';

/**
 * One door to a deliverable (`openDeliverable`): the chat of the document opens the session's
 * Entregables tab, anywhere else opens the section with the way back in the address, and the module
 * off falls back to the original in Ficheros. Made-up data only.
 */
mock.timers.enable({ apis: ['setInterval'] });

const row = (over: Partial<DeliverableRow> = {}): DeliverableRow => ({
  id: 'd1', marked: true, path: '/w/p/out/informe.md', rel: 'out/informe.md', name: 'informe.md', kind: 'file',
  at: Date.now(), caption: 'El informe', origin: 'session', sessionId: 's1', sessionName: 'La del informe',
  handedOut: null, routineId: null, routineName: null, projectPath: '/w/p', exists: true, kept: true,
  notKept: null, state: null, downloadName: '2026-11-20 informe.md',
  open: { kind: 'deliverable', id: 'p', path: 'aa11bb22informe.md' }, ...over,
});

let rows: DeliverableRow[] = [row()];
let only: DeliverableRow | null = null;
const defaultRoutes = {
  ...EMPTY_STATE_ROUTES,
  'GET /api/deliverables': (c: { query: URLSearchParams }) => {
    const id = c.query.get('id');
    if (id) {
      const found = only && (only.id === id || only.versions?.some((v) => v.id === id)) ? only : null;
      return { delivered: found ? [found] : [], deliveredTotal: found ? 1 : 0, suggested: [], projects: ['/w/p'] };
    }
    if (c.query.get('superseded') === '1') return { delivered: [], deliveredTotal: 0, suggested: [], projects: ['/w/p'], supersededTotal: 0 };
    return { delivered: rows, deliveredTotal: rows.length, suggested: [], projects: ['/w/p'], supersededTotal: 0 };
  },
  'POST /api/deliverables/state': { before: [] },
  'GET /api/panel/deliverable/p/fs/file': (c: { query: URLSearchParams }) => ({
    path: c.query.get('path') ?? 'aa11bb22informe.md',
    text: '# Informe\n\nTexto.', binary: false, tooBig: false, size: 20, etag: 'e1', preview: null,
    openable: false, sniffed: null, wrongType: false, encoding: 'utf-8', damaged: false,
  }),
  'GET /api/panel/project/p1/fs/file': (c: { query: URLSearchParams }) => ({
    path: c.query.get('path') ?? 'out/informe.md',
    text: '# Original\n\nTexto.', binary: false, tooBig: false, size: 20, etag: 'e2', preview: null,
    openable: false, sniffed: null, wrongType: false, encoding: 'utf-8', damaged: false,
  }),
  'GET /api/panel/project/p1/fs/raw': () => new Response(new TextEncoder().encode('# Original'), { headers: { 'content-type': 'text/markdown' } }),
  'POST /api/panel/project/p1/fs/meta': { gone: [] },
  'GET /api/panel/deliverable/p/fs/raw': () => new Response(new TextEncoder().encode('# Informe'), { headers: { 'content-type': 'text/markdown' } }),
  'POST /api/panel/deliverable/p/fs/meta': { gone: [] },
};
const server = fakeServer(defaultRoutes);
const { appState, openFile, routeQuery } = await import('../web/src/store.ts');
const { projects, sessions, sessionsLoaded } = await import('../web/src/sessions.ts');
const { toast } = await import('../web/src/toast.ts');
const { openDeliverable } = await import('../web/src/open-deliverable.ts');
const { openSession } = await import('../web/src/store.ts');
const { DeliverablesScreen } = await import('../web/src/screens/DeliverablesScreen.tsx');
const { DeliverableReader } = await import('../web/src/components/DeliverableReader.tsx');
const { SessionWorkContent } = await import('../web/src/screens/SessionPane.tsx');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');

const box = document.createElement('div');
document.body.append(box);
const project: ProjectView = {
  id: 'p1', path: '/w/p', name: 'p', exists: true, hidden: false, starred: false,
  worktrees: [], transcripts: 1, lastActivity: Date.now(),
};

async function flush() { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); }
async function at(hash: string) {
  location.hash = hash;
  await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
  await flush();
}
async function show(hash = '#/deliverables') {
  await at(hash);
  appState.value = stateOf({ lang: 'es', capabilities: { openLocal: false } });
  projects.value = [project];
  sessionsLoaded.value = true;
  sessions.value = [summaryOf({ id: 's1', name: 'La del informe', projectPath: '/w/p', cwd: '/w/p' })];
  await act(async () => { render(null, box); });
  await act(async () => { render(h(DeliverablesScreen, {}), box); });
  await flush();
}
const back = () => box.querySelector<HTMLAnchorElement>('a.bt-deliv-back');

afterEach(async () => {
  await act(async () => { render(null, box); });
  rows = [row()];
  only = null;
  openFile.value = null;
  toast.value = null;
  server.calls.length = 0;
  server.routes = { ...defaultRoutes };
  location.hash = '#/your-turn';
  appState.value = stateOf({ lang: 'es', capabilities: { openLocal: false } });
});

test('the chat of the same session opens its Entregables tab, keeping the session origin', async () => {
  await at('#/session/s1?from=inbox');
  openDeliverable(row(), { chat: 's1' });
  await flush();
  assert.equal(location.hash, '#/session/s1/document?doc=d1&from=inbox');
  assert.equal(openFile.value, null, 'not a Ficheros page');
});

test('from Te toca the section opens with its way back; from a chat of another session it opens without one', async () => {
  await at('#/your-turn');
  openDeliverable(row(), { origin: { kind: 'inbox' } });
  await flush();
  assert.equal(location.hash, '#/deliverables?doc=d1&from=inbox');

  await at('#/your-turn?project=p1');
  openDeliverable(row(), { origin: { kind: 'inbox', projectId: 'p1' } });
  await show(location.hash);
  assert.equal(location.hash, '#/deliverables?doc=d1&from=inbox%3Ap1');
  assert.equal(back()?.getAttribute('href'), '#/your-turn?project=p1', 'back to the filtered Bandeja');

  await at('#/session/s1');
  openDeliverable(row({ sessionId: 's2', sessionName: 'Otra' }), { chat: 's1' });
  await flush();
  assert.equal(location.hash, '#/deliverables?doc=d1', 'no origin: no «‹ Volver»');
  await show(location.hash);
  assert.equal(back(), null, 'no way back without an origin');
});

test('«‹ Volver» returns to the origin, survives a reload and a change of row, and «atrás» keeps it', async () => {
  rows = [row(), row({ id: 'd2', name: 'notas.md', rel: 'out/notas.md', open: { kind: 'deliverable', id: 'p', path: 'cc33dd44notas.md' } })];
  await at('#/your-turn');
  openDeliverable(row(), { origin: { kind: 'inbox' } });
  await show(location.hash);
  assert.equal(text(back()), '‹ Te toca');
  assert.equal(back()?.getAttribute('href'), '#/your-turn');

  // The rows arrive with the list's own data: wait for the second, not for a fixed number of turns.
  const list = await until(async () => {
    await flush();
    const rows = [...box.querySelectorAll<HTMLButtonElement>('.bt-deliv-screen .ds-md-list .ds-row')];
    return rows.length === 2 ? rows : null;
  }, 'the section’s two rows');
  await act(async () => { list[1]!.click(); });
  await until(async () => { await flush(); return location.hash === '#/deliverables?doc=d2&from=inbox'; }, 'the section on the other row');
  assert.equal(location.hash, '#/deliverables?doc=d2&from=inbox', 'another row keeps the origin');

  await act(async () => { render(null, box); });
  await show('#/deliverables?doc=d2&from=inbox');
  assert.equal(text(back()), '‹ Te toca', 'a reload keeps it');

  history.back();
  await until(async () => { await flush(); return location.hash === '#/your-turn'; }, '«atrás» to Te toca');
  history.forward();
  await until(async () => { await flush(); return location.hash === '#/deliverables?doc=d2&from=inbox'; }, '«adelante» back to the section');
});

test('from a project the way back is the project', async () => {
  await show('#/deliverables?doc=d1&from=project:p1');
  assert.equal(text(back()), '‹ p');
  assert.equal(back()?.getAttribute('href'), '#/project/p1');
});

test('a document of a session that is gone, opened from outside, opens the section', async () => {
  rows = [row({ sessionId: 'gone', sessionName: 'La que ya no está' })];
  await at('#/your-turn');
  openDeliverable(rows[0]!, { origin: { kind: 'inbox' } });
  await show(location.hash);
  await until(async () => { await flush(); return /informe\.md/.test(text(box.querySelector('.bt-reader-title'))); }, 'the document from the section');
  assert.match(text(box.querySelector('.bt-reader-title')), /informe\.md/);
  assert.equal(box.querySelector('button[aria-label="Abrir chat"]'), null, 'no chat to open');
});

test('a row without a kept copy opens the section and the reader shows its original', async () => {
  rows = [row({ kept: false, downloadName: undefined, open: { kind: 'project', id: 'p1', path: 'out/informe.md' } })];
  await at('#/your-turn');
  openDeliverable(rows[0]!, { origin: { kind: 'inbox' } });
  await show(location.hash);
  await until(async () => { await flush(); return !!server.to('GET /api/panel/project/p1/fs/file').length; }, 'the original read in its Files panel');
  // The read is asked for first and drawn when it comes back: waited for, not assumed.
  await until(async () => { await flush(); return /Original/.test(text(box.querySelector('.bt-deliv-reader .doc'))); }, 'the original in the reader');
  assert.match(text(box.querySelector('.bt-deliv-reader .doc')), /Original/);
});

test('a row outside the loaded page is asked by its id, a bounded read', async () => {
  rows = [];
  only = row({ id: 'deep', name: 'hondo.md', rel: 'out/hondo.md' });
  await show('#/deliverables?doc=deep');
  await until(async () => { await flush(); return text(box.querySelector('.bt-reader-title')) === 'hondo.md'; }, 'the row asked by id');
  assert.equal(server.to('GET /api/deliverables').some((c) => c.query.get('id') === 'deep'), true, 'one row, not the whole list');
  assert.equal(server.to('GET /api/deliverables').find((c) => c.query.get('id') === 'deep')?.query.get('group'), '1', 'the section asks for its document');
});

test('a version that only its id finds opens its document, that version selected and its versions', async () => {
  rows = [];
  const old = row({
    id: 'v2', name: 'borrador.md', rel: 'out/informe.md', at: Date.now() - 86_400_000,
    downloadName: '2026-11-19 borrador.md', open: { kind: 'deliverable', id: 'p', path: '11223344borrador.md' },
  });
  only = row({ id: 'informe-doc', versions: [old] });
  await show('#/deliverables?doc=v2');
  await until(async () => { await flush(); return text(box.querySelector('.bt-reader-title')) === 'borrador.md'; }, 'the version selected in its document');
  assert.equal(server.to('GET /api/deliverables').some((c) => c.query.get('id') === 'v2'), true, 'asked by its id');
  assert.equal(
    server.to('GET /api/panel/deliverable/p/fs/file').at(-1)?.query.get('path'),
    '11223344borrador.md',
    'it reads the version, not the document’s newest',
  );
  const more = box.querySelector<HTMLElement>('.bt-deliv-reader .ds-action-trigger');
  await act(async () => { more!.click(); });
  await flush();
  assert.ok([...box.querySelectorAll<HTMLElement>('[role="menuitem"]')].some((b) => text(b) === 'Versiones (2)'), 'the document’s versions are there');
});

test('an older version opens its document with that version selected and the versions list', async () => {
  const old = row({
    id: 'v2', name: 'borrador.md', rel: 'out/borrador.md', at: Date.now() - 86_400_000,
    downloadName: '2026-11-19 borrador.md', open: { kind: 'deliverable', id: 'p', path: '11223344borrador.md' },
  });
  rows = [row({ versions: [old] })];
  await show('#/deliverables?doc=v2&from=inbox');
  await until(async () => { await flush(); return text(box.querySelector('.bt-reader-title')) === 'borrador.md'; }, 'the older version opened');
  assert.equal(text(box.querySelector('.bt-reader-title')), 'borrador.md', 'the version, not the document’s newest');
  const more = box.querySelector<HTMLElement>('.bt-deliv-reader .ds-action-trigger');
  await act(async () => { more!.click(); });
  await flush();
  const versions = [...box.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((b) => text(b) === 'Versiones (2)')!;
  await act(async () => { versions.click(); });
  await flush();
  const items = [...box.querySelectorAll<HTMLButtonElement>('.bt-deliv-reader button.dl-version-open')];
  assert.equal(items.length, 2, 'the latest and the one opened');
  assert.equal(items[1]!.getAttribute('aria-current'), 'true', 'the opened version is marked');
});

test('the reader opens the version it is told', async () => {
  const old = row({ id: 'v2', name: 'borrador.md', rel: 'out/borrador.md', open: { kind: 'deliverable', id: 'p', path: '11223344borrador.md' } });
  await act(async () => { render(h(DeliverableReader, { row: row({ versions: [old] }), initialVersionId: 'v2' }), box); });
  await flush();
  assert.equal(text(box.querySelector('.bt-reader-title')), 'borrador.md');
});

test('the session’s document tab opens the version named by the address inside its document', async () => {
  const old = row({
    id: 'v2', name: 'borrador.md', rel: 'out/borrador.md', at: Date.now() - 86_400_000,
    downloadName: '2026-11-19 borrador.md', open: { kind: 'deliverable', id: 'p', path: '11223344borrador.md' },
  });
  appState.value = stateOf({ lang: 'es', capabilities: { openLocal: false } });
  routeQuery.value = new URLSearchParams('doc=v2');
  const s = summaryOf({ id: 's1', name: 'La del informe', projectPath: '/w/p', cwd: '/w/p' });
  await act(async () => {
    render(h(SessionWorkContent, {
      session: s, activeWork: 'document', deliverables: [row({ versions: [old] })], autoView: null,
      onCloseWork: () => {}, onToggleFullscreen: () => {},
    }), box);
  });
  await flush();
  assert.equal(text(box.querySelector('.bt-reader-title')), 'borrador.md', 'the version named by the address');
});

test('with Entregables off the original opens in Ficheros; without one, the page says so and stays', async () => {
  appState.value = stateOf({ lang: 'es', capabilities: { openLocal: false }, modules: { on: [] } as never });
  await at('#/session/s1');
  const kept = row({ original: { kind: 'session', id: 's1', path: 'out/informe.md' }, exists: true });
  openDeliverable(kept, { chat: 's1' });
  await flush();
  assert.deepEqual(openFile.value && { path: openFile.value.path, to: openFile.value.to }, { path: 'out/informe.md', to: 'session:s1' });
  assert.equal(location.hash, '#/session/s1/files');

  await at('#/session/s1');
  openDeliverable(row({ original: null, exists: false }), { chat: 's1' });
  await flush();
  assert.equal(location.hash, '#/session/s1', 'nothing opens');
  assert.match(toast.value?.text ?? '', /Entregables está apagado/);
});

test('go keeps the origin of the same session with params, drops it for another, and obeys an explicit one', async () => {
  await at('#/session/s1?from=inbox');
  openSession('s1', { tab: 'document', params: { doc: 'd1' } });
  await flush();
  assert.equal(location.hash, '#/session/s1/document?doc=d1&from=inbox', 'same session: kept');

  await at('#/session/s1?from=inbox');
  openSession('s2', { tab: 'document', params: { doc: 'd1' } });
  await flush();
  assert.equal(location.hash, '#/session/s2/document?doc=d1', 'another session: not carried');

  await at('#/session/s1?from=inbox');
  openSession('s1', { tab: 'document', params: { doc: 'd1' }, from: { kind: 'project', id: 'p1' } });
  await flush();
  assert.equal(location.hash, '#/session/s1/document?doc=d1&from=project%3Ap1', 'an explicit origin wins');

  await at('#/session/s1?from=inbox');
  openSession('s1', { tab: 'document', params: { doc: 'd1' }, from: null });
  await flush();
  assert.equal(location.hash, '#/session/s1/document?doc=d1', 'null drops it');
});
