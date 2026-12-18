import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, failure, settle, stateOf, summaryOf, text, button, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { SHOW_FILE_TOOL, shownLine } from '../src/shared/show-file.ts';
import type { DeliverableRow } from '../src/shared/api.ts';

/**
 * Entregables in Bandeja › Te toca: a finished turn is one row, with what it showed inside it in the
 * chat, and files whose turn is gone have a row of their own in «Para ver»; their detail opens,
 * sets aside, finishes and discards them; «Para luego» waits without counting and «Ya está con
 * todas» takes files too. Drawn in jsdom against a fake server, Spanish fixed; made-up sessions and
 * files only.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'GET /api/deliverables': { delivered: [], deliveredTotal: 0, suggested: [], projects: [] } });
const { appState, t, now } = await import('../web/src/store.ts');
const { sessions, counts, projects } = await import('../web/src/sessions.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { toast } = await import('../web/src/toast.ts');
const { userActed } = await import('../web/src/user-acted.ts');
const { pendingDeliverables, loadPendingDeliverables, deliverableShown } = await import('../web/src/deliverables-turn.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { InboxWorkspace } = await import('../web/src/inbox/index.ts');
const { SessionsWorkspace } = await import('../web/src/screens/SessionsWorkspace.tsx');
const { ShownFileCard } = await import('../web/src/components/ShownFileCard.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
async function draw(node: ReturnType<typeof h> = h(InboxWorkspace, {})) {
  await act(async () => { render(null, box); });
  await act(async () => { render(node, box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
async function clear() { await act(async () => { render(null, box); }); }
async function settled() { for (let i = 0; i < 3; i++) await act(async () => { await settle(); }); }

const NOW = new Date(2026, 10, 13, 9, 0, 0).getTime();
const doc = (id: string, sessionId: string, state: DeliverableRow['state'], at: number, over: Partial<DeliverableRow> = {}): DeliverableRow => ({
  id, marked: true, path: `/w/demo/out/${id}.md`, rel: `out/${id}.md`, kind: 'file', at, caption: `El ${id}`,
  origin: 'session', sessionId, sessionName: sessionId, handedOut: null, routineId: null, routineName: null,
  projectPath: '/w/demo', exists: true, kept: true, notKept: null, state,
  open: { kind: 'deliverable', id: 'demo', path: `2026-11-13 ${id}.md` }, ...over,
});

function world(rows: DeliverableRow[]) {
  now.value = NOW;
  location.hash = '#/your-turn';
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  projects.value = [{ id: 'p1', path: '/w/demo', name: 'demo' } as (typeof projects.value)[number]];
  sessions.value = [
    summaryOf({ id: 'acabo', name: 'ya-acabo', unseen: true, lastTurnOk: true, lastTurnAt: NOW - 30_000, updatedAt: NOW - 30_000, lastText: 'Te dejo el informe.' }),
    summaryOf({ id: 'vista', name: 'ya-vista', lastTurnOk: true, lastTurnAt: NOW - 60_000, updatedAt: NOW - 60_000 }),
    summaryOf({ id: 'aparte', name: 'la-aparte', unansweredSince: NOW - 20_000, lastTurnOk: true, lastTurnAt: NOW - 21_000, lastText: '¿Lo subo?' }),
  ];
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [], later: [] };
  pendingDeliverables.value = rows;
  server.routes['POST /api/deliverables/state'] = (c: { body: unknown }) => ({ before: ((c.body as { ids?: string[] }).ids ?? ['x']).map((id) => ({ id, state: 'new' })) });
  server.routes['POST /api/deliverables/state/restore'] = () => undefined;
}
const block = (name: 'waiting' | 'see' | 'later') =>
  box.querySelector(`[aria-label="${name === 'waiting' ? tr('yourTurn.blockWaiting') : name === 'see' ? tr('yourTurn.blockSee') : tr('yourTurn.blockLater')}"]`);
const rowsIn = (name: 'waiting' | 'see' | 'later') => [...(block(name)?.querySelectorAll('.ds-row') ?? [])];
const rowOf = (name: 'waiting' | 'see' | 'later', has: string) => rowsIn(name).find((c) => text(c).includes(has))!;
const stateCalls = () => server.to('POST /api/deliverables/state').map((c) => c.body);

test('what a session showed goes with the row of its finished turn: one row per session, counted once', async () => {
  world([doc('informe', 'acabo', 'new', NOW - 31_000), doc('grafico', 'acabo', 'new', NOW - 32_000)]);
  await draw();
  assert.equal(rowsIn('see').length, 1, 'one row, not three');
  const row = rowOf('see', 'ya-acabo');
  assert.ok(row);
  assert.match(text(row.querySelector('.ds-row-sub')), new RegExp(tr('yourTurn.leftFiles', { name: 'informe.md', n: 1 })), 'its row names what it left');
  assert.equal(counts.value.toSee, 1, 'the row counts once, with its files');
  await clear();
});

test('a finished turn opened from Te toca and left without an answer goes to «Para luego» with its files; never a second row', async () => {
  world([doc('informe', 'acabo', 'new', NOW - 31_000)]);
  userActed.value = true;
  server.routes['POST /api/sessions/acabo/seen'] = { before: null, unanswered: null };
  server.routes['GET /api/sessions/*'] = (c: { path: string }) => ({ summary: sessions.value.find((s) => s.id === c.path.split('/').pop()) ?? summaryOf({ id: 'x' }), items: [], seq: 1 });
  await draw();
  await act(async () => { (rowOf('see', 'ya-acabo') as HTMLButtonElement).click(); });
  await settled();
  const seeChat = [...box.querySelectorAll<HTMLButtonElement>('.bt-session-turn button')].find((b) => text(b) === tr('inbox.seeChat'))!;
  await act(async () => { seeChat.click(); });
  await settled();
  await clear();
  await draw(h(SessionsWorkspace, {}));
  server.calls.length = 0;
  await clear();
  await settled();
  assert.deepEqual(server.to('POST /api/sessions/acabo/seen').map((c) => c.body), [{ left: true }]);
  assert.deepEqual(stateCalls(), [{ ids: ['informe'], action: 'later' }], 'its file goes with it');
});

test('two clicks on the open row leave nothing behind: a later visit from elsewhere is seen, never set aside', async () => {
  world([]);
  userActed.value = true;
  server.routes['POST /api/sessions/acabo/seen'] = { before: null, unanswered: null };
  server.routes['GET /api/sessions/*'] = (c: { path: string }) => ({ summary: sessions.value.find((s) => s.id === c.path.split('/').pop()) ?? summaryOf({ id: 'x' }), items: [], seq: 1 });
  await draw();
  await act(async () => { (rowOf('see', 'ya-acabo') as HTMLButtonElement).click(); });
  await settled();
  await act(async () => { (rowOf('see', 'ya-acabo') as HTMLButtonElement).click(); });
  await settled();
  await clear();
  await settled();
  // Days later, the same session finishes again and is opened by its address.
  location.hash = '#/session/acabo';
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await draw(h(SessionsWorkspace, {}));
  await settled();
  server.calls.length = 0;
  await clear();
  await settled();
  assert.deepEqual(server.to('POST /api/sessions/acabo/seen').map((c) => c.body), [{}]);
});

test('a finished turn looked at from anywhere else is seen, with its files, and never goes to «Para luego»', async () => {
  world([doc('informe', 'acabo', 'new', NOW - 31_000)]);
  userActed.value = true;
  server.routes['POST /api/sessions/acabo/seen'] = { before: null, unanswered: null };
  server.routes['GET /api/sessions/*'] = (c: { path: string }) => ({ summary: sessions.value.find((s) => s.id === c.path.split('/').pop()) ?? summaryOf({ id: 'x' }), items: [], seq: 1 });
  // Opened by its address (Sesiones, a link), not from a row of Te toca.
  location.hash = '#/session/acabo';
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await draw(h(SessionsWorkspace, {}));
  await settled();
  server.calls.length = 0;
  await clear();
  await settled();
  assert.deepEqual(server.to('POST /api/sessions/acabo/seen').map((c) => c.body), [{}], 'seen, not set aside');
  assert.deepEqual(stateCalls(), [{ ids: ['informe'], action: 'glimpsed' }], 'its file is seen with it, still new in Entregables');
});

test('a file whose turn row is gone has a row of its own in «Para ver», named by its session, and counts', async () => {
  world([doc('resumen', 'vista', 'new', NOW - 10_000)]);
  await draw();
  assert.equal(rowsIn('see').length, 2, 'the finished turn and this one');
  const row = rowOf('see', 'ya-vista');
  assert.ok(row, 'its own row');
  assert.match(text(row), new RegExp(tr('card.kind.shown')), 'its kind in words');
  assert.equal(counts.value.toSee, 2, 'the turn card and this one');
  await act(async () => { (row as HTMLButtonElement).click(); });
  await settled();
  assert.match(text(box.querySelector('.bt-turn-detail')), /resumen\.md/);
  await clear();
});

test('opening a file from Te toca is seeing it: the section opens it and the state says opened', async () => {
  world([doc('resumen', 'vista', 'new', NOW - 10_000)]);
  await draw();
  await act(async () => { (rowOf('see', 'ya-vista') as HTMLButtonElement).click(); });
  await settled();
  server.calls.length = 0;
  await act(async () => { button(box.querySelector('.bt-turn-detail')!, 'resumen.md').click(); });
  await settled();
  assert.equal(location.hash, '#/deliverables?doc=resumen&from=inbox');
  assert.deepEqual(stateCalls(), [{ ids: ['resumen'], action: 'opened' }]);
  // «Abrir» on its own detail opens the first file the same way.
  server.calls.length = 0;
  await act(async () => { button(box.querySelector('.bt-turn-detail')!, tr('card.open')).click(); });
  await settled();
  assert.deepEqual(stateCalls(), [{ ids: ['resumen'], action: 'opened' }]);
  await clear();
});

test('«Para luego» and «Listo» on a file in «Para ver» move it, and Deshacer puts it back', async () => {
  world([doc('resumen', 'vista', 'new', NOW - 10_000)]);
  server.routes['POST /api/deliverables/state/restore'] = () => undefined;
  await draw();
  await act(async () => { (rowOf('see', 'ya-vista') as HTMLButtonElement).click(); });
  await settled();
  server.calls.length = 0;
  await act(async () => { button(box.querySelector('.bt-turn-detail')!, tr('card.later')).click(); });
  await settled();
  assert.deepEqual(stateCalls(), [{ ids: ['resumen'], action: 'later' }]);
  await act(async () => { await toast.value!.undo!(); });
  assert.deepEqual(server.to('POST /api/deliverables/state/restore')[0]?.body, { items: [{ id: 'resumen', state: 'new' }] });
  server.calls.length = 0;
  await act(async () => { (rowOf('see', 'ya-vista') as HTMLButtonElement).click(); });
  await settled();
  await act(async () => { button(box.querySelector('.bt-turn-detail')!, tr('card.done')).click(); });
  await settled();
  assert.deepEqual(stateCalls(), [{ ids: ['resumen'], action: 'done' }]);
  toast.value = null;
  await clear();
});

test('a file set aside waits in «Para luego» alone; opening it offers «Ya está», which ends it', async () => {
  world([doc('borrador', 'aparte', 'later', NOW - 25_000), doc('tabla', 'vista', 'later', NOW - 50_000)]);
  await draw();
  assert.equal(rowsIn('later').length, 2, 'the chat set aside, and the file alone');
  assert.ok(rowOf('later', 'la-aparte'), 'the chat');
  assert.ok(rowOf('later', 'ya-vista'), 'the file, by its session');
  assert.equal(counts.value.toSee, 1, '«Para luego» is never counted');
  await act(async () => { (rowOf('later', 'ya-vista') as HTMLButtonElement).click(); });
  await settled();
  assert.match(text(box.querySelector('.bt-turn-detail')), /tabla\.md/);
  server.calls.length = 0;
  await act(async () => { button(box.querySelector('.bt-turn-detail')!, tr('card.done')).click(); });
  await settled();
  assert.deepEqual(stateCalls(), [{ ids: ['tabla'], action: 'done' }]);
  toast.value = null;
  await clear();
});

test('«Ya está con todas» takes the files set aside too', async () => {
  world([doc('tabla', 'vista', 'later', NOW - 50_000)]);
  server.routes['POST /api/unanswered/done-all'] = { entries: { aparte: NOW - 20_000 } };
  await draw();
  server.calls.length = 0;
  await act(async () => { button(block('later')!, tr('yourTurn.allDone')).click(); });
  await settled();
  assert.deepEqual(stateCalls(), [{ ids: ['tabla'], action: 'done' }]);
  toast.value = null;
  await clear();
});

test('«Ya está con todas» counts rows, not files: a chat with its files is one, the files of one session alone are one', async () => {
  world([doc('borrador', 'aparte', 'later', NOW - 25_000), doc('tabla', 'vista', 'later', NOW - 50_000), doc('grafico', 'vista', 'later', NOW - 51_000)]);
  server.routes['POST /api/unanswered/done-all'] = { entries: { aparte: NOW - 20_000 } };
  server.routes['POST /api/deliverables/state'] = (c: { body: unknown }) => ({ before: (c.body as { ids: string[] }).ids.map((id) => ({ id, state: 'later' })) });
  await draw();
  assert.equal(rowsIn('later').length, 2);
  await act(async () => { button(block('later')!, tr('yourTurn.allDone')).click(); });
  await settled();
  assert.equal(toast.value?.text, tr('yourTurn.laterAllToast', { n: 2 }), 'two rows left «Para luego»');
  toast.value = null;
  await clear();
});

test('a move that fails leaves the file set aside and says so', async () => {
  world([doc('tabla', 'vista', 'later', NOW - 50_000)]);
  server.routes['POST /api/deliverables/state'] = () => failure(500, 'boom');
  await draw();
  await act(async () => { (rowOf('later', 'ya-vista') as HTMLButtonElement).click(); });
  await settled();
  server.calls.length = 0;
  await act(async () => { button(box.querySelector('.bt-turn-detail')!, tr('card.done')).click(); });
  await settled();
  assert.deepEqual(server.to('POST /api/deliverables/state').length, 1);
  assert.match(toast.value?.text ?? '', /boom/, 'the failure is said');
  assert.match(text(box.querySelector('.bt-turn-detail')), /tabla\.md/, 'the file stays');
  toast.value = null;
  await clear();
});

test('a file in «Para ver» opens a detail with all its files', async () => {
  world(['a', 'b', 'c', 'd', 'e'].map((id, i) => doc(id, 'vista', 'new', NOW - 10_000 - i)));
  await draw();
  await act(async () => { (rowOf('see', 'ya-vista') as HTMLButtonElement).click(); });
  await settled();
  const detail = box.querySelector('.bt-turn-detail')!;
  assert.equal(detail.querySelectorAll('.bt-turn-file-row').length, 5);
  assert.equal([...detail.querySelectorAll('button')].filter((b) => text(b).startsWith('Ver ')).length, 0, 'nothing hidden behind «Ver más»');
  await clear();
});

test('J/K reach the «Entregó» row and its detail opens the first file in the section', async () => {
  world([doc('resumen', 'vista', 'new', NOW - 10_000)]);
  sessions.value = [
    summaryOf({ id: 'pide', name: 'pide-permiso', state: 'requires_action', asks: [{ id: 'a1', ask: 'permission', toolName: 'Bash', input: { command: 'npm test' }, createdAt: NOW - 50_000 } as never], updatedAt: NOW - 50_000 }),
    ...sessions.value,
  ];
  server.routes['POST /api/sessions/pide/answer'] = () => undefined;
  await draw();
  const press = async (key: string) => { await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); }); await settled(); };
  // The permission first; J moves to «Para ver», where the «Entregó» row is, and opens its detail.
  await press('j');
  await press('j');
  const detail = box.querySelector('.bt-turn-detail')!;
  assert.match(text(detail), /resumen\.md/);
  server.calls.length = 0;
  await act(async () => { button(detail, tr('card.open')).click(); });
  await settled();
  assert.equal(location.hash, '#/deliverables?doc=resumen&from=inbox', 'its first file, in the section');
  assert.deepEqual(stateCalls(), [{ ids: ['resumen'], action: 'opened' }]);
  await clear();
});

test('«Descartar» is there and optional: it says it leaves every session that showed it for 7 days in the trash, with Deshacer', async () => {
  world([doc('resumen', 'vista', 'new', NOW - 10_000)]);
  server.routes['POST /api/deliverables/remove'] = { trashId: 'tr1', trashIds: ['tr1', 'tr2'] };
  server.routes['POST /api/trash/tr1/restore'] = {};
  server.routes['POST /api/trash/tr2/restore'] = {};
  await draw();
  await act(async () => { (rowOf('see', 'ya-vista') as HTMLButtonElement).click(); });
  await settled();
  const discard = button(box.querySelector('.bt-turn-detail')!, tr('yourTurn.discard'));
  assert.equal(discard.getAttribute('aria-label'), tr('yourTurn.discardLabel', { name: 'resumen.md' }));
  assert.match(tr('yourTurn.discardLabel', { name: 'x' }), /7/, 'the days are said');
  server.calls.length = 0;
  await act(async () => { discard.click(); });
  await settled();
  assert.deepEqual(server.to('POST /api/deliverables/remove')[0]?.body, { id: 'resumen' });
  await act(async () => { await toast.value!.undo!(); });
  assert.deepEqual([server.to('POST /api/trash/tr1/restore').length, server.to('POST /api/trash/tr2/restore').length], [1, 1], 'Deshacer brings back every copy of that content');
  // An immediate Deshacer leaves it exactly as it was: new, back in «Para ver».
  assert.deepEqual(server.to('POST /api/deliverables/state/restore')[0]?.body, { items: [{ id: 'resumen', state: 'new' }] });
  const order = server.calls.map((c) => c.path).filter((p) => p.startsWith('/api/trash/') || p === '/api/deliverables/state/restore');
  assert.equal(order.at(-1), '/api/deliverables/state/restore', 'its state once its copies are back');
  // The texts say the copies of the same content go too.
  assert.match(tr('yourTurn.discardLabel', { name: 'x' }), /otro nombre/);
  toast.value = null;
  await clear();
});

test('Deshacer of «Descartar» with several trash entries: one that fails does not stop the others, and says so', async () => {
  world([doc('resumen', 'vista', 'later', NOW - 10_000)]);
  server.routes['POST /api/deliverables/remove'] = { trashId: 'tr1', trashIds: ['tr1', 'tr2', 'tr3'] };
  server.routes['POST /api/trash/tr1/restore'] = {};
  server.routes['POST /api/trash/tr2/restore'] = () => failure(409, 'place-changed');
  server.routes['POST /api/trash/tr3/restore'] = {};
  await draw();
  await act(async () => { (rowOf('later', 'ya-vista') as HTMLButtonElement).click(); });
  await settled();
  await act(async () => { button(box.querySelector('.bt-turn-detail')!, tr('yourTurn.discard')).click(); });
  await settled();
  server.calls.length = 0;
  await act(async () => { await toast.value!.undo!(); });
  await settled();
  assert.deepEqual(server.calls.filter((c) => c.path.startsWith('/api/trash/')).map((c) => c.path), ['/api/trash/tr1/restore', '/api/trash/tr2/restore', '/api/trash/tr3/restore']);
  assert.deepEqual(server.to('POST /api/deliverables/state/restore')[0]?.body, { items: [{ id: 'resumen', state: 'later' }] }, 'back in «Para luego»');
  assert.equal(toast.value?.text, tr('deliverables.restoreFailed'));
  toast.value = null;
  await clear();
});

test('the files of «Para ver» load with the state and only with Entregables on', async () => {
  pendingDeliverables.value = [];
  server.routes['GET /api/deliverables'] = { delivered: [doc('a', 'vista', 'new', 1)], deliveredTotal: 1, suggested: [], projects: [] };
  server.calls.length = 0;
  await loadPendingDeliverables();
  assert.equal(server.to('GET /api/deliverables')[0]?.query.get('pending'), '1');
  assert.deepEqual(pendingDeliverables.value.map((r: DeliverableRow) => r.id), ['a']);
  appState.value = stateOf({ lang: 'es', modules: { on: [] } as never });
  server.calls.length = 0;
  await loadPendingDeliverables();
  assert.equal(server.to('GET /api/deliverables').length, 0, 'not asked with the module off');
  assert.deepEqual(pendingDeliverables.value, []);
  appState.value = stateOf({ lang: 'es' });
});

test('a file that comes while its chat is on screen counts as seen in the chat; not on another screen, not before the person acted, not replayed', async () => {
  server.routes['POST /api/deliverables/state'] = { before: [] };
  location.hash = '#/session/acabo';
  await settled();
  userActed.value = true;
  server.calls.length = 0;
  deliverableShown({ id: 'd1', sessionId: 'acabo' }, true);
  await settled();
  assert.deepEqual(stateCalls(), [{ ids: ['d1'], action: 'glimpsed' }]);
  server.calls.length = 0;
  deliverableShown({ id: 'd2', sessionId: 'otra' }, true);
  deliverableShown({ id: 'd3', sessionId: 'acabo' }, false);
  deliverableShown({ state: 'opened' }, true);
  userActed.value = false;
  deliverableShown({ id: 'd4', sessionId: 'acabo' }, true);
  await settled();
  assert.deepEqual(stateCalls(), [], 'another chat, a replay, a change of state, or nobody acted yet: nothing');
  userActed.value = true;
  location.hash = '#/your-turn';
  await settled();
  deliverableShown({ id: 'd5', sessionId: 'acabo' }, true);
  await settled();
  assert.deepEqual(stateCalls(), []);
});

test('the card in the chat: «Abrir», «Descargar» and enlarging count as opened, by its session and path', async () => {
  server.routes['POST /api/deliverables/state'] = { before: [] };
  server.routes['GET /api/panel/session/s1/fs/meta'] = { size: 12, mtimeMs: 1 };
  server.routes['GET /api/panel/session/s1/fs/raw'] = () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'application/pdf' } });
  URL.createObjectURL = () => 'blob:http://127.0.0.1/1';
  URL.revokeObjectURL = () => {};
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {};
  const item = {
    kind: 'tool' as const, id: 't1', name: SHOW_FILE_TOOL, input: { path: 'out/informe.pdf', caption: '' }, running: false,
    result: { text: `${shownLine({ scope: 'session', kind: 'pdf', size: 12, path: 'out/informe.pdf' })}\nshown`, isError: false },
  };
  try {
    await draw(h(ShownFileCard, { item, cwd: '/w/p', projectPath: '/w/p', sessionId: 's1' }) as ReturnType<typeof h>);
    server.calls.length = 0;
    const [download, open] = [...box.querySelectorAll<HTMLButtonElement>('.shown-foot button')];
    await act(async () => { download!.click(); });
    await settled();
    assert.deepEqual(stateCalls(), [{ sessionId: 's1', path: '/w/p/out/informe.pdf', action: 'opened' }]);
    server.calls.length = 0;
    await act(async () => { open!.click(); });
    await settled();
    assert.deepEqual(stateCalls(), [{ sessionId: 's1', path: '/w/p/out/informe.pdf', action: 'opened' }]);
  } finally {
    HTMLAnchorElement.prototype.click = click;
    await clear();
  }
});
