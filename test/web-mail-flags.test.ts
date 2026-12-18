import { test, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { until } from './until.ts';
import type { MailInboxView, MailThreadRow, MailThreadView } from '../src/shared/mail.ts';

/**
 * Read and the star on the Correo screen: the unread row in bold, the star that turns at once and
 * goes to the server, «Marcar como no leído» in the reader and for several threads, «Destacados» in
 * the column and the unread number of each account in its picker.
 */
mock.timers.enable({ apis: ['setInterval'] });

const row = (id: string, more: Partial<MailThreadRow> = {}): MailThreadRow => ({
  id, account: 'a1', accountName: 'Trabajo', accountAddress: 'ana@example.com',
  subject: `Asunto ${id}`, fromName: 'Estudio Norte', from: 'facturas@example.com',
  snippet: 'Hola.', receivedAt: Date.now() - 60_000, messages: 1,
  unread: false, important: false, label: 'normal', reason: null, archived: false, discarded: false, hasAttachments: false,
  ...more,
});
const inbox: MailInboxView = {
  accounts: [{ id: 'a1', name: 'Trabajo', address: 'ana@example.com' }, { id: 'a2', name: 'Casa', address: 'ana@casa.example' }],
  threads: [row('t1', { unread: true }), row('t2'), row('t3', { flagged: true, flaggedLocal: true })],
  review: { rows: [], total: 0, failure: null },
  classifyError: null,
  filter: 'all', folders: [], unread: 1, unreadByAccount: { a1: 3, a2: 0 }, hasMore: false, updatedAt: Date.now(), model: true, criteria: true, sync: {},
};
const thread: MailThreadView = {
  thread: inbox.threads[0]!,
  messages: [{
    id: 'm1', fromName: 'Estudio Norte', from: 'facturas@example.com', to: [], subject: 'Asunto t1',
    receivedAt: Date.now() - 60_000, text: 'Hola', snippet: 'Hola', hasHtml: false, hasRemote: false,
    attachments: [], important: false, unread: true,
  }],
};
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/mail/inbox': inbox,
  'GET /api/mail/thread/t1': thread,
  'POST /api/mail/thread/*': { ok: true },
});
const { appState, t } = await import('../web/src/store.ts');
const { mailFilter } = await import('../web/src/mail.ts');
const { toast, hideToast } = await import('../web/src/toast.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { MailScreen } = await import('../web/src/screens/MailScreen.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);

afterEach(async () => {
  await act(async () => { render(null, box); });
  hideToast(toast.value?.id ?? null);
  mailFilter.value = 'all';
  server.calls.length = 0;
});

async function open(hash = '#/mail') {
  location.hash = hash;
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await settle();
  await act(async () => { render(h(MailScreen, {}), box); });
  await settle(4);
  await until(() => !!box.querySelector('.bt-mail-rows .ds-row'), 'the mail rows');
}
const rowOf = (id: string) => box.querySelector<HTMLElement>(`.bt-mail-row[data-mail-id="${id}"]`)!;
const marks = (id: string) => server.to(`POST /api/mail/thread/${id}/mark`).map((c) => c.body);

test('the unread row is bold and the star turns at once, goes to the server and says when it stays only here', async () => {
  await open();
  assert.ok(rowOf('t1').querySelector('.ds-row.is-unread'), 'unread: the row in bold');
  assert.equal(rowOf('t2').querySelector('.ds-row.is-unread'), null);
  const star = rowOf('t2').querySelector<HTMLButtonElement>('.bt-mail-star')!;
  assert.equal(star.getAttribute('aria-label'), tr('mail.star'));
  assert.equal(star.getAttribute('aria-pressed'), 'false');
  assert.equal(star.closest('.ds-row'), null, 'a control of its own, not inside the row’s button');
  await act(async () => { star.click(); });  assert.equal(star.getAttribute('aria-pressed'), 'true', 'on at once');
  await until(() => marks('t2').length === 1, 'sent to the server');
  assert.deepEqual(marks('t2')[0], { flagged: true });
  assert.equal(location.hash, '#/mail', 'the star does not open the thread');
  const local = rowOf('t3').querySelector<HTMLButtonElement>('.bt-mail-star')!;
  assert.equal(local.getAttribute('aria-pressed'), 'true');
  assert.equal(local.dataset.tip, tr('mail.starLocal'), 'a star the server does not keep says so');
});

test('a star the server refuses turns back and says it', async () => {
  server.routes['POST /api/mail/thread/t2/mark'] = new Response(JSON.stringify({ error: 'denied' }), { status: 403 });
  try {
    await open();
    const star = rowOf('t2').querySelector<HTMLButtonElement>('.bt-mail-star')!;
    await act(async () => { star.click(); });
    await until(() => star.getAttribute('aria-pressed') === 'false', 'back off');
    assert.equal(toast.value?.text, tr('mail.markFailed'));
  } finally { delete server.routes['POST /api/mail/thread/t2/mark']; }
});

test('«Marcar como no leído» in the reader: unread on the server and back to the list', async () => {
  await open('#/mail/t1');
  await until(() => !!box.querySelector(`.bt-mail-reader [aria-label="${tr('mail.markUnread')}"]`), 'the reader’s bar');
  await until(() => marks('t1').length === 1, 'opening marks it read');
  assert.deepEqual(marks('t1')[0], { seen: true });
  assert.ok(box.querySelector('.bt-mail-reader .bt-mail-star'), 'the star in the reader too');
  await act(async () => { box.querySelector<HTMLButtonElement>(`.bt-mail-reader [aria-label="${tr('mail.markUnread')}"]`)!.click(); });
  await until(() => marks('t1').length === 2, 'marked unread');
  assert.deepEqual(marks('t1')[1], { seen: false });
  await until(() => location.hash === '#/mail', 'the list again');
  assert.equal(toast.value?.text, tr('mail.markedUnread'));
});

test('several threads marked unread or read from the selection bar, with one undo', async () => {
  await open();
  for (const id of ['t2', 't3']) {
    await act(async () => { rowOf(id).querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
  }
  await until(() => !!box.querySelector('.bt-mail-selbar'), 'the selection bar');
  const bar = box.querySelector<HTMLElement>('.bt-mail-selbar')!;
  const unread = [...bar.querySelectorAll('button')].find((b) => text(b) === tr('mail.markUnread'))!;
  await act(async () => { unread.click(); });
  await until(() => marks('t2').length === 1 && marks('t3').length === 1, 'both marked');
  assert.deepEqual([marks('t2')[0], marks('t3')[0]], [{ seen: false }, { seen: false }]);
  await until(() => toast.value?.text === tr('mail.markedUnreadMany', { n: 2 }), 'one bar for both');
  await act(async () => { await toast.value!.undo!(); });
  await until(() => marks('t2').length === 2 && marks('t3').length === 2, 'undone');
  assert.deepEqual([marks('t2')[1], marks('t3')[1]], [{ seen: true }, { seen: true }]);
});

test('«Destacados» in the column asks for the starred mail; the picker says what waits unread in each account', async () => {
  await open();
  const options = [...box.querySelectorAll<HTMLOptionElement>('.bt-mail-screen select option')].map((o) => text(o));
  assert.ok(options.includes(tr('mail.accountUnread', { name: 'Trabajo', n: 3 })), options.join(' | '));
  assert.ok(options.includes('Casa'), 'an account with nothing unread keeps its name');
  const folder = [...box.querySelectorAll<HTMLButtonElement>('.bt-mail-nav .ds-row')].find((b) => text(b).startsWith(tr('mail.filterFlagged')));
  assert.ok(folder, '«Destacados» is a folder of the column');
  server.calls.length = 0;
  await act(async () => { folder.click(); });
  await until(() => server.to('GET /api/mail/inbox').some((c) => c.query.get('filter') === 'flagged'), 'the starred mail asked for');
  await until(() => folder.getAttribute('aria-current') === 'true', 'and the folder chosen');
});

/** Ticks these rows' boxes and clicks one button of the selection bar. */
async function markChosen(ids: string[], label: string) {
  for (const id of ids) {
    await act(async () => { rowOf(id).querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
  }
  await until(() => !!box.querySelector('.bt-mail-selbar'), 'the selection bar');
  const button = [...box.querySelector<HTMLElement>('.bt-mail-selbar')!.querySelectorAll('button')].find((b) => text(b) === label)!;
  await act(async () => { button.click(); });
}

test('«Deshacer» after marking a mixed selection read leaves each thread as it was', async () => {
  await open();
  // t1 unread, t2 already read: «Marcar como leído» changes only t1.
  await markChosen(['t1', 't2'], tr('mail.markRead'));
  await until(() => marks('t1').length === 1 && marks('t2').length === 1, 'both sent');
  await until(() => toast.value?.text === tr('mail.markedReadMany', { n: 2 }), 'the bar');
  await act(async () => { await toast.value!.undo!(); });
  await until(() => marks('t1').length === 2, 't1 back to unread');
  assert.deepEqual(marks('t1'), [{ seen: true }, { seen: false }]);
  assert.deepEqual(marks('t2'), [{ seen: true }], 'the thread that was already read is not made unread');
});

test('a second click on a star while the first is on its way is ignored: the account ends as the screen', async () => {
  let answer: (() => void) | null = null;
  server.routes['POST /api/mail/thread/t2/mark'] = () => new Promise((resolve) => { answer = () => resolve({ ok: true }); });
  try {
    await open();
    const star = rowOf('t2').querySelector<HTMLButtonElement>('.bt-mail-star')!;
    await act(async () => { star.click(); });
    await act(async () => { star.click(); });
    assert.equal(marks('t2').length, 1, 'one request on its way');
    assert.equal(star.getAttribute('aria-pressed'), 'true', 'and the star as the first click left it');
    await act(async () => { answer!(); });
    await settle(3);
    await act(async () => { star.click(); });
    await until(() => marks('t2').length === 2, 'a click after the answer goes');
    assert.deepEqual(marks('t2'), [{ flagged: true }, { flagged: false }]);
    await act(async () => { answer!(); });
  } finally { delete server.routes['POST /api/mail/thread/t2/mark']; }
});

test('marking many threads sends them in tandas, never all at once', async () => {
  const many = Array.from({ length: 25 }, (_, i) => row(`m${i}`, { unread: true }));
  server.routes['GET /api/mail/inbox'] = { ...inbox, threads: many };
  let open_ = 0;
  let most = 0;
  server.routes['POST /api/mail/thread/*'] = async () => {
    open_++;
    most = Math.max(most, open_);
    await new Promise((r) => setTimeout(r, 5));
    open_--;
    return { ok: true };
  };
  try {
    await open();
    await act(async () => { box.querySelector<HTMLButtonElement>('.bt-mail-select-start')!.click(); });
    await until(() => !!box.querySelector('.bt-mail-selbar'), 'the selection bar');
    const bar = box.querySelector<HTMLElement>('.bt-mail-selbar')!;
    await act(async () => { [...bar.querySelectorAll('button')].find((b) => text(b) === tr('mail.selectAll', { n: 25 }))!.click(); });
    await act(async () => { [...bar.querySelectorAll('button')].find((b) => text(b) === tr('mail.markRead'))!.click(); });
    await until(() => server.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/mark')).length === 25, 'all 25 marked');
    assert.ok(most <= 10, `at most one tanda at a time (${most} at once)`);
  } finally {
    server.routes['GET /api/mail/inbox'] = inbox;
    server.routes['POST /api/mail/thread/*'] = { ok: true };
  }
});
