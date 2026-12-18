import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf } from './web-dom.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import type { LinkedAnswer } from '../src/shared/api.ts';

/**
 * A document or a picture an answer names (a link, a path) opens the original while it is there, and
 * the copy Battuta kept at the end of the turn once it is gone, saying so; with neither, the chat says
 * it. A picture of the answer is drawn in the chat the same way. Code still opens in Ficheros at once.
 * Drawn in jsdom against a fake server; made-up files.
 */
const server = fakeServer();
const { appState, openFile } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ChatView } = await import('../web/src/components/chat/index.ts');
const { toast } = await import('../web/src/toast.ts');
appState.value = stateOf({ lang: 'es' });
URL.createObjectURL = () => 'blob:http://127.0.0.1/1';
// Every picture in view at once: what is read when it comes into view is read here.
class InView { private readonly cb: IntersectionObserverCallback; constructor(cb: IntersectionObserverCallback) { this.cb = cb; } observe(el: Element) { this.cb([{ isIntersecting: true, target: el } as IntersectionObserverEntry], this as unknown as IntersectionObserver); } unobserve() {} disconnect() {} }
(globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = InView;
URL.revokeObjectURL = () => {};

const box = document.createElement('div');
document.body.append(box);
async function flush() { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); }
async function draw(items: ChatItem[]) {
  await act(async () => { render(h(ChatView, { items, cwd: '/w/p', projectPath: '/w/p', sessionId: 's1', asks: [], model: 'Opus' }), box); });
  await flush();
}
afterEach(async () => {
  await act(async () => { render(null, box); });
  location.hash = '';
  openFile.value = null;
  toast.value = null;
  server.calls.length = 0;
  for (const k of Object.keys(server.routes)) if (k.includes('/api/deliverables/linked') || k.includes('/api/panel/')) delete server.routes[k];
});
const answer = (text: string, streaming = false): ChatItem => ({ kind: 'assistant', id: 'msg_1#0', text, streaming });
const refs = () => Array.from(box.querySelectorAll<HTMLButtonElement>('.msg.assistant .path-ref'));
const copy: NonNullable<LinkedAnswer['copy']> = { id: 'l1', open: { kind: 'deliverable', id: 'p', path: '2026-11-21 informe.md' }, downloadName: 'informe.md', projectPath: '/w/p' };
const toastText = () => toast.value?.text ?? '';

test('the original is there: it opens in Ficheros, where it was when the answer named it', async () => {
  server.routes['GET /api/deliverables/linked'] = { at: '/w/p/.battuta-tmp/informe.md', exists: true, copy } satisfies LinkedAnswer;
  await draw([answer('Mira [el informe](.battuta-tmp/informe.md).')]);
  await act(async () => { refs()[0]!.click(); });
  await flush();
  const q = server.to('GET /api/deliverables/linked')[0]!.query;
  assert.deepEqual([q.get('sessionId'), q.get('msg'), q.get('ref')], ['s1', 'msg_1', '.battuta-tmp/informe.md']);
  assert.deepEqual(openFile.value && { path: openFile.value.path, to: openFile.value.to }, { path: '.battuta-tmp/informe.md', to: 'session:s1' });
  assert.doesNotMatch(location.hash, /document\?doc=/);
});

test('the original is gone: its copy of the end of the turn opens in the viewer, and the chat says so', async () => {
  server.routes['GET /api/deliverables/linked'] = { at: '/w/p/.battuta-tmp/informe.md', exists: false, copy } satisfies LinkedAnswer;
  await draw([answer('Mira `.battuta-tmp/informe.md`.')]);
  await act(async () => { refs()[0]!.click(); });
  await flush();
  assert.equal(location.hash, '#/session/s1/document?doc=l1');
  assert.equal(openFile.value === null || !!openFile.value.to?.startsWith('deliverable:'), true, 'never the original in Ficheros');
  assert.match(toastText(), /El fichero ya no está; esta es la copia de cuando se escribió/);
});

test('neither the original nor a copy: the chat says so, with why when it is known', async () => {
  server.routes['GET /api/deliverables/linked'] = { at: null, exists: false, copy: null, why: 'too-big' } satisfies LinkedAnswer;
  await draw([answer('Mira `.battuta-tmp/enorme.pdf`.')]);
  await act(async () => { refs()[0]!.click(); });
  await flush();
  assert.match(toastText(), /Este fichero ya no existe y Battuta no guardó copia/);
  assert.match(toastText(), /más de 20 MB/);
  assert.equal(openFile.value, null);
});

test('Entregables off, or no answer: the link opens as before, in Ficheros', async () => {
  server.routes['GET /api/deliverables/linked'] = () => new Response(JSON.stringify({ error: 'module_disabled', module: 'deliverables' }), { status: 404, headers: { 'content-type': 'application/json' } });
  await draw([answer('Mira [el informe](.battuta-tmp/informe.md).')]);
  await act(async () => { refs()[0]!.click(); });
  await flush();
  assert.deepEqual(openFile.value && { path: openFile.value.path, to: openFile.value.to }, { path: '.battuta-tmp/informe.md', to: 'session:s1' });
});

test('code opens in Ficheros at once, without asking for a copy', async () => {
  await draw([answer('El fallo está en `src/app.ts:42`.')]);
  await act(async () => { refs()[0]!.click(); });
  assert.deepEqual(openFile.value, { path: 'src/app.ts', line: 42, to: 'session:s1' });
  assert.equal(server.to('GET /api/deliverables/linked').length, 0);
});

test('a picture of the answer is drawn in the chat: from the original, else from its copy, else its name and why', async () => {
  server.routes['GET /api/deliverables/linked'] = { at: '/w/p/.battuta-tmp/g.png', exists: true, copy } satisfies LinkedAnswer;
  server.routes['GET /api/panel/session/s1/fs/view'] = () => new Response(new Uint8Array([137, 80]), { headers: { 'content-type': 'image/png' } });
  await draw([answer('La ![gráfica](.battuta-tmp/g.png).')]);
  assert.equal(server.to('GET /api/panel/session/s1/fs/view')[0]?.query.get('path'), '.battuta-tmp/g.png');
  assert.equal(box.querySelector<HTMLImageElement>('.msg.assistant img')?.getAttribute('src'), 'blob:http://127.0.0.1/1');
  await act(async () => { render(null, box); });
  server.routes['GET /api/deliverables/linked'] = { at: '/w/p/.battuta-tmp/g.png', exists: false, copy: { ...copy, open: { kind: 'deliverable', id: 'p', path: '2026-11-21 g.png' } } } satisfies LinkedAnswer;
  server.routes['GET /api/panel/deliverable/p/fs/view'] = () => new Response(new Uint8Array([137, 80]), { headers: { 'content-type': 'image/png' } });
  await draw([answer('La ![gráfica](.battuta-tmp/g.png).')]);
  assert.equal(server.to('GET /api/panel/deliverable/p/fs/view')[0]?.query.get('path'), '2026-11-21 g.png');
  assert.ok(box.querySelector('.msg.assistant img[src]'));
  await act(async () => { render(null, box); });
  server.routes['GET /api/deliverables/linked'] = { at: null, exists: false, copy: null } satisfies LinkedAnswer;
  await draw([answer('La ![gráfica](.battuta-tmp/g.png).')]);
  assert.equal(box.querySelector('.msg.assistant img'), null);
  assert.match(box.querySelector('.msg.assistant .doc-img-missing')?.textContent ?? '', /gráfica/);
});

test('while the answer is being written nothing is asked: it is text until it is finished', async () => {
  await draw([answer('La ![gráfica](.battuta-tmp/g.png) y [el informe](.battuta-tmp/informe.md).', true)]);
  assert.equal(server.to('GET /api/deliverables/linked').length, 0);
});

test('a picture is read by itself only from the session\'s folder or its own project, never another of the person\'s', async () => {
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [{ id: 'p2', path: '/w/otro', name: 'otro', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 1 }];
  try {
    server.routes['GET /api/deliverables/linked'] = { at: '/w/otro/g.png', exists: true, copy: null } satisfies LinkedAnswer;
    await draw([answer('La ![gráfica](/w/otro/g.png).')]);
    assert.equal(server.calls.filter((c) => c.path.startsWith('/api/panel/project/')).length, 0);
    assert.ok(box.querySelector('.msg.assistant .doc-img-missing'));
  } finally { projects.value = []; }
});

test('a file the server cannot tell about (another project, outside): it opens as before, never «it no longer exists»', async () => {
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [{ id: 'p2', path: '/w/otro', name: 'otro', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 1 }];
  try {
    server.routes['GET /api/deliverables/linked'] = { at: '/w/otro/informe.md', exists: false, copy: null, reason: 'outside' } satisfies LinkedAnswer;
    await draw([answer('Mira `/w/otro/informe.md`.')]);
    await act(async () => { refs()[0]!.click(); });
    await flush();
    assert.deepEqual(openFile.value && { path: openFile.value.path, to: openFile.value.to }, { path: 'informe.md', to: 'project:p2' }, 'in the project that holds it, by Ficheros\' rules');
    assert.doesNotMatch(toastText(), /ya no existe/);
  } finally { projects.value = []; }
});

test('the same picture twice in an answer: one question and one read', async () => {
  server.routes['GET /api/deliverables/linked'] = { at: '/w/p/.battuta-tmp/g.png', exists: true, copy } satisfies LinkedAnswer;
  server.routes['GET /api/panel/session/s1/fs/view'] = () => new Response(new Uint8Array([137, 80]), { headers: { 'content-type': 'image/png' } });
  await draw([answer('Antes ![g](.battuta-tmp/g.png) y después ![g](.battuta-tmp/g.png).')]);
  assert.equal(server.to('GET /api/deliverables/linked').length, 1);
  assert.equal(server.to('GET /api/panel/session/s1/fs/view').length, 1);
  assert.equal(box.querySelectorAll('.msg.assistant img[src]').length, 2);
});

test('a path found nowhere, never seen by Battuta: the chat says it is not found, never that it «no longer» exists', async () => {
  server.routes['GET /api/deliverables/linked'] = { at: '/w/p/research/referencia/catalogo.md', exists: false, copy: null, reason: 'not-found' } satisfies LinkedAnswer;
  await draw([answer('Listo: `research/referencia/catalogo.md`.')]);
  await act(async () => { refs()[0]!.click(); });
  await flush();
  assert.match(toastText(), /No se encuentra «research\/referencia\/catalogo.md»/);
  assert.doesNotMatch(toastText(), /ya no existe/);
  assert.equal(openFile.value, null);
});

test('a path found in another project of the person\'s: it opens there', async () => {
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [{ id: 'p9', path: '/w/research', name: 'research', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 1 }];
  try {
    server.routes['GET /api/deliverables/linked'] = { at: '/w/research/referencia/catalogo.md', exists: true, copy: null } satisfies LinkedAnswer;
    await draw([answer('Listo: `research/referencia/catalogo.md`.')]);
    await act(async () => { refs()[0]!.click(); });
    await flush();
    assert.deepEqual(openFile.value && { path: openFile.value.path, to: openFile.value.to }, { path: 'referencia/catalogo.md', to: 'project:p9' });
  } finally { projects.value = []; }
});

test('a path found in more than one project of the person\'s: no guess, the chat says where it is', async () => {
  server.routes['GET /api/deliverables/linked'] = { at: null, exists: false, copy: null, reason: 'ambiguous', places: ['/w/research/a.md', '/x/research/a.md'] } satisfies LinkedAnswer;
  await draw([answer('Listo: `research/a.md`.')]);
  await act(async () => { refs()[0]!.click(); });
  await flush();
  assert.match(toastText(), /está en más de un proyecto/);
  assert.match(toastText(), /\/w\/research\/a\.md/);
  assert.match(toastText(), /\/x\/research\/a\.md/);
  assert.equal(openFile.value, null);
});

test('a file with a card in the same turn: the link opens the card\'s copy, as the card does, also while the original is there', async () => {
  server.routes['GET /api/deliverables/linked'] = { at: '/w/p/.battuta-tmp/informe.md', exists: true, copy, card: true } satisfies LinkedAnswer;
  await draw([answer('Mira [el informe](.battuta-tmp/informe.md).')]);
  await act(async () => { refs()[0]!.click(); });
  await flush();
  assert.equal(location.hash, '#/session/s1/document?doc=l1');
  assert.equal(openFile.value === null || !!openFile.value.to?.startsWith('deliverable:'), true, 'never the original in Ficheros');
  assert.equal(toastText(), '', 'nothing to say: it is what the card opens');
});

test('a card\'s copy in the trash, the original gone: the link says so as the card does, never that it no longer exists', async () => {
  server.routes['GET /api/deliverables/linked'] = { at: '/w/p/.battuta-tmp/informe.md', exists: false, copy: null, inTrash: true } satisfies LinkedAnswer;
  await draw([answer('Mira [el informe](.battuta-tmp/informe.md).')]);
  await act(async () => { refs()[0]!.click(); });
  await flush();
  assert.match(toastText(), /La copia está en la papelera de Battuta/);
  assert.doesNotMatch(location.hash, /document\?doc=/);
});
