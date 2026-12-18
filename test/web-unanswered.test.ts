import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * Chats left without an answer, in Bandeja › Te toca's «Para luego» (spec 6): in sight, never
 * counted, every one listed, a click opens its sheet; «Ya está» there and «Ya está con todas»
 * with Deshacer. Drawn in jsdom against a fake server; made-up sessions only.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t, now } = await import('../web/src/store.ts');
const { sessions, counts, projects } = await import('../web/src/sessions.ts');
const { toast } = await import('../web/src/toast.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { InboxWorkspace } = await import('../web/src/inbox/index.ts');
const { pendingDeliverables } = await import('../web/src/deliverables-turn.ts');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
async function draw() {
  location.hash = '#/your-turn';
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await act(async () => { render(null, box); });
  await act(async () => { render(h(InboxWorkspace, {}), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
const block = (name: 'waiting' | 'see' | 'later') => box.querySelector(`[aria-label="${tr(`yourTurn.block${name === 'waiting' ? 'Waiting' : name === 'see' ? 'See' : 'Later'}` as never)}"]`);
const rowsIn = (name: 'waiting' | 'see' | 'later') => [...(block(name)?.querySelectorAll('.ds-row') ?? [])];
const rowOf = (name: 'waiting' | 'see' | 'later', has: string) => rowsIn(name).find((c) => text(c).includes(has));
const NOW = new Date(2026, 10, 6, 12, 0, 0).getTime();
const seenOne = (i: number) => summaryOf({ id: `u${i}`, name: `vista-${i}`, unansweredSince: NOW - i * 60_000, lastTurnAt: NOW - i * 60_000 - 1000, lastText: `¿Lo subo, ${i}?` });

test('every chat left without an answer is in sight, never in the number; a click opens the chat', async () => {
  now.value = NOW;
  projects.value = [{ id: 'p1', path: '/w/demo', name: 'demo' } as (typeof projects.value)[number]];
  sessions.value = [summaryOf({ id: 'waits', name: 'espera', unseen: true, lastTurnAt: NOW - 5000 }), ...Array.from({ length: 12 }, (_, i) => seenOne(i + 1))];
  assert.equal(counts.value.toSee, 1, 'only the finished turn counts, in «Para ver»');
  await draw();
  assert.ok(block('later'), 'the block');
  assert.equal(rowsIn('later').length, 10, 'ten, most recent first');
  assert.match(text(rowsIn('later')[0]), /vista-1/);
  const more = [...block('later')!.querySelectorAll('button')].find((b) => text(b) === tr('yourTurn.showMore', { n: 2 }))!;
  assert.ok(more, '«Ver 2 más»');
  await act(async () => { more.click(); });
  assert.equal(rowsIn('later').length, 12, 'and then all of them');
  assert.ok(block('see')!.compareDocumentPosition(block('later')!) & Node.DOCUMENT_POSITION_FOLLOWING, 'after what counts');
  await act(async () => { (rowsIn('later')[0] as HTMLElement).click(); });
  assert.equal(location.hash, '#/your-turn');
  assert.match(text(box.querySelector('.bt-session-turn')), /vista-1/);
  assert.equal(server.calls.filter((c) => c.path.includes('/unanswered')).length, 0, 'opening does not take it out');
  await act(async () => { render(null, box); });
});

test('«Ya está» on one, in its chat, and «Ya está con todas», each with Deshacer', async () => {
  now.value = NOW;
  projects.value = [{ id: 'p1', path: '/w/demo', name: 'demo' } as (typeof projects.value)[number]];
  sessions.value = [seenOne(1), seenOne(2)];
  server.routes['POST /api/sessions/u1/unanswered/done'] = { before: NOW - 60_000 };
  server.routes['POST /api/unanswered/done-all'] = { entries: { u1: NOW - 60_000, u2: NOW - 120_000 } };
  server.routes['POST /api/unanswered/restore'] = () => undefined;
  await draw();
  await act(async () => { (rowOf('later', 'vista-1') as HTMLElement).click(); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  assert.match(text(box.querySelector('.bt-session-turn')), /vista-1/);
  await act(async () => { [...box.querySelectorAll('button')].find((b) => text(b) === tr('card.done'))!.click(); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  assert.equal(server.calls.filter((c) => c.path === '/api/sessions/u1/unanswered/done').length, 1);
  assert.equal(location.hash, '#/your-turn', '«Ya está» does not leave the Bandeja');
  await act(async () => { await toast.value!.undo!(); });
  assert.deepEqual(server.calls.find((c) => c.path === '/api/unanswered/restore')!.body, { entries: { u1: NOW - 60_000 } });
  server.calls.length = 0;
  await draw();
  await act(async () => { [...box.querySelectorAll<HTMLButtonElement>('.ds-group-heading button')].find((b) => text(b) === tr('yourTurn.allDone'))!.click(); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  assert.equal(server.calls.filter((c) => c.path === '/api/unanswered/done-all').length, 1);
  assert.match(toast.value!.text, /2 fuera de «Para luego»/);
  await act(async () => { await toast.value!.undo!(); });
  assert.deepEqual(server.calls.find((c) => c.path === '/api/unanswered/restore')!.body, { entries: { u1: NOW - 60_000, u2: NOW - 120_000 } });
  await act(async () => { render(null, box); });
});

test('none: no block', async () => {
  sessions.value = [summaryOf({ id: 'x', unansweredSince: null })];
  await draw();
  assert.equal(block('later'), null);
  await act(async () => { render(null, box); });
});

test('a finished answer in its coordinator’s hands is not a row, not counted, not in «Para luego»', async () => {
  now.value = NOW;
  projects.value = [{ id: 'p1', path: '/w/demo', name: 'demo' } as (typeof projects.value)[number]];
  const boss = summaryOf({ id: 'boss', name: 'coordina', lastTurnAt: NOW - 60_000 });
  const kid = summaryOf({ id: 'kid', name: 'hija', parentId: 'boss', unseen: true, lastText: 'Hecho', lastTurnOk: true, lastTurnAt: NOW, unansweredSince: NOW - 60_000 });
  sessions.value = [boss, kid];
  assert.equal(counts.value.yourTurn, 0, 'nothing waits for the user');
  await draw();
  assert.equal(block('later'), null, 'not in «Para luego»');
  const section = box.querySelector('.bt-inbox-delegated')!;
  assert.ok(section, 'the folded line');
  assert.match(text(section), /En manos de su coordinadora/);
  const head = section.querySelector<HTMLButtonElement>('.bt-inbox-delegated-toggle')!;
  assert.equal(head.getAttribute('aria-expanded'), 'false');
  assert.equal(section.querySelector('.ds-row'), null, 'closed by default');
  await act(async () => { head.click(); });
  assert.equal(head.getAttribute('aria-expanded'), 'true');
  const row = section.querySelector<HTMLButtonElement>('.ds-row')!;
  assert.match(text(row), /hija/);
  assert.match(text(row), /acabó · la recoge «coordina»/);
  await act(async () => { row.click(); });
  assert.equal(location.hash, '#/your-turn');
  assert.match(text(box.querySelector('.bt-session-turn')), /hija/);
  await act(async () => { render(null, box); });
  sessions.value = [];
});

test('after ten minutes without collection, the child’s row says so in «Te esperan»', async () => {
  now.value = NOW;
  projects.value = [{ id: 'p1', path: '/w/demo', name: 'demo' } as (typeof projects.value)[number]];
  const boss = summaryOf({ id: 'boss', name: 'coordina', lastTurnAt: NOW - 12 * 60_000 });
  const kid = summaryOf({ id: 'kid', name: 'hija', parentId: 'boss', unseen: true, lastText: 'Hecho', lastTurnOk: true, lastTurnAt: NOW - 11 * 60_000 });
  sessions.value = [boss, kid];
  assert.equal(counts.value.yourTurn, 1, 'it comes back and counts');
  await draw();
  assert.equal(box.querySelector('.bt-inbox-delegated'), null, 'not in the folded line');
  const row = rowOf('waiting', 'hija')!;
  assert.ok(row, 'its row');
  assert.match(text(row), new RegExp(tr('yourTurn.expired')), 'said calmly, never «Falló»');
  assert.doesNotMatch(text(row), new RegExp(tr('card.kind.failed')));
  await act(async () => { render(null, box); });
  sessions.value = [];
});

test('«Ya está» and «Para luego» in the chat move its shown deliverables with it, and Deshacer brings them back', async () => {
  now.value = NOW;
  projects.value = [{ id: 'p1', path: '/w/demo', name: 'demo' } as (typeof projects.value)[number]];
  sessions.value = [seenOne(1)];
  pendingDeliverables.value = [{
    id: 'd1', sessionId: 'u1', marked: true, state: 'new', projectPath: '/w/demo', at: NOW,
    path: '/w/demo/informe.md', rel: 'informe.md', name: 'informe.md', kind: 'file',
    open: { kind: 'deliverable', id: 'd1', path: 'informe.md' },
  } as (typeof pendingDeliverables.value)[number]];
  server.routes['POST /api/sessions/u1/unanswered/done'] = { before: NOW - 60_000 };
  server.routes['POST /api/deliverables/state'] = { before: [{ id: 'd1', state: 'new' }] };
  server.routes['POST /api/deliverables/state/restore'] = () => undefined;
  await draw();
  await act(async () => { box.querySelector<HTMLElement>('[data-turn-key="later-u1"]')!.click(); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  assert.ok(box.querySelector('.bt-session-turn'), 'the chat set aside opens its sheet');
  await act(async () => { [...box.querySelectorAll('button')].find((b) => text(b) === tr('card.done'))!.click(); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  assert.deepEqual(server.calls.find((c) => c.path === '/api/deliverables/state')!.body, { ids: ['d1'], action: 'done' });
  await act(async () => { await toast.value!.undo!(); });
  assert.deepEqual(server.calls.find((c) => c.path === '/api/deliverables/state/restore')!.body, { items: [{ id: 'd1', state: 'new' }] });
  pendingDeliverables.value = [];
  sessions.value = [];
  await act(async () => { render(null, box); });
});
