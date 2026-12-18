import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { button, failure, fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { QueuedView, SessionSummary } from '../src/shared/api.ts';

/**
 * One line next to the box says what happens now and what waits: «Trabajando: … · 0:42» on the left
 * with its beating dot, «N esperan al acabar ▾» on the right. The waiting messages stay folded in
 * that line, from the first one, and open into a list with its own scroll and every action they had
 * (Editar, ✕, «Enviar ahora» and «Descartar» for the held ones, why they are held), so the chat and
 * the box always show. Drawn in jsdom against a fake server; the height rule is read from the style
 * sheet.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t, go, now } = await import('../web/src/store.ts');
const { drafts } = await import('../web/src/catalog.ts');
const { sessions } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SessionPane } = await import('../web/src/screens/SessionPane.tsx');
const { limits } = await import('../web/src/usage.ts');
const { when } = await import('../web/src/routines.ts');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);

async function open(s: SessionSummary) {
  await act(async () => { render(null, box); });
  sessions.value = [s];
  server.routes[`GET /api/sessions/${s.id}`] = { summary: s, items: [], seq: 1 };
  await act(async () => { go('session', s.id); });
  await settle();
  await act(async () => { render(h(SessionPane, { sessionId: s.id, activeWork: null, workTabs: [], splitNarrow: false, onSelectWork: () => {}, onOpenSession: () => {} }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
const queued = (n: number, held = false): QueuedView[] =>
  Array.from({ length: n }, (_, i) => ({ id: `q${i}`, text: `Respuesta de la sesión ${i + 1}`, held, ...(held ? { heldBy: 'stop' as const } : {}), createdAt: i }));
const row = () => box.querySelector('.bt-session-composer-area > .status-row');
const toggle = () => row()?.querySelector<HTMLButtonElement>('.queue-toggle') ?? null;
const cards = () => box.querySelectorAll('.queue-list .queue-card').length;
const unfold = async () => { await act(async () => { toggle()!.click(); }); };

test('nothing running and nothing waiting: no line at all', async () => {
  await open(summaryOf({ id: 'quiet' }));
  assert.equal(row(), null);
});

test('one message waiting: one folded line next to the box, not a card', async () => {
  await open(summaryOf({ id: 'one', queue: queued(1) }));
  assert.equal(text(toggle()), tr('session.queueAfter1'));
  assert.equal(tr('session.queueAfter1'), '1 espera al acabar');
  assert.equal(cards(), 0, 'folded');
  assert.equal(toggle()!.getAttribute('aria-expanded'), 'false');
  assert.equal(toggle()!.hasAttribute('aria-controls'), false, 'folded: it names no list that is not there');
  assert.ok(box.querySelector('.bt-composer-wrap'), 'the box is there');
});

test('one held: said in the singular', async () => {
  await open(summaryOf({ id: 'one-held', queue: queued(1, true) }));
  assert.equal(text(toggle()), tr('session.queueAllHeld1'));
  assert.equal(tr('session.queueAllHeld1'), '1 retenido espera');
  await open(summaryOf({ id: 'one-of-two', queue: [...queued(1), ...queued(1, true).map((q) => ({ ...q, id: 'h' }))] }));
  assert.equal(text(row()!.querySelector('.queue-why')), tr('session.queueHeld1'));
});

test('the queue sits at the right of the line even with nothing on its left and nothing to add', async () => {
  await open(summaryOf({ id: 'right', queue: [{ id: 'r', text: 'Tras el reinicio', held: true, heldBy: 'restart', createdAt: 1 }] }));
  assert.equal(row()!.querySelector('.status-work'), null);
  assert.equal(row()!.querySelector('.queue-why'), null, 'no empty reason');
  assert.ok(row()!.querySelector('.status-queue > .queue-toggle'), 'in its own group, pushed to the right');
  const css = await readFile('web/styles/session.css', 'utf8');
  assert.match(/\.status-queue \{([^}]*)\}/.exec(css)?.[1] ?? '', /margin-left: auto/);
  assert.match(/\.status-row \{([^}]*)\}/.exec(css)?.[1] ?? '', /flex-wrap: wrap/, 'on a narrow screen the queue goes under, never squeezing the text');
});

test('emptied while open, the list folds again: the next message waits folded', async () => {
  const s = summaryOf({ id: 'empties', queue: queued(1) });
  await open(s);
  await unfold();
  assert.equal(cards(), 1);
  await act(async () => { sessions.value = [{ ...s, queue: [], state: 'running', busySince: now.value }]; });
  await act(async () => { sessions.value = [{ ...s, queue: queued(2) }]; });
  assert.equal(cards(), 0, 'folded');
  assert.equal(toggle()!.getAttribute('aria-expanded'), 'false');
});

test('the last card taken off with the focus on it: the focus goes to the box, never lost', async () => {
  const s = summaryOf({ id: 'focus', queue: queued(1) });
  await open(s);
  await unfold();
  const x = box.querySelector<HTMLButtonElement>(`.queue-list button[aria-label="${tr('session.removeQueued')}"]`)!;
  x.focus();
  assert.equal(document.activeElement, x);
  await act(async () => { sessions.value = [{ ...s, queue: [] }]; });
  assert.equal(document.activeElement, box.querySelector('textarea.bt-composer-textarea'));
});

test('one of several taken off with the focus on it: the focus goes to the line', async () => {
  const s = summaryOf({ id: 'focus2', queue: queued(2) });
  await open(s);
  await unfold();
  box.querySelector<HTMLButtonElement>(`.queue-list button[aria-label="${tr('session.removeQueued')}"]`)!.focus();
  await act(async () => { sessions.value = [{ ...s, queue: queued(2).slice(1) }]; });
  assert.equal(document.activeElement, toggle());
});

test('two waiting: «2 esperan al acabar»; open, each with Editar and ✕, and no «Al acabar» chip repeated', async () => {
  await open(summaryOf({ id: 'two', queue: queued(2) }));
  assert.equal(text(toggle()), tr('session.queueAfter', { n: 2 }));
  await unfold();
  assert.equal(toggle()!.getAttribute('aria-expanded'), 'true');
  const list = box.querySelector('.queue-list')!;
  assert.equal(toggle()!.getAttribute('aria-controls'), list.id, 'the line names the list it opens');
  assert.equal(cards(), 2);
  for (const card of list.querySelectorAll('.queue-card')) {
    assert.ok([...card.querySelectorAll('button')].some((b) => text(b) === tr('session.editMessage')), 'Editar');
    assert.ok(card.querySelector(`button[aria-label="${tr('session.removeQueued')}"]`), '✕');
    assert.equal(card.querySelector('.chip'), null, 'the line already says they wait for the end');
  }
  await unfold();
  assert.equal(cards(), 0);
});

test('Editar puts the message back in the box; ✕ takes it off the queue', async () => {
  server.routes['POST /api/sessions/edit/queue/*'] = {};
  await open(summaryOf({ id: 'edit', queue: queued(2) }));
  await unfold();
  const [first, second] = box.querySelectorAll('.queue-list .queue-card');
  await act(async () => { button(first!, tr('session.editMessage')).click(); });
  await act(async () => { second!.querySelector<HTMLButtonElement>(`button[aria-label="${tr('session.removeQueued')}"]`)!.click(); });
  await act(async () => { await settle(); });
  assert.equal(server.to('POST /api/sessions/edit/queue/q0/discard').length, 1, 'Editar takes it off first, then into the box');
  assert.equal(drafts.value.edit, 'Respuesta de la sesión 1', 'its text is in the box');
  assert.equal(server.to('POST /api/sessions/edit/queue/q1/discard').length, 1, '✕');
});

test('a message from another session cannot be edited, only taken off', async () => {
  await open(summaryOf({ id: 'from', queue: [{ id: 'f', text: 'De otra sesión', held: false, createdAt: 1, from: 'Jefa' }] }));
  await unfold();
  const card = box.querySelector('.queue-list .queue-card')!;
  assert.ok(![...card.querySelectorAll('button')].some((b) => text(b) === tr('session.editMessage')));
  assert.ok(card.querySelector(`button[aria-label="${tr('session.removeQueued')}"]`));
});

test('twenty held: «20 retenidos esperan», in the attention colour; open, each can be sent now', async () => {
  await open(summaryOf({ id: 'coordinator', queue: queued(20, true) }));
  assert.equal(text(toggle()), tr('session.queueAllHeld', { n: 20 }));
  assert.ok(toggle()!.classList.contains('ds-badge--amber'), 'said in the attention colour');
  assert.equal(text(row()!.querySelector('.queue-why')), '', 'all held after a stop: nothing more to say');
  assert.equal(cards(), 0, 'folded: no card is drawn');
  assert.ok(box.querySelector('.chat'), 'the chat is there');
  await unfold();
  assert.equal(cards(), 3, 'open: the first three, each with its buttons');
  assert.equal(box.querySelectorAll('.queue-list .queue-card .ds-btn--primary').length, 3);
  assert.equal(box.querySelectorAll('.queue-list .queue-card .ds-badge').length, 3, 'each says why it is held');
  await act(async () => { button(box.querySelector('.queue-list')!, tr('session.queueSeeAll', { n: 20 })).click(); });
  assert.equal(cards(), 20, '«Ver los 20»: every one');
  assert.equal(box.querySelectorAll('.queue-list .queue-card .ds-btn--primary').length, 20);
});

test('six waiting, open: the first three and «Ver los 6»; three or fewer, all of them and no such line', async () => {
  await open(summaryOf({ id: 'six', queue: queued(6) }));
  await unfold();
  assert.equal(cards(), 3);
  assert.equal(tr('session.queueSeeAll', { n: 6 }), 'Ver los 6');
  await act(async () => { button(box.querySelector('.queue-list')!, tr('session.queueSeeAll', { n: 6 })).click(); });
  assert.equal(cards(), 6);
  await open(summaryOf({ id: 'three-only', queue: queued(3) }));
  await unfold();
  assert.equal(cards(), 3);
  assert.equal(box.querySelector('.queue-list .queue-more'), null);
});

test('each message in one line cut with «…»; its toggle (or a press on it) shows it whole, and folds it again', async () => {
  const msg = 'Un mensaje largo '.repeat(20).trim();
  await open(summaryOf({ id: 'whole', queue: [{ id: 'l', text: msg, held: false, createdAt: 1 }] }));
  await unfold();
  const line = box.querySelector<HTMLElement>('.queue-list .queue-card .queue-text')!;
  const flip = box.querySelector<HTMLButtonElement>('.queue-list .queue-card button.queue-whole')!;
  assert.ok(flip, 'a toggle of its own, named apart from the text');
  assert.equal(flip.getAttribute('aria-label'), tr('session.queueWhole'));
  assert.equal(flip.getAttribute('aria-expanded'), 'false');
  assert.equal(line.classList.contains('is-whole'), false, 'one line');
  await act(async () => { flip.click(); });
  assert.equal(flip.getAttribute('aria-expanded'), 'true');
  assert.equal(flip.getAttribute('aria-label'), tr('session.queueFoldOne'));
  assert.ok(line.classList.contains('is-whole'), 'whole');
  await act(async () => { line.click(); });
  assert.equal(line.classList.contains('is-whole'), false, 'a press on the text folds it too');
});

test('the open list is drawn at the end of the chat, in its scroll: the chat keeps its height', async () => {
  await open(summaryOf({ id: 'in-chat', queue: queued(2) }));
  await unfold();
  const list = box.querySelector('.queue-list')!;
  assert.ok(list.closest('.chat'), 'inside the chat');
  assert.equal(box.querySelector('.bt-session-composer-area .queue-list'), null, 'not by the box');
});

test('«Ver los N» takes the focus to the first message it brings; folded and opened again, the first three', async () => {
  await open(summaryOf({ id: 'focus-more', queue: queued(6) }));
  await unfold();
  await act(async () => { button(box.querySelector('.queue-list')!, tr('session.queueSeeAll', { n: 6 })).click(); });
  assert.equal(document.activeElement, box.querySelectorAll('.queue-list .queue-card')[3]!.querySelector('button'));
  await unfold();
  await unfold();
  assert.equal(cards(), 3);
});

const mixed = (heldBy: QueuedView['heldBy'][]): QueuedView[] => [
  ...queued(3),
  ...heldBy.map((by, i) => ({ id: `h${i}`, text: `Retenido ${i}`, held: true, heldBy: by, createdAt: 10 + i })),
];

test('some held: the line counts every message, and the held ones beside it', async () => {
  await open(summaryOf({ id: 'some-held', queue: mixed(['stop', 'stop']) }));
  assert.equal(text(toggle()), tr('session.queueAfter', { n: 5 }));
  assert.equal(text(row()!.querySelector('.queue-why')), tr('session.queueHeld', { n: 2 }));
});

test('held by the plan limit: the line says so and when they go', async () => {
  const resetsAt = Date.now() + 2 * 60 * 60_000;
  limits.value = [{ type: 'five_hour', status: 'rejected', resetsAt, utilization: 1, at: Date.now() }];
  try {
    // Several reasons at once: the limit comes first.
    await open(summaryOf({ id: 'limit', queue: mixed(['stop', 'cap', 'limit']) }));
    const line = text(row()!.querySelector('.queue-why'));
    assert.equal(line, `${tr('session.queueHeld', { n: 3 })} · ${tr('session.heldLimit', { when: when('es', resetsAt) })}`);
    assert.doesNotMatch(line, new RegExp(tr('session.heldCap').replace(/[«»]/g, '.')));
  } finally {
    limits.value = [];
  }
});

test('held by the cap: the line says it goes with «Seguir»; every message held, the count is said once', async () => {
  await open(summaryOf({ id: 'cap', queue: [...queued(4, true), { id: 'c', text: 'Al tope', held: true, heldBy: 'cap', createdAt: 9 }] }));
  assert.equal(text(toggle()), tr('session.queueAllHeld', { n: 5 }));
  assert.equal(text(row()!.querySelector('.queue-why')), tr('session.heldCap'), 'all held: only the reason, no second count');
});

test('a message the restart held says so on its card, not «held after stopping»', async () => {
  await open(summaryOf({ id: 'restart', queue: [
    { id: 'r', text: 'De la coordinadora', held: true, heldBy: 'restart', createdAt: 1, from: 'Jefa' },
    { id: 's', text: 'Tras Detener', held: true, heldBy: 'stop', createdAt: 2 },
  ] }));
  await unfold();
  const chips = [...box.querySelectorAll('.queue-list .queue-card .ds-badge')].map((c) => text(c));
  assert.deepEqual(chips, [tr('session.heldRestart'), tr('session.held')]);
  assert.notEqual(tr('session.heldRestart'), tr('session.held'));
});

test('an answer kept for a coordinator outside Battuta says so on its card', async () => {
  await open(summaryOf({ id: 'outside', queue: [
    { id: 'o', text: 'La sesión Hija ha terminado', held: true, heldBy: 'outside', createdAt: 1, from: 'Hija' },
    { id: 's', text: 'Tras Detener', held: true, heldBy: 'stop', createdAt: 2 },
  ] }));
  await unfold();
  const chips = [...box.querySelectorAll('.queue-list .queue-card .ds-badge')].map((c) => text(c));
  assert.deepEqual(chips, [tr('session.heldOutside'), tr('session.held')]);
  // It goes by itself once the session is Battuta's alone: «Enviar ahora» would only be refused.
  const sends = [...box.querySelectorAll('.queue-list .queue-card')].map((c) => [...c.querySelectorAll('button')].some((b) => text(b) === tr('session.sendNow')));
  assert.deepEqual(sends, [false, true]);
});

test('«Enviar ahora» refused because its assistant is off: the page says so, never a silent click', async () => {
  const { toast } = await import('../web/src/toast.ts');
  await open(summaryOf({ id: 'offq', assistant: 'opencode', queue: [
    { id: 'r', text: 'De la coordinadora', held: true, heldBy: 'restart', createdAt: 1, from: 'Jefa' },
    { id: 's', text: 'Tras Detener', held: true, heldBy: 'stop', createdAt: 2 },
  ] }));
  server.routes['POST /api/sessions/offq/queue/r/send'] = () => failure(409, 'assistant-unavailable');
  await unfold();
  const send = [...box.querySelectorAll<HTMLButtonElement>('.queue-list .queue-card button')].find((b) => text(b) === tr('session.sendNow'))!;
  toast.value = null;
  await act(async () => { send.click(); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  const shown = toast.value as { text: string } | null;
  assert.equal(shown?.text, tr('session.assistantOffNote', { assistant: 'OpenCode' }));
});

test('working: «Trabajando: …» with its clock and beating dot on the left of the same line, not in the chat', async () => {
  const busySince = now.value - 83_000;
  await open(summaryOf({ id: 'busy', state: 'running', busySince, queue: queued(2) }));
  const work = row()!.querySelector('.status-work')!;
  assert.ok(work, 'on the line');
  assert.match(text(work), new RegExp(tr('session.workingLine', { what: tr('doing.thinking') })));
  assert.match(text(work), /1:23/);
  assert.ok(work.querySelector('.dot.pulse'), 'its dot beats');
  assert.ok(work.compareDocumentPosition(toggle()!) & Node.DOCUMENT_POSITION_FOLLOWING, 'left of the queue');
  assert.equal(box.querySelector('.chat .work-row, .chat .status-work'), null, 'no bar in the chat');
});

test('held by the plan limit while a turn waits: «En cola: sigue a las …» on the line', async () => {
  const resetsAt = Date.now() + 60 * 60_000;
  limits.value = [{ type: 'five_hour', status: 'rejected', resetsAt, utilization: 1, at: Date.now() }];
  try {
    await open(summaryOf({ id: 'limit-turn', state: 'running', busySince: now.value }));
    const time = new Intl.DateTimeFormat('es', { timeStyle: 'short' }).format(resetsAt);
    assert.match(text(row()!.querySelector('.status-work')), new RegExp(tr('session.queuedLine', { time })));
  } finally {
    limits.value = [];
  }
});

test('working with nothing waiting: the line has only the working part', async () => {
  await open(summaryOf({ id: 'busy-alone', state: 'running', busySince: now.value }));
  assert.ok(row()?.querySelector('.status-work'));
  assert.equal(toggle(), null);
});

test('starting, and stopped with messages held: said on the same line', async () => {
  await open(summaryOf({ id: 'starting', state: 'starting', busySince: now.value }));
  assert.match(text(row()!.querySelector('.status-work')), new RegExp(tr('session.startingLine').slice(0, 20)));
  await open(summaryOf({ id: 'stopped', queue: queued(1, true) }));
  assert.equal(text(row()!.querySelector('.status-work')), tr('session.stoppedLine'));
  assert.equal(row()!.querySelector('.status-work .pulse'), null, 'stopped: its dot does not beat');
  assert.equal(box.querySelector('.chat .work-row'), null);
});

test('the open list has no scroll of its own: only the chat scrolls in a session', async () => {
  const css = await readFile('web/styles/session.css', 'utf8');
  const rule = /\.queue-list \{([^}]*)\}/.exec(css)?.[1] ?? '';
  assert.doesNotMatch(rule, /overflow-y|max-height/);
  assert.doesNotMatch(css, /\.queue-list \{ max-height/);
  const line = /\.queue-text \{([^}]*)\}/.exec(css)?.[1] ?? '';
  assert.match(line, /white-space: nowrap/);
  assert.match(line, /text-overflow: ellipsis/);
});
