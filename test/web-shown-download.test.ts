import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { SHOW_FILE_TOOL, shownLine } from '../src/shared/show-file.ts';

/**
 * «Descargar» on a `show_file` card: the file is saved from the chat, one step, with
 * the name it has, using the bytes the viewer serves. Drawn in jsdom against a fake server;
 * made-up files only.
 */
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ShownFileCard } = await import('../web/src/components/ShownFileCard.tsx');
const { toast } = await import('../web/src/toast.ts');
appState.value = stateOf({ lang: 'es' });

let urls = 0;
URL.createObjectURL = () => `blob:http://127.0.0.1/${++urls}`;
URL.revokeObjectURL = () => {};
// What the browser would save, captured instead of navigated.
const saved: string[] = [];
const click = HTMLAnchorElement.prototype.click;
HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) { saved.push(this.download); };

const box = document.createElement('div');
document.body.append(box);
async function flush() { for (let i = 0; i < 4; i++) await act(async () => { await settle(); }); }
afterEach(async () => { await act(async () => { render(null, box); }); saved.length = 0; server.calls.length = 0; });
test.after(() => { HTMLAnchorElement.prototype.click = click; });

const card = (name: string, caption = '') => ({
  kind: 'tool' as const, id: 't1', name: SHOW_FILE_TOOL, input: { path: name, caption }, running: false,
  result: { text: `${shownLine({ scope: 'session', kind: 'pdf', size: 12, path: name })}\nshown`, isError: false },
});

test('a file card has «Descargar» beside «Ver», and saves the bytes with its name', async () => {
  server.routes['GET /api/panel/session/s1/fs/meta'] = { size: 12, mtimeMs: 1 };
  server.routes['GET /api/panel/session/s1/fs/raw'] = () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'application/pdf' } });
  await act(async () => { render(h(ShownFileCard, { item: card('out/informe.pdf'), cwd: '/w/p', projectPath: '/w/p', sessionId: 's1' }), box); });
  await flush();
  const buttons = [...box.querySelectorAll<HTMLButtonElement>('.shown-foot button')];
  assert.deepEqual(buttons.map((b) => b.textContent), ['Descargar', 'Abrir'], 'both, download first');
  await act(async () => { buttons[0]!.click(); });
  await flush();
  assert.equal(server.to('GET /api/panel/session/s1/fs/raw').length, 1, 'the viewer’s own route, the same bytes');
  assert.equal(server.to('GET /api/panel/session/s1/fs/raw')[0]!.query.get('path'), 'out/informe.pdf');
  assert.deepEqual(saved, ['informe.pdf'], 'saved with the file’s name');
});

test('a file gone from the folder shows no buttons, so no download that would fail', async () => {
  server.routes['GET /api/panel/session/s1/fs/meta'] = () => new Response(JSON.stringify({ error: 'not-found' }), { status: 404, headers: { 'content-type': 'application/json' } });
  await act(async () => { render(h(ShownFileCard, { item: card('out/ido.pdf'), cwd: '/w/p', projectPath: '/w/p', sessionId: 's1' }), box); });
  await flush();
  assert.equal(box.querySelectorAll('.shown-foot button').length, 0);
  assert.match(box.textContent ?? '', /ya no está/);
});

test('a download that fails for another reason says why instead of doing nothing', async () => {
  server.routes['GET /api/panel/session/s1/fs/meta'] = { size: 60 * 1024 * 1024, mtimeMs: 1 };
  server.routes['GET /api/panel/session/s1/fs/raw'] = () => new Response(JSON.stringify({ error: 'too-big' }), { status: 413, headers: { 'content-type': 'application/json' } });
  await act(async () => { render(h(ShownFileCard, { item: card('out/enorme.pdf'), cwd: '/w/p', projectPath: '/w/p', sessionId: 's1' }), box); });
  await flush();
  await act(async () => { box.querySelector<HTMLButtonElement>('.shown-foot button')!.click(); });
  await flush();
  assert.ok(toast.value?.text, 'a message, not a dead button');
  assert.equal(box.querySelectorAll('.shown-foot button').length, 2, 'the card stays usable');
  toast.value = null;
});
