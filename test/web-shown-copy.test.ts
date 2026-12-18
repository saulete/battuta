import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { until } from './until.ts';
import { SHOW_FILE_TOOL, KEPT_NOTE, copyLine, shownLine, whereLine } from '../src/shared/show-file.ts';
import type { ShownCopy } from '../src/shared/api.ts';

/**
 * The card of a file shown opens the copy Battuta kept of that version, not the original
 * that may live in a temporary folder: read, downloaded and opened from the copy; a newer version is
 * said; a card without a copy works as before. Drawn in jsdom against a fake server; made-up files.
 */
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ShownFileCard, shownRetry } = await import('../web/src/components/ShownFileCard.tsx');
const { projects } = await import('../web/src/sessions.ts');
// Asked again at once in these tests: the waits are the card's business, not theirs.
shownRetry.delays = [0, 0, 0];
appState.value = stateOf({ lang: 'es' });

URL.createObjectURL = () => 'blob:http://127.0.0.1/1';
URL.revokeObjectURL = () => {};
const saved: string[] = [];
const click = HTMLAnchorElement.prototype.click;
HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) { saved.push(this.download); };
test.after(() => { HTMLAnchorElement.prototype.click = click; });

const box = document.createElement('div');
document.body.append(box);
async function flush() { for (let i = 0; i < 5; i++) await act(async () => { await settle(); }); }
/**
 * Until `ok`, letting real time pass between looks: the card asks again on a timer (0 ms here, at
 * least 1 ms in Node), which a count of event-loop turns can outrun on a fast machine.
 */
const settled = (ok: () => boolean, what: string) => until(async () => { await flush(); return ok(); }, what);
afterEach(async () => {
  await act(async () => { render(null, box); });
  location.hash = '';
  saved.length = 0;
  server.calls.length = 0;
  for (const k of Object.keys(server.routes)) if (k.startsWith('GET /api/deliverables/shown') || k.includes('/api/panel/')) delete server.routes[k];
});

const card = (path: string, o: { copyId?: string; kind?: 'pdf' | 'image'; size?: number; where?: string; notKept?: 'secret' | 'too-big' | 'failed' } = {}) => ({
  kind: 'tool' as const, id: 't1', name: SHOW_FILE_TOOL, input: { path, caption: 'El informe' }, running: false,
  result: { text: `${shownLine({ scope: 'session', kind: o.kind ?? 'pdf', size: o.size ?? 12, path })}${o.copyId ? `\n${copyLine(o.copyId)}` : ''}${o.where ? `\n${whereLine(o.where)}` : ''}\nShown.${o.notKept ? KEPT_NOTE[o.notKept] : ''}`, isError: false },
});
const copy = (over: Partial<ShownCopy> = {}): ShownCopy => ({
  id: 'r1', projectPath: '/w/p', open: { kind: 'deliverable', id: 'p', path: '06a311d9informe.pdf' }, downloadName: '2026-11-13 informe.pdf',
  size: 12, originalGone: false, newer: null, ...over,
});
async function draw(item: ReturnType<typeof card>, cwd = '/w/p') {
  await act(async () => { render(h(ShownFileCard, { item, cwd, projectPath: '/w/p', sessionId: 's1' }), box); });
  await flush();
}
const buttons = () => [...box.querySelectorAll<HTMLButtonElement>('.shown-foot button')];

test('the original gone from a temporary folder: the card opens the copy, says so, and never «ya no está»', async () => {
  server.routes['GET /api/deliverables/shown'] = { copy: copy({ originalGone: true }) };
  server.routes['GET /api/panel/deliverable/p/fs/raw'] = () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'application/pdf' } });
  await draw(card('.battuta-tmp/informe.pdf', { copyId: 'r1' }));
  const asked = server.to('GET /api/deliverables/shown')[0]!.query;
  assert.deepEqual([asked.get('sessionId'), asked.get('path'), asked.get('id'), asked.get('size')], ['s1', '/w/p/.battuta-tmp/informe.pdf', 'r1', '12']);
  assert.equal(server.calls.filter((c) => c.path.startsWith('/api/panel/session/')).length, 0, 'the original is never read');
  assert.doesNotMatch(box.textContent ?? '', /ya no está ·|· ya no está/);
  assert.match(box.querySelector('.shown-copy-note')?.textContent ?? '', /El original ya no está: esta es la copia que guardó Battuta/);
  assert.deepEqual(buttons().map((b) => b.textContent), ['Descargar', 'Abrir']);
  await act(async () => { buttons()[0]!.click(); });
  await flush();
  assert.equal(server.to('GET /api/panel/deliverable/p/fs/raw')[0]!.query.get('path'), '06a311d9informe.pdf');
  assert.deepEqual(saved, ['2026-11-13 informe.pdf'], 'with the name the session gave it');
  server.routes['POST /api/deliverables/state'] = { before: [] };
  await act(async () => { buttons()[1]!.click(); });
  await flush();
  assert.equal(location.hash, '#/session/s1/document?doc=r1', 'in its session’s Entregables tab');
  assert.deepEqual(server.to('POST /api/deliverables/state').at(-1)?.body, { ids: ['r1'], action: 'opened' });
});

test('a picture is drawn from the copy', async () => {
  server.routes['GET /api/deliverables/shown'] = { copy: copy({ open: { kind: 'deliverable', id: 'p', path: 'abc.png' }, downloadName: '2026-11-13 grafica.png' }) };
  server.routes['GET /api/panel/deliverable/p/fs/view'] = () => new Response(new Uint8Array([137, 80]), { headers: { 'content-type': 'image/png' } });
  await draw(card('out/grafica.png', { copyId: 'r1', kind: 'image', size: 2 }));
  assert.equal(server.to('GET /api/panel/deliverable/p/fs/view')[0]?.query.get('path'), 'abc.png');
  assert.ok(box.querySelector('.shown-picture img'));
  assert.equal(server.calls.filter((c) => c.path.startsWith('/api/panel/session/')).length, 0);
});

test('a newer version: said, and «Verla» opens it; the original changed opens it in Ficheros', async () => {
  const { openFile } = await import('../web/src/store.ts');
  server.routes['GET /api/deliverables/shown'] = { copy: copy({ newer: 'copy', latest: { id: 'r2', open: { kind: 'deliverable', id: 'p', path: 'nueva.pdf' }, downloadName: '2026-11-13 informe.pdf' } }) };
  await draw(card('out/informe.pdf', { copyId: 'r1' }));
  assert.match(box.querySelector('.shown-newer')?.textContent ?? '', /Hay una versión más nueva/);
  const see = [...box.querySelectorAll<HTMLButtonElement>('.shown-newer button')].find((b) => b.textContent === 'Verla')!;
  await act(async () => { see.click(); });
  assert.equal(location.hash, '#/session/s1/document?doc=r2');
  await act(async () => { render(null, box); });
  server.routes['GET /api/deliverables/shown'] = { copy: copy({ newer: 'original' }) };
  await draw(card('out/informe.pdf', { copyId: 'r1' }));
  await act(async () => { [...box.querySelectorAll<HTMLButtonElement>('.shown-newer button')].find((b) => b.textContent === 'Verla')!.click(); });
  assert.doesNotMatch(location.hash, /document\?doc=/);
  assert.deepEqual(openFile.value && { path: openFile.value.path, to: openFile.value.to }, { path: 'out/informe.pdf', to: 'session:s1' });
});

test('no copy (an old card, a secret, Entregables off): the same requests as before, the original read and opened', async () => {
  server.routes['GET /api/deliverables/shown'] = { copy: null };
  server.routes['GET /api/panel/session/s1/fs/meta'] = { size: 12, mtimeMs: 1 };
  await draw(card('out/informe.pdf'));
  assert.equal(server.to('GET /api/deliverables/shown')[0]!.query.get('id'), null, 'an old card asks by size');
  assert.equal(server.to('GET /api/panel/session/s1/fs/meta').length, 1);
  assert.equal(box.querySelector('.shown-copy-note'), null);
  assert.equal(box.querySelector('.shown-newer'), null);
  // A refusal (module off answers 404) is the same as no copy.
  await act(async () => { render(null, box); });
  delete server.routes['GET /api/deliverables/shown'];
  server.routes['GET /api/panel/session/s1/fs/meta'] = () => new Response(JSON.stringify({ error: 'not-found' }), { status: 404, headers: { 'content-type': 'application/json' } });
  await draw(card('out/ido.pdf'));
  assert.match(box.textContent ?? '', /ya no está/);
  assert.equal(buttons().length, 0);
});

test('asked again only for what can change it: a deliverables notice or its own session\'s files, not every tray refresh', async () => {
  const { deliverablesTick, shownTick } = await import('../web/src/deliverables.ts');
  const { generatedTick } = await import('../web/src/sessions.ts');
  server.routes['GET /api/deliverables/shown'] = { copy: copy() };
  await draw(card('out/informe.pdf', { copyId: 'r1' }));
  const asked = () => server.to('GET /api/deliverables/shown').length;
  assert.equal(asked(), 1);
  // A session renamed, a routine changed, another session's files: nothing to ask.
  await act(async () => { deliverablesTick.value++; generatedTick.value = { ...generatedTick.value, other: (generatedTick.value.other ?? 0) + 1 }; });
  await flush();
  assert.equal(asked(), 1, 'not asked again');
  // Its own session wrote files (the original may have changed): asked.
  await act(async () => { generatedTick.value = { ...generatedTick.value, s1: (generatedTick.value.s1 ?? 0) + 1 }; });
  await flush();
  assert.equal(asked(), 2);
  // A deliverables notice (a newer version kept): asked.
  await act(async () => { shownTick.value++; });
  await flush();
  assert.equal(asked(), 3);
  // Something newer already known: nothing more to ask.
  server.routes['GET /api/deliverables/shown'] = { copy: copy({ newer: 'original' }) };
  await act(async () => { shownTick.value++; });
  await flush();
  await act(async () => { shownTick.value++; });
  await flush();
  assert.equal(asked(), 4);
});

const fails = () => new Response(JSON.stringify({ error: 'busy' }), { status: 503, headers: { 'content-type': 'application/json' } });
const original = () => server.calls.filter((c) => c.path.startsWith('/api/panel/session/') || c.path.startsWith('/api/panel/project/'));

test('a copy on screen and a later question that fails (a restart, the phone asleep): the card keeps its copy', async () => {
  const { shownTick } = await import('../web/src/deliverables.ts');
  server.routes['GET /api/deliverables/shown'] = { copy: copy() };
  server.routes['GET /api/panel/deliverable/p/fs/raw'] = () => new Response(new Uint8Array([1]), { headers: { 'content-type': 'application/pdf' } });
  await draw(card('.battuta-tmp/informe.pdf', { copyId: 'r1' }));
  server.routes['GET /api/deliverables/shown'] = fails;
  await act(async () => { shownTick.value++; });
  await flush();
  assert.equal(original().length, 0, 'the original is never read');
  assert.doesNotMatch(box.textContent ?? '', /ya no está/);
  assert.deepEqual(buttons().map((b) => b.textContent), ['Descargar', 'Abrir']);
  await act(async () => { buttons()[1]!.click(); });
  assert.equal(location.hash, '#/session/s1/document?doc=r1', 'it opens the copy');
});

test('the first question fails: asked again, the copy comes, and the original is never read', async () => {
  let n = 0;
  server.routes['GET /api/deliverables/shown'] = () => (++n < 3 ? fails() : new Response(JSON.stringify({ copy: copy() }), { headers: { 'content-type': 'application/json' } }));
  await draw(card('.battuta-tmp/informe.pdf', { copyId: 'r1' }));
  await settled(() => n >= 3, 'the third question');
  await flush();
  assert.equal(n, 3);
  assert.equal(original().length, 0);
  assert.deepEqual(buttons().map((b) => b.textContent), ['Descargar', 'Abrir']);
});

test('every question fails: it says the copy could not be loaded, with «Reintentar», never «ya no está»', async () => {
  server.routes['GET /api/deliverables/shown'] = fails;
  await draw(card('.battuta-tmp/informe.pdf', { copyId: 'r1' }));
  // The first question and one more for each wait.
  await settled(() => server.to('GET /api/deliverables/shown').length >= 4 && !!box.querySelector('.shown-problem'), 'every question asked');
  await flush();
  assert.equal(server.to('GET /api/deliverables/shown').length, 4);
  assert.equal(original().length, 0);
  assert.doesNotMatch(box.textContent ?? '', /ya no está/);
  assert.match(box.querySelector('.shown-problem')?.textContent ?? '', /No se pudo cargar la copia/);
  const retry = buttons().find((b) => b.textContent === 'Reintentar')!;
  server.routes['GET /api/deliverables/shown'] = { copy: copy() };
  await act(async () => { retry.click(); });
  await flush();
  assert.deepEqual(buttons().map((b) => b.textContent), ['Descargar', 'Abrir']);
});

test('a card with a copy that Entregables no longer has (deleted there): said, and the original is not read instead', async () => {
  server.routes['GET /api/deliverables/shown'] = { copy: null };
  await draw(card('.battuta-tmp/informe.pdf', { copyId: 'r1' }));
  assert.equal(original().length, 0);
  assert.match(box.querySelector('.shown-problem')?.textContent ?? '', /La copia ya no está en Entregables/);
  assert.equal(buttons().length, 0);
});

test('Entregables off: a card that names its copy reads the original, as one without a copy, and says nothing of a lost copy', async () => {
  appState.value = stateOf({ lang: 'es', modules: { on: [] } as unknown as NonNullable<Parameters<typeof stateOf>[0]>['modules'] });
  try {
    server.routes['GET /api/panel/session/s1/fs/meta'] = { size: 12, mtimeMs: 1 };
    await draw(card('out/informe.pdf', { copyId: 'r1' }));
    assert.equal(server.to('GET /api/deliverables/shown').length, 0);
    assert.equal(server.to('GET /api/panel/session/s1/fs/meta').length, 1);
    assert.equal(box.querySelector('.shown-problem'), null);
    assert.deepEqual(buttons().map((b) => b.textContent), ['Descargar', 'Abrir']);
  } finally { appState.value = stateOf({ lang: 'es' }); }
});

test('not kept (a secret, too big, a failure): it never asks for a copy, says why, and reads the original', async () => {
  for (const [why, said] of [['secret', /parece guardar una clave/], ['too-big', /más de 50 MB/], ['failed', /no pudo copiarlo/]] as const) {
    await act(async () => { render(null, box); });
    server.calls.length = 0;
    server.routes['GET /api/panel/session/s1/fs/meta'] = { size: 12, mtimeMs: 1 };
    await draw(card('out/informe.pdf', { notKept: why }));
    assert.equal(server.to('GET /api/deliverables/shown').length, 0, why);
    assert.match(box.querySelector('.shown-copy-note')?.textContent ?? '', said, why);
    assert.equal(server.to('GET /api/panel/session/s1/fs/meta').length, 1, why);
  }
});

test('without a copy, the original is looked for where it was shown, even after the session moved to another folder', async () => {
  projects.value = [{ id: 'p1', path: '/w/p', name: 'p', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 1 }];
  try {
    server.routes['GET /api/deliverables/shown'] = { copy: null };
    server.routes['GET /api/panel/project/p1/fs/meta'] = { size: 12, mtimeMs: 1 };
    // Shown from /w/p as out/informe.pdf; the session is now in /w/p/sub.
    await draw(card('out/informe.pdf', { where: '/w/p/out/informe.pdf' }), '/w/p/sub');
    assert.equal(server.to('GET /api/deliverables/shown')[0]!.query.get('path'), '/w/p/out/informe.pdf');
    assert.equal(server.to('GET /api/panel/project/p1/fs/meta')[0]?.query.get('path'), 'out/informe.pdf');
    assert.equal(server.calls.filter((c) => c.path.startsWith('/api/panel/session/')).length, 0, 'never under the new folder');
    assert.doesNotMatch(box.textContent ?? '', /ya no está/);
  } finally { projects.value = []; }
});

test('a refusal (4xx) is an answer: not asked again, the card says it could not load the copy, with «Reintentar»', async () => {
  server.routes['GET /api/deliverables/shown'] = () => new Response(JSON.stringify({ error: 'bad-query' }), { status: 400, headers: { 'content-type': 'application/json' } });
  await draw(card('.battuta-tmp/informe.pdf', { copyId: 'r1' }));
  await flush();
  assert.equal(server.to('GET /api/deliverables/shown').length, 1, 'asked once');
  assert.match(box.querySelector('.shown-problem')?.textContent ?? '', /No se pudo cargar la copia/);
  assert.ok(buttons().some((b) => b.textContent === 'Reintentar'));
});

test('back online after every question failed: asked again, and the copy comes', async () => {
  const { connection } = await import('../web/src/store.ts');
  server.routes['GET /api/deliverables/shown'] = fails;
  await draw(card('.battuta-tmp/informe.pdf', { copyId: 'r1' }));
  await settled(() => server.to('GET /api/deliverables/shown').length >= 4 && !!box.querySelector('.shown-problem'), 'every question asked');
  assert.match(box.querySelector('.shown-problem')?.textContent ?? '', /No se pudo cargar la copia/);
  server.routes['GET /api/deliverables/shown'] = { copy: copy() };
  await act(async () => { connection.value = { kind: 'lost', retryIn: 1 }; });
  await act(async () => { connection.value = { kind: 'open' }; });
  await flush();
  assert.deepEqual(buttons().map((b) => b.textContent), ['Descargar', 'Abrir']);
});

test('an old card without the copy line: after a failure it reads the original, and asks again when back online', async () => {
  const { connection } = await import('../web/src/store.ts');
  server.routes['GET /api/deliverables/shown'] = fails;
  server.routes['GET /api/panel/session/s1/fs/meta'] = { size: 12, mtimeMs: 1 };
  await draw(card('out/informe.pdf'));
  await settled(() => server.to('GET /api/deliverables/shown').length >= 4 && server.to('GET /api/panel/session/s1/fs/meta').length >= 1, 'every question asked, and the original read');
  await flush();
  assert.equal(server.to('GET /api/panel/session/s1/fs/meta').length, 1, 'the original meanwhile');
  server.routes['GET /api/deliverables/shown'] = { copy: copy() };
  await act(async () => { connection.value = { kind: 'lost', retryIn: 1 }; });
  await act(async () => { connection.value = { kind: 'open' }; });
  await flush();
  await act(async () => { buttons().find((b) => b.textContent === 'Abrir')!.click(); });
  assert.equal(location.hash, '#/session/s1/document?doc=r1', 'its copy once it answers');
});

test('a copy deleted from Entregables and still in the trash: said, with the way to the trash', async () => {
  server.routes['GET /api/deliverables/shown'] = { copy: null, inTrash: true };
  await draw(card('.battuta-tmp/informe.pdf', { copyId: 'r1' }));
  assert.match(box.querySelector('.shown-problem')?.textContent ?? '', /papelera de Battuta; puedes recuperarla/);
  assert.equal(original().length, 0);
  await act(async () => { buttons().find((b) => b.textContent === 'Ver la papelera')!.click(); });
  assert.equal(location.hash, '#/settings/trash');
});

test('without a copy, the original is read only from the session\'s folder or its own project, never another of the person\'s', async () => {
  projects.value = [
    { id: 'p1', path: '/w/p', name: 'p', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 1 },
    { id: 'p2', path: '/w/otro', name: 'otro', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 1 },
  ];
  try {
    server.routes['GET /api/deliverables/shown'] = { copy: null };
    await draw(card('informe.pdf', { where: '/w/otro/informe.pdf' }));
    assert.equal(original().length, 0, 'another project is never read');
    assert.match(box.textContent ?? '', /no se puede abrir desde aquí/);
  } finally { projects.value = []; }
});

test('a card from a wrapping call (OpenCode\'s execute) opens only a copy its session kept, never an original', async () => {
  const wrapped = (o: { copyId?: string; notKept?: 'secret' } = {}) => {
    const c = card('.battuta-tmp/informe.pdf', o);
    return { ...c, input: { ...c.input, via: 'execute' } };
  };
  server.routes['GET /api/panel/session/s1/fs/meta'] = { size: 12, mtimeMs: 1 };
  server.routes['GET /api/panel/session/s1/fs/raw'] = () => new Response(new Uint8Array([1]), { headers: { 'content-type': 'application/pdf' } });
  // Its copy found: that copy.
  server.routes['GET /api/deliverables/shown'] = { copy: copy() };
  await draw(wrapped({ copyId: 'r1' }));
  await act(async () => { buttons().find((b) => b.textContent === 'Abrir')!.click(); });
  assert.equal(location.hash, '#/session/s1/document?doc=r1');
  // No copy of this session with that id, or none named: nothing is opened, the original is never read.
  for (const o of [{ copyId: 'r9' }, {}]) {
    await act(async () => { render(null, box); });
    server.calls.length = 0;
    server.routes['GET /api/deliverables/shown'] = { copy: null };
    await draw(wrapped(o));
    assert.equal(original().length, 0, JSON.stringify(o));
    assert.equal(buttons().filter((b) => b.textContent === 'Abrir' || b.textContent === 'Descargar').length, 0, JSON.stringify(o));
  }
  // Not kept (a secret): it says why, and opens nothing.
  await act(async () => { render(null, box); });
  server.calls.length = 0;
  await draw(wrapped({ notKept: 'secret' }));
  assert.equal(original().length, 0);
  assert.match(box.querySelector('.shown-copy-note')?.textContent ?? '', /parece guardar una clave/);
  assert.equal(buttons().length, 0);
});
