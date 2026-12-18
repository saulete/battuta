import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { until } from './until.ts';
import type { AppState, DeliverableRow, ProjectView } from '../src/shared/api.ts';

mock.timers.enable({ apis: ['setInterval'] });

const row = (over: Partial<DeliverableRow> = {}): DeliverableRow => ({
  id: 'd1',
  marked: true,
  path: '/w/informes/out/informe.md',
  rel: 'out/informe.md',
  name: 'informe.md',
  kind: 'file',
  at: Date.now(),
  caption: 'Informe trimestral',
  origin: 'session',
  sessionId: 's1',
  sessionName: 'Análisis Q4',
  handedOut: null,
  routineId: null,
  routineName: null,
  projectPath: '/w/informes',
  exists: true,
  kept: true,
  notKept: null,
  state: 'new',
  downloadName: '2026-11-20 informe.md',
  open: { kind: 'deliverable', id: 'informes', path: 'aa11bb22informe.md' },
  ...over,
});

let rows: DeliverableRow[] = [row()];
let suggestedRows: DeliverableRow[] = [];

const defaultRoutes = {
  ...EMPTY_STATE_ROUTES,
  'GET /api/deliverables': () => ({
    delivered: rows,
    deliveredTotal: rows.length,
    suggested: suggestedRows,
    projects: ['/w/informes'],
    supersededTotal: 0,
  }),
  'GET /api/panel/deliverable/informes/fs/file': {
    path: 'aa11bb22informe.md',
    text: '# Informe Q4\n\nResultados **favorables**.',
    binary: false,
    tooBig: false,
    size: 42,
    etag: 'e1',
    preview: null,
    openable: false,
    sniffed: null,
    wrongType: false,
    encoding: 'utf-8',
    damaged: false,
  },
  'GET /api/panel/deliverable/informes/fs/raw': () =>
    new Response(new TextEncoder().encode('# Informe Q4'), { headers: { 'content-type': 'text/markdown' } }),
  'POST /api/panel/deliverable/informes/fs/meta': { gone: [] },
  'GET /api/deliverables/bundle': { bundle: null },
  'POST /api/deliverables/change': { queued: false, created: false },
  'POST /api/deliverables/state': { before: [] },
};

const server = fakeServer(defaultRoutes);

const { appState, routeQuery } = await import('../web/src/store.ts');
const { projects, sessions, sessionsLoaded, outsideRecent } = await import('../web/src/sessions.ts');
const { toast } = await import('../web/src/toast.ts');
const { deliverableNames } = await import('../web/src/deliverables.ts');
const { originBack } = await import('../web/src/session-origin.ts');
const { DeliverableReader, barFit, hasLiveBattutaSession } = await import('../web/src/components/DeliverableReader.tsx');
const { DeliverablesScreen } = await import('../web/src/screens/DeliverablesScreen.tsx');
const { forgetKeptTabs } = await import('../web/src/panels/FilesPanel.tsx');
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

async function flush() {
  for (let i = 0; i < 6; i++) await act(async () => { await settle(); });
}

async function mountScreen(capabilities: AppState['capabilities'] = { openLocal: false }) {
  location.hash = '#/deliverables';
  routeQuery.value = new URLSearchParams();
  appState.value = stateOf({ lang: 'es', capabilities });
  projects.value = [project];
  sessionsLoaded.value = true;
  sessions.value = [summaryOf({ id: 's1', name: 'Análisis Q4', projectPath: '/w/informes', cwd: '/w/informes' })];
  await act(async () => { render(null, box); });
  await act(async () => { render(h(DeliverablesScreen, {}), box); });
  // Until the list has come. Entering opens nothing: no row marked, the common empty pane.
  await until(async () => { await flush(); return box.querySelector('.bt-deliv-screen .ds-md-list .ds-row'); }, 'the list');
  assert.equal(box.querySelector('.bt-deliv-screen .ds-row.is-selected'), null, 'no row marked on entering');
  assert.equal(box.querySelector('.bt-deliv-reader.bt-reader'), null, 'nothing open');
  assert.equal(text(box.querySelector('.ds-empty-pane h2')), 'Elige un entregable para leerlo');
  assert.equal(box.querySelector('.ds-empty-pane button'), null, 'no button: the Asistente is in the bar above (⌘J)');
  // The first one, opened by hand, as a person does.
  await act(async () => { box.querySelector<HTMLButtonElement>('.bt-deliv-screen .ds-md-list .ds-row')!.click(); });
  await until(async () => { await flush(); return box.querySelector('.bt-deliv-reader.bt-reader'); }, 'a deliverable open in the reader');
  // And until its copy is drawn: the reader asks for it in the same effects that reset its own
  // state for the new row («Pedir un cambio» closed), so a click after this is not undone by them.
  await untilDrawn();
}

/** A button by its words or, for an icon button («Pedir un cambio», «Abrir chat»), by its name. */
const findButton = (label: string) =>
  [...box.querySelectorAll('button')].find((b) => text(b) === label || b.getAttribute('aria-label') === label) as HTMLButtonElement | undefined;

/** The secondary actions live behind «Más acciones» now. */
async function menuItem(label: string): Promise<HTMLButtonElement | undefined> {
  const more = box.querySelector<HTMLElement>('.bt-deliv-reader .ds-action-trigger');
  if (!more) return undefined;
  await act(async () => { more.click(); });
  return [...box.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => text(b) === label);
}

/** The reader's one bar. */
const toolbar = () => box.querySelector<HTMLElement>('.bt-reader .bt-reader-head[role="group"]');
/** An icon button of the bar, by its accessible name. */
const barButton = (label: string) => toolbar()?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`) ?? null;
/** The labels of «Más acciones», in order. */
const menuLabels = () => [...(toolbar()?.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]') ?? [])].map((b) => text(b));
/**
 * Until the Markdown copy is drawn and what depends on it (Imprimir, Ver como texto, Word) is offered.
 * The file view hands those to the reader in an effect after the document is drawn: when the copy
 * arrives outside `act`, that is a frame later, so the drawn text alone is not enough.
 */
async function untilDrawn() {
  await until(async () => {
    await flush();
    return text(box.querySelector('.bt-reader .doc')) && (barButton('Imprimir') || menuLabels().includes('Imprimir'));
  }, 'the document drawn and «Imprimir» offered');
}

afterEach(async () => {
  await act(async () => { render(null, box); });
  // A copy's view (its text or the document) is remembered while the page lives: each test starts afresh.
  forgetKeptTabs();
  toast.value = null;
  rows = [row()];
  suggestedRows = [];
  saved.length = 0;
  server.calls.length = 0;
  server.routes = { ...defaultRoutes };
  location.hash = '#/deliverables';
});

test('DeliverablesScreen shows 2 columns (LAYOUT.inboxW list + DeliverableReader) and "Abrir chat" navigates to #/session/<id>/document', async () => {
  const { LAYOUT } = await import('../web/src/design/layout.ts');
  await mountScreen();
  // The common list and detail (MasterDetail): its column as wide as the inbox, the reader beside it.
  const listPane = box.querySelector('.bt-deliv-screen .ds-md-list') as HTMLElement | null;
  const readerPane = box.querySelector('.bt-deliv-reader') as HTMLElement | null;
  assert.ok(listPane, 'list pane mounted');
  assert.ok(readerPane, 'DeliverableReader mounted');
  assert.equal((box.querySelector('.ds-md') as HTMLElement).style.getPropertyValue('--ds-md-list-w'), `${LAYOUT.inboxW}px`, 'the list column is as wide as the inbox');
  // Anti-4-columns invariant: no chat column inside DeliverablesScreen
  assert.equal(box.querySelector('.bt-col-chat'), null, 'no 3rd chat column mounted in DeliverablesScreen');

  const openChatBtn = findButton('Abrir chat');
  assert.ok(openChatBtn, 'shows Abrir chat for deliverable with live Battuta session');
  await act(async () => { openChatBtn!.click(); });
  await flush();

  assert.equal(location.hash, '#/session/s1/document?doc=d1&from=deliverables%3Ad1');
});

test('deliverable from script routine or deleted/external session hides "Abrir chat" and shows origin or #/outside link', async () => {
  const scriptRow = row({
    id: 'r-script',
    origin: 'routine',
    sessionId: null,
    sessionName: null,
    routineId: 'rt1',
    routineName: 'Cierre diario',
  });
  const extRow = row({
    id: 'r-ext',
    origin: 'session',
    sessionId: 'ext-42',
    sessionName: 'Sesión terminal',
    handedOut: 'terminal',
  });
  const goneRow = row({
    id: 'r-gone',
    origin: 'session',
    sessionId: null,
    sessionName: null,
  });
  rows = [scriptRow, extRow, goneRow];
  await mountScreen();

  // 1. Script routine selected first
  assert.equal(findButton('Abrir chat'), undefined, 'script routine hides Abrir chat');
  assert.match(text(box.querySelector('.bt-deliv-reader')), /Cierre diario/);

  // 2. External session row
  const listButtons = [...box.querySelectorAll('.bt-deliv-screen .ds-md-list .ds-row')] as HTMLButtonElement[];
  await act(async () => { listButtons[1]!.click(); });
  await flush();
  assert.equal(findButton('Abrir chat'), undefined, 'handed-out external session hides Abrir chat');
  const outsideLink = box.querySelector('.bt-deliv-reader a[href="#/outside/ext-42?from=deliverables%3Ar-ext"]') as HTMLAnchorElement | null;
  assert.ok(outsideLink, 'links to #/outside/ext-42 with the document as its origin');
  assert.match(text(box.querySelector('.bt-deliv-reader')), /Sesión terminal/);

  // 3. Deleted session row
  await act(async () => { listButtons[2]!.click(); });
  await flush();
  assert.equal(findButton('Abrir chat'), undefined, 'deleted session hides Abrir chat');
  assert.match(text(box.querySelector('.bt-deliv-reader')), /sesión que ya no está/i);
});

test('"Pedir un cambio" expands inline and sends adjustment; "Descargar" uses readable downloadName', async () => {
  await mountScreen();
  const askBtn = findButton('Pedir un cambio');
  assert.ok(askBtn, 'Pedir un cambio button present');
  await act(async () => { askBtn!.click(); });
  await flush();

  const input = box.querySelector('.bt-reader-ask-input') as HTMLInputElement | null;
  assert.ok(input, 'inline change input expanded');
  await act(async () => {
    input!.value = 'Añade resumen ejecutivo al principio';
    input!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await flush();

  const sendBtn = findButton('Pedir');
  assert.ok(sendBtn && !sendBtn.disabled, 'Pedir button enabled');
  await act(async () => { sendBtn!.click(); });
  await flush();

  assert.deepEqual(server.to('POST /api/deliverables/change').map((c) => c.body), [
    { id: 'd1', what: 'Añade resumen ejecutivo al principio' },
  ]);
  assert.equal(box.querySelector('.bt-reader-ask-input'), null, 'inline ask closes after send');

  const dlBtn = barButton('Descargar');
  assert.ok(dlBtn, 'Descargar button present');
  await act(async () => { dlBtn!.click(); });
  await flush();

  assert.equal(server.to('GET /api/panel/deliverable/informes/fs/raw').at(-1)?.query.get('path'), 'aa11bb22informe.md');
  assert.deepEqual(saved, ['2026-11-20 informe.md'], 'downloads with readable downloadName, never hash');
});

test('standalone DeliverableReader renders its close button when onClose is provided', async () => {
  let closed = false;
  await act(async () => {
    render(
      h(DeliverableReader, {
        row: row(),
        showOpenChat: true,
        onOpenChat: () => {},
        onClose: () => { closed = true; },
      }),
      box,
    );
  });
  await flush();
  const closeBtn = box.querySelector('button[aria-label="Cerrar la copia"]') as HTMLButtonElement | null;
  assert.ok(closeBtn);
  await act(async () => { closeBtn!.click(); });
  assert.equal(closed, true);
});

test('DeliverableReader switches versions inline and shows reveal button when openLocal is enabled', async () => {
  appState.value = stateOf({ lang: 'es', capabilities: { openLocal: true, server: false, platform: 'darwin' } });
  const v2 = row({
    id: 'd1-v1',
    at: Date.now() - 86_400_000,
    caption: 'Borrador inicial',
    downloadName: '2026-11-19 informe.md',
    open: { kind: 'deliverable', id: 'informes', path: '11223344borrador.md' },
  });
  server.routes['GET /api/panel/deliverable/informes/fs/file'] = (c: { query: URLSearchParams }) => ({
    path: c.query.get('path') ?? 'aa11bb22informe.md',
    text: c.query.get('path') === '11223344borrador.md' ? '# Borrador' : '# Informe Q4',
    binary: false,
    tooBig: false,
    size: 16,
    etag: 'e2',
    preview: null,
    openable: false,
    sniffed: null,
    wrongType: false,
    encoding: 'utf-8',
    damaged: false,
  });
  await act(async () => {
    render(h(DeliverableReader, { row: row({ versions: [v2] }) }), box);
  });
  await flush();

  assert.ok(await menuItem('Mostrar en el Finder'), 'shows reveal button when openLocal is true');
  const versionsItem = await menuItem('Versiones (2)');
  assert.ok(versionsItem, '«Versiones (2)» in «Más acciones»');
  await act(async () => { versionsItem!.click(); });
  await flush();

  const versionButtons = [...box.querySelectorAll('button.dl-version-open')] as HTMLButtonElement[];
  assert.equal(versionButtons.length, 2);
  await act(async () => { versionButtons[1]!.click(); });
  await flush();

  assert.equal(
    server.to('GET /api/panel/deliverable/informes/fs/file').at(-1)?.query.get('path'),
    '11223344borrador.md',
    'switches FilesPanel to selected version copy',
  );
  await act(async () => { barButton('Descargar')!.click(); });
  await flush();
  assert.deepEqual(saved, ['2026-11-19 informe.md'], 'downloads selected version with readable downloadName');
});

test('picking a document writes it in the address, replacing the step, and remembers its name', async () => {
  rows = [
    row(),
    row({ id: 'd2', rel: 'out/dos.md', name: 'dos.md', downloadName: '2026-11-21 dos.md', open: { kind: 'deliverable', id: 'informes', path: 'cc33dd44dos.md' } }),
  ];
  await mountScreen();
  const steps = history.length;
  const listRows = [...box.querySelectorAll<HTMLButtonElement>('.bt-deliv-screen .ds-md-list .ds-row')];
  assert.equal(listRows.length, 2);
  await act(async () => { listRows[0]!.click(); });
  await flush();
  assert.equal(location.hash, '#/deliverables?doc=d1');
  assert.equal(history.length, steps, 'a row replaces the address, it does not stack');
  assert.equal(deliverableNames.value['d1'], 'informe.md', 'its name, for «‹ <documento>»');
  await act(async () => { listRows[1]!.click(); });
  await flush();
  assert.equal(location.hash, '#/deliverables?doc=d2');
  assert.equal(history.length, steps, 'another row, the same step');
  assert.equal(deliverableNames.value['d2'], 'dos.md');
  rows = [row()];
});

test('from a deliverable, «Abrir chat» and its «‹» come back with the document open', async () => {
  rows = [row()];
  await mountScreen();
  await act(async () => { box.querySelector<HTMLButtonElement>('.bt-deliv-screen .ds-md-list .ds-row')!.click(); });
  await until(async () => { await flush(); return box.querySelector('.bt-deliv-reader .doc'); }, 'the document open');
  await act(async () => { findButton('Abrir chat')!.click(); });
  await flush();
  assert.equal(location.hash, '#/session/s1/document?doc=d1&from=deliverables%3Ad1');

  const back = originBack({ kind: 'deliverables', id: 'd1' });
  assert.equal(back?.href, '#/deliverables?doc=d1', 'the document itself, not the bare section');
  assert.equal(back?.label, 'informe.md');

  // Following it opens the document again.
  await act(async () => { render(null, box); });
  location.hash = '#/deliverables?doc=d1';
  routeQuery.value = new URLSearchParams('doc=d1');
  await act(async () => { render(h(DeliverablesScreen, {}), box); });
  // Its text, not only its sheet: the sheet is drawn with the copy, the Markdown a moment later.
  await until(async () => { await flush(); return /Resultados favorables/.test(text(box.querySelector('.bt-deliv-reader .doc'))); }, 'the document, back from the session');
});

test('remounting DeliverablesScreen reloads file content in FilesPanel instead of staying blank', async () => {
  // mountScreen waits for the copy drawn: a remount that stayed blank never gets past it.
  await mountScreen();
  assert.match(text(box.querySelector('.bt-deliv-reader .doc')), /Resultados favorables/);
  const firstReads = server.to('GET /api/panel/deliverable/informes/fs/file').length;

  // Unmount (e.g. user navigated away) and remount DeliverablesScreen with same deliverable
  await act(async () => { render(null, box); });
  await mountScreen();
  assert.ok(
    server.to('GET /api/panel/deliverable/informes/fs/file').length > firstReads,
    'requests file content again on remount',
  );
  assert.match(text(box.querySelector('.bt-deliv-reader .doc')), /Resultados favorables/);
});

test('clicking Ver on a superseded deliverable keeps it selected in DeliverableReader', async () => {
  const supRow = row({
    id: 'sup-1',
    rel: 'out/viejo.md',
    name: 'viejo.md',
    downloadName: '2026-11-10 viejo.md',
    supersededBy: '/w/informes/out/informe.md',
    open: { kind: 'deliverable', id: 'informes', path: '99887766viejo.md' },
  });
  server.routes['GET /api/deliverables'] = (c: { query: URLSearchParams }) =>
    c.query.get('superseded') === '1'
      ? { delivered: [supRow], deliveredTotal: 1, suggested: [], projects: ['/w/informes'] }
      : { delivered: rows, deliveredTotal: rows.length, suggested: [], projects: ['/w/informes'], supersededTotal: 1 };
  server.routes['GET /api/panel/deliverable/informes/fs/file'] = (c: { query: URLSearchParams }) => ({
    path: c.query.get('path') ?? 'aa11bb22informe.md',
    text: c.query.get('path') === '99887766viejo.md' ? '# Versión superada' : '# Informe Q4',
    binary: false,
    tooBig: false,
    size: 20,
    etag: 'e3',
    preview: null,
    openable: false,
    sniffed: null,
    wrongType: false,
    encoding: 'utf-8',
    damaged: false,
  });

  await mountScreen();
  const supToggle = box.querySelector('.dl-superseded button.dl-versions-toggle') as HTMLButtonElement;
  assert.ok(supToggle);
  await act(async () => { supToggle.click(); });
  await flush();

  const viewSupBtn = [...box.querySelectorAll('.dl-superseded button')].find((b) => text(b) === 'Ver') as HTMLButtonElement;
  assert.ok(viewSupBtn);
  await act(async () => { viewSupBtn.click(); });
  await until(async () => { await flush(); return /Versión superada/.test(text(box.querySelector('.bt-deliv-reader .doc'))); }, 'the superseded version drawn');
  assert.equal(text(box.querySelector('.bt-reader-title')), 'viejo.md', 'superseded item stays selected');
  assert.equal(location.hash, '#/deliverables?doc=sup-1', 'its own document, in the address');

  // A reload or a link to that address opens it again, from the superseded ones.
  await act(async () => { render(null, box); });
  location.hash = '#/deliverables?doc=sup-1';
  routeQuery.value = new URLSearchParams('doc=sup-1');
  await act(async () => { render(h(DeliverablesScreen, {}), box); });
  await until(async () => { await flush(); return text(box.querySelector('.bt-reader-title')) === 'viejo.md'; }, 'the superseded version from the address');
  // Its text too: the title comes with the row, the Markdown a moment after the copy.
  await until(async () => { await flush(); return /Versión superada/.test(text(box.querySelector('.bt-deliv-reader .doc'))); }, 'the superseded version drawn');
});

test('hasLiveBattutaSession returns false for external sessions even before sessionsLoaded is true', async () => {
  const prevLoaded = sessionsLoaded.value;
  const prevSessions = sessions.value;
  const prevOutside = outsideRecent.value;
  try {
    sessionsLoaded.value = false;
    sessions.value = [];
    outsideRecent.value = [
      {
        id: 'ext-unloaded',
        name: 'Ext Terminal',
        cwd: '/w/informes',
        projectPath: '/w/informes',
        lastActivity: Date.now(),
        entrypoint: 'cli',
        automatic: false,
        handedOut: false,
        provider: null,
        alive: false,
        status: 'stopped',
        pid: null,
      },
    ];
    const extRow = row({
      id: 'd-ext',
      sessionId: 'ext-unloaded',
      sessionName: 'Ext Terminal',
      handedOut: null,
    });
    assert.equal(hasLiveBattutaSession(extRow), false);

    await act(async () => { render(h(DeliverableReader, { row: extRow }), box); });
    await flush();
    assert.equal(findButton('Abrir chat'), undefined);
    assert.ok(box.querySelector('a[href="#/outside/ext-unloaded?from=deliverables%3Ad-ext"]'));
  } finally {
    sessionsLoaded.value = prevLoaded;
    sessions.value = prevSessions;
    outsideRecent.value = prevOutside;
  }
});

test('a family by name shows its other paths and «Separar», and «Deshacer» joins them again', async () => {
  rows = [row({ family: { paths: ['/w/informes/out/copia.md'], names: ['copia.md'] } })];
  server.routes['POST /api/deliverables/separate'] = { paths: ['/w/informes/out/informe.md', '/w/informes/out/copia.md'] };
  server.routes['POST /api/deliverables/join'] = { joined: 2 };
  await mountScreen();
  assert.match(text(box), /copia\.md/, 'the family names the other paths');
  const separate = await menuItem('Separar');
  assert.ok(separate, '«Separar» offered');
  await act(async () => { separate!.click(); });
  await flush();
  assert.equal(server.to('POST /api/deliverables/separate').length, 1, 'it separates the family');
  assert.ok(toast.value?.undo, 'with «Deshacer»');
  await act(async () => { await toast.value!.undo!(); });
  await flush();
  assert.equal(server.to('POST /api/deliverables/join').length, 1, '«Deshacer» joins exactly them again');
});

test('«Descargar como Word» exports the copy and marks the row opened', async () => {
  server.routes['GET /api/panel/deliverable/informes/fs/export'] = () =>
    new Response(new Uint8Array([1, 2, 3]), { headers: { 'x-battuta-export-notes': '{}' } });
  await mountScreen();
  const word = await menuItem('Descargar como Word');
  assert.ok(word, 'the reader offers the conversion of a Markdown copy');
  await act(async () => { word!.click(); });
  await flush();
  assert.equal(server.to('GET /api/panel/deliverable/informes/fs/export').length, 1, 'it exported the copy');
  assert.deepEqual(server.to('POST /api/deliverables/state')[0]?.body, { ids: ['d1'], action: 'opened' }, 'and the row is no longer new');
  assert.ok(saved.some((n) => n.endsWith('.docx')), 'saved with its Word name');
});

test('draws one toolbar: icons, Pedir un cambio and a single more-menu', async () => {
  rows = [row({ original: { kind: 'session', id: 's1', path: 'out/informe.md' } })];
  await mountScreen();
  await untilDrawn();
  assert.equal(box.querySelectorAll('.bt-reader .bt-reader-head').length, 1, 'one bar');
  // A group, not a toolbar: it has no arrow-key roving focus, so it must not promise one.
  assert.equal(box.querySelectorAll('.bt-reader [role="toolbar"]').length, 0, 'not announced as a toolbar');
  const bar = toolbar()!;
  assert.equal(bar.getAttribute('aria-label'), 'informe.md', 'named by the document');
  for (const label of ['Descargar', 'Imprimir', 'Abrir el original', 'Ampliar']) assert.ok(barButton(label), label);
  // «Pedir un cambio» and «Abrir chat» are icons with their name (the name keeps its room); the
  // first puts the AI to work: the accent and the ✦.
  const ask = barButton('Pedir un cambio')!;
  assert.ok(ask, '«Pedir un cambio», named');
  assert.equal(text(ask), '', 'an icon');
  assert.ok(ask.classList.contains('ds-icon-btn--ai') && ask.querySelector('.ds-ai-spark'), 'the AI rule: accent and ✦');
  assert.equal(ask.getAttribute('data-tip'), 'Pedir un cambio', 'its name in the tooltip');
  assert.equal(bar.querySelectorAll('[aria-haspopup="menu"]').length, 1, 'one «···» in the bar');
  assert.equal(box.querySelectorAll('.bt-reader [aria-haspopup="menu"]').length, 1, 'and no other in the reader');
  assert.equal(box.querySelector('.bt-reader .files-bar'), null, 'the file view draws no bar of its own');
  const words = [...box.querySelectorAll('.bt-reader button')].map((b) => text(b));
  assert.ok(!words.includes('Guardar'), 'no «Guardar» on a copy that cannot change');
  assert.ok(!words.includes('Abrir'), 'no loose «Abrir»');
});

test('says read-only as a label, not a banner', async () => {
  await mountScreen();
  await untilDrawn();
  const label = toolbar()!.querySelector('.bt-reader-ro');
  assert.equal(text(label), 'Solo lectura');
  assert.match(label!.getAttribute('data-tip') ?? '', /es la copia que Battuta guardó al enseñártela/, 'why, in its tooltip');
  const banners = [...box.querySelectorAll('.bt-reader .ds-banner, .bt-reader .ro-notice')];
  assert.ok(!banners.some((b) => text(b).includes('es la copia que Battuta guardó')), 'no strip saying it');
});

test('puts Word/Excel, the views, Finder, separate and delete in the more-menu, delete last', async () => {
  const v2 = row({ id: 'd1-v1', at: Date.now() - 86_400_000, open: { kind: 'deliverable', id: 'informes', path: '11223344borrador.md' } });
  rows = [row({ versions: [v2], family: { paths: ['/w/informes/out/copia.md'], names: ['copia.md'] } })];
  await mountScreen({ openLocal: true, server: false, platform: 'darwin' });
  await untilDrawn();
  assert.deepEqual(menuLabels(), ['Descargar como Word', 'Ver como texto', 'Mostrar en el Finder', 'Separar', 'Versiones (2)', 'Borrar']);
  const items = [...toolbar()!.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  assert.ok(items.at(-1)!.classList.contains('ds-menu-item--danger'), '«Borrar» marked as dangerous');
  assert.ok(toolbar()!.querySelectorAll('[role="menu"] [role="separator"]').length >= 3, 'in groups');

  // «Versiones» unfolds the list under the bar.
  assert.equal(box.querySelector('.bt-reader .dl-versions-list'), null, 'folded away until asked');
  await act(async () => { (await menuItem('Versiones (2)'))!.click(); });
  await flush();
  const list = box.querySelector<HTMLElement>('.bt-reader .dl-versions-list');
  assert.ok(list && !list.hidden, 'the versions, open');

  // «Ver como texto» shows the text; the menu then offers the document back.
  await act(async () => { (await menuItem('Ver como texto'))!.click(); });
  await flush();
  assert.equal(box.querySelector('.bt-reader .doc'), null, 'the text instead of the document');
  assert.ok(menuLabels().includes('Ver como documento'));
});

test('«Imprimir» in the bar prints the document alone, and focus comes back to it', async () => {
  const { PRINT_WAIT, PRINT_ROOT_ID } = await import('../web/src/print.ts');
  const quiet = PRINT_WAIT.quiet;
  PRINT_WAIT.quiet = 0;
  const seen: string[] = [];
  const realPrint = window.print;
  window.print = () => {
    seen.push(document.getElementById(PRINT_ROOT_ID)?.innerHTML ?? '');
    window.dispatchEvent(new window.Event('afterprint'));
  };
  try {
    await mountScreen();
    await untilDrawn();
    const print = barButton('Imprimir')!;
    await act(async () => { print.focus(); print.click(); });
    await until(async () => { await flush(); return seen.length > 0; }, 'the print dialog');
    assert.match(seen[0]!, /Informe Q4/, 'the document');
    assert.doesNotMatch(seen[0]!, /Pedir un cambio/, 'nothing of the bar');
    assert.equal(document.activeElement, print, 'focus back on «Imprimir»');
  } finally {
    window.print = realPrint;
    PRINT_WAIT.quiet = quiet;
  }
});

test('hides Mostrar en el Finder on a server', async () => {
  await mountScreen({ openLocal: true, server: true, platform: 'darwin' });
  await untilDrawn();
  assert.ok(!menuLabels().includes('Mostrar en el Finder'));
  assert.ok(menuLabels().includes('Descargar como Word'), 'the rest of the menu is there');
});

/**
 * The reader drawn as if its bar were `width` px wide and its name `nameW` px long (jsdom lays
 * nothing out): a stand-in ResizeObserver and the name's own width.
 */
async function readerAt(
  width: number,
  nameW: number,
  name: string,
  run: () => Promise<void>,
  opts: { screen?: boolean; leadW?: number } = {},
) {
  const real = globalThis.ResizeObserver;
  const realRect = HTMLElement.prototype.getBoundingClientRect;
  class Measured {
    private readonly cb: ResizeObserverCallback;
    constructor(cb: ResizeObserverCallback) { this.cb = cb; }
    observe(el: Element) { this.cb([{ target: el, contentRect: { width } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver); }
    unobserve() {}
    disconnect() {}
  }
  Object.defineProperty(globalThis, 'ResizeObserver', { value: Measured, configurable: true, writable: true });
  Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
    configurable: true,
    get(this: HTMLElement) { return this.classList.contains('bt-reader-title') ? nameW : 0; },
  });
  // The back button (phones) as wide as `leadW` when drawn with its words.
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const w = this.parentElement?.classList.contains('bt-reader-lead') ? (opts.leadW ?? 0) : 0;
    return { width: w, height: 0, top: 0, left: 0, right: w, bottom: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  };
  try {
    const shown = row({ name, original: { kind: 'session', id: 's1', path: 'out/informe.md' } });
    if (opts.screen) {
      rows = [shown];
      await mountScreen();
    } else {
      appState.value = stateOf({ lang: 'es', capabilities: { openLocal: false } });
      projects.value = [project];
      await act(async () => {
        render(h(DeliverableReader, { row: shown, showOpenChat: true, onOpenChat: () => {} }), box);
      });
    }
    await untilDrawn();
    await run();
  } finally {
    Object.defineProperty(globalThis, 'ResizeObserver', { value: real, configurable: true, writable: true });
    delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollWidth;
    HTMLElement.prototype.getBoundingClientRect = realRect;
  }
}

test('on a phone a long name keeps at least 120 px: «Solo lectura» goes to «···» and the back button to an icon', async () => {
  const long = `${'informe trimestral de ventas '.repeat(7).slice(0, 197)}.md`;
  // What the bar counts at 390 px, with the back button in words 110 px wide.
  const fit = barFit(390, ['download', 'print', 'original', 'expand'], {
    nameW: 1400, leadW: 110, leadShrinks: true, readOnly: true, actions: 2, close: false, extra: false,
  });
  assert.equal(fit.tight, true);
  assert.ok((fit.nameRoom ?? 0) >= 120, `the name keeps ${fit.nameRoom} px`);
  assert.equal(barFit(1024, ['download'], {
    nameW: 1400, leadW: 0, leadShrinks: true, readOnly: true, actions: 2, close: false, extra: false,
  }).tight, false, 'on a wide bar nothing changes');
  // Enlarged, «Reducir» never leaves the bar, however narrow.
  assert.ok(barFit(200, ['download', 'print', 'original', 'expand'], {
    nameW: 1400, leadW: 0, readOnly: false, actions: 2, close: false, extra: false, keep: 'expand',
  }).shown.has('expand'));

  await readerAt(390, 1400, long, async () => {
    assert.equal(toolbar()!.querySelector('.bt-reader-ro'), null, '«Solo lectura» is not in the bar');
    const back = barButton('Volver a Entregables');
    assert.ok(back, 'the back button, as an icon with its name');
    assert.equal(text(back), '', 'with no words');
    const ro = [...toolbar()!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => text(b) === 'Solo lectura');
    assert.ok(ro, '«Solo lectura» in «···»');
    assert.equal(ro!.getAttribute('aria-disabled'), 'true', 'said, not a button');
    assert.match(ro!.getAttribute('aria-label') ?? '', /es la copia que Battuta guardó/, 'with why');
    assert.ok(barButton('Pedir un cambio'), 'the main action stays');
  }, { screen: true, leadW: 110 });
});

test('on a wide bar «Solo lectura» and the back button keep their words', async () => {
  await readerAt(1024, 80, 'informe.md', async () => {
    assert.equal(text(toolbar()!.querySelector('.bt-reader-ro')), 'Solo lectura');
    assert.ok(!menuLabels().includes('Solo lectura'));
    assert.equal(barButton('Volver a Entregables'), null);
  }, { screen: true, leadW: 0 });
});

test('a short name at a narrow width leaves its room to the icons: Imprimir stays', async () => {
  await readerAt(640, 80, 'informe.md', async () => {
    for (const label of ['Descargar', 'Imprimir']) assert.ok(barButton(label), `${label} as an icon`);
    assert.ok(!menuLabels().includes('Imprimir'), 'not in «···» as well');
  });
});

test('on a phone-wide bar «Pedir un cambio» is an icon that says whether its form is open', async () => {
  await readerAt(380, 80, 'informe.md', async () => {
    const ask = barButton('Pedir un cambio')!;
    assert.ok(ask, 'an icon button with its name');
    assert.equal(ask.getAttribute('aria-expanded'), 'false');
    await act(async () => { ask.click(); });
    await flush();
    assert.equal(barButton('Pedir un cambio')!.getAttribute('aria-expanded'), 'true');
    assert.ok(box.querySelector('.bt-reader-ask-input'), 'the form, open');
  });
});

test('keeps the bar on one line with a long name: overflow goes to the menu', async () => {
  const long = `${'informe trimestral de ventas '.repeat(7).slice(0, 197)}.md`;
  assert.equal(long.length, 200);
  // «Pedir un cambio» and «Abrir chat» are icons now: the bar has to be narrower for its icons to leave.
  await readerAt(530, 1400, long, async () => {
    assert.equal(text(box.querySelector('.bt-reader-title')), long);
    assert.ok(barButton('Descargar'), 'the first icon stays');
    assert.equal(barButton('Imprimir'), null);
    assert.equal(barButton('Abrir el original'), null);
    const labels = menuLabels();
    assert.ok(labels.includes('Imprimir') && labels.includes('Abrir el original'), 'they are in «···»');
    assert.ok(barButton('Pedir un cambio'), 'the main action never leaves');
    // One line: the bar does not wrap and the name is cut with «…».
    const css = await readFile('web/src/components/deliverables-reader.css', 'utf8');
    assert.match(css, /\.bt-reader-head \{[^}]*flex-wrap: nowrap/);
    assert.match(css, /\.bt-reader-title \{[^}]*text-overflow: ellipsis/);
    assert.match(css, /\.bt-reader-titles \{[^}]*overflow: hidden/, 'the name\'s row never spills over the buttons');
  });
});

test('«Ampliar» keeps the one bar: the same icon says «Reducir» (Esc in its tooltip), and Esc goes back', async () => {
  rows = [row({ original: { kind: 'session', id: 's1', path: 'out/informe.md' } })];
  await mountScreen();
  await untilDrawn();
  const reader = () => box.querySelector<HTMLElement>('.bt-deliv-reader')!;
  await act(async () => { barButton('Ampliar')!.click(); });
  await flush();
  assert.ok(reader().classList.contains('is-expanded'), 'the whole reader, enlarged');
  assert.equal(reader().getAttribute('role'), 'dialog');
  assert.equal(box.querySelectorAll('.bt-reader-head').length, 1, 'with its one bar');
  assert.equal(box.querySelector('.files-expanded-bar'), null, 'not the files view’s own «Reducir» bar');
  const shrink = barButton('Reducir')!;
  assert.ok(shrink, '«Reducir» where «Ampliar» was');
  assert.equal(shrink.getAttribute('data-tip'), 'Reducir · Esc para volver');
  for (const label of ['Descargar', 'Pedir un cambio']) assert.ok(barButton(label), `${label}, still in the bar`);
  assert.equal(box.querySelector('.bt-deliv-mobile-back'), null, 'enlarged, the way back is «Reducir», never «‹ Entregables»');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await flush();
  assert.equal(reader().classList.contains('is-expanded'), false, 'Esc goes back');
  assert.ok(barButton('Ampliar'));
});

test('on a phone «Pedir un cambio» and «Abrir chat» are in «···» with their words, first', async () => {
  const before = window.matchMedia;
  window.matchMedia = ((query: string) => ({ ...before(query), matches: /max-width/.test(query) })) as typeof window.matchMedia;
  try {
    rows = [row({ original: { kind: 'session', id: 's1', path: 'out/informe.md' } })];
    await mountScreen();
    await untilDrawn();
    assert.equal(barButton('Pedir un cambio'), null, 'no icon without a tooltip to the touch');
    assert.deepEqual(menuLabels().slice(0, 2), ['Pedir un cambio', 'Abrir chat'], 'with their words, at the top of «···»');
    const ask = [...toolbar()!.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((b) => text(b) === 'Pedir un cambio')!;
    assert.ok(ask.classList.contains('ds-menu-item--ai') && ask.querySelector('.ds-ai-spark'), 'the AI rule, in the menu too');
  } finally {
    window.matchMedia = before;
  }
});

test('a page downloads from the bar as one HTML file named by its title; its recipe is in «Más acciones»', async () => {
  const page = { battuta_page: 1, recipe: { template: 'panel', title: 'Panel de ventas', date: 'fecha', tabs: [{ id: 'r', title: 'Resumen', blocks: [{ type: 'text', text: 'Hola' }] }] }, data: {} };
  rows = [row({ id: 'p1', path: '/w/informes/panel.page.json', rel: 'panel.page.json', name: 'panel.page.json', caption: 'Panel de ventas', downloadName: '2026-11-20 panel-page.json', open: { kind: 'deliverable', id: 'informes', path: 'cc33panel-page.json' } })];
  server.routes = {
    ...defaultRoutes,
    'GET /api/panel/deliverable/informes/fs/raw': () => new Response(new TextEncoder().encode(JSON.stringify(page)), { headers: { 'content-type': 'application/json' } }),
    'POST /api/deliverables/page-refresh': { state: 'fresh' },
    'GET /page-frame': () => new Response('<!doctype html><html lang="es" data-skin="warm"><head><title>Página</title></head><body><div id="page-root"></div><script>1</script></body></html>', { headers: { 'content-type': 'text/html' } }),
  };
  location.hash = '#/deliverables';
  routeQuery.value = new URLSearchParams();
  appState.value = stateOf({ lang: 'es', capabilities: { openLocal: false } });
  projects.value = [project];
  sessionsLoaded.value = true;
  sessions.value = [summaryOf({ id: 's1', name: 'Análisis Q4', projectPath: '/w/informes', cwd: '/w/informes' })];
  await act(async () => { render(h(DeliverablesScreen, {}), box); });
  await until(async () => { await flush(); return box.querySelector('.bt-deliv-screen .ds-md-list .ds-row'); }, 'the list');
  // Named by its title in the list, not by its file.
  assert.match(text(box.querySelector('.bt-deliv-screen .ds-md-list .ds-row')), /Panel de ventas/);
  await act(async () => { box.querySelector<HTMLButtonElement>('.bt-deliv-screen .ds-md-list .ds-row')!.click(); });
  await until(async () => { await flush(); return box.querySelector('iframe.bt-page-frame'); }, 'the page in its box');
  // One way to download it: the bar's icon; no second button under it.
  assert.equal([...box.querySelectorAll('button')].filter((b) => text(b) === 'Descargar en un fichero').length, 0);
  const dl = barButton('Descargar en un fichero');
  assert.ok(dl);
  await act(async () => { dl!.click(); });
  await until(async () => { await flush(); return saved.length === 1; }, 'the HTML file saved');
  assert.deepEqual(saved, ['Panel de ventas.html']);
  const recipe = await menuItem('Descargar la receta (.page.json)');
  assert.ok(recipe, 'the recipe in «Más acciones»');
  await act(async () => { recipe!.click(); });
  await until(async () => { await flush(); return saved.length === 2; }, 'the recipe saved');
  assert.equal(saved[1], '2026-11-20 panel-page.json');
});
