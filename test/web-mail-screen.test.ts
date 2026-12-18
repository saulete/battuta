import { test, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { until } from './until.ts';
import type { MailInboxView, MailThreadView } from '../src/shared/mail.ts';

/**
 * Correo as a section of its own: `#/mail` is the list and `#/mail/:id` one thread, both
 * through `openMail`; the account that cannot get in still says so, and the mail keys keep working
 * here instead of in the Bandeja.
 */
mock.timers.enable({ apis: ['setInterval'] });

const inbox: MailInboxView = {
  accounts: [{ id: 'a1', name: 'Trabajo', address: 'ana@example.com' }],
  threads: [{
    id: 't1', account: 'a1', accountName: 'Trabajo', accountAddress: 'ana@example.com',
    subject: 'Factura de noviembre', fromName: 'Estudio Norte', from: 'facturas@example.com',
    snippet: 'Adjunto la factura.', receivedAt: Date.now() - 60_000, messages: 2,
    unread: true, important: true, label: 'important', reason: 'criteria', archived: false, discarded: false, hasAttachments: true,
  }],
  review: { rows: [], total: 0, failure: null },
  classifyError: null,
  filter: 'important', folders: [], unread: 1, unreadByAccount: {}, hasMore: false, updatedAt: Date.now(), model: true, criteria: true, sync: {},
};
const thread: MailThreadView = {
  thread: inbox.threads[0]!,
  messages: [{
    id: 'm1', fromName: 'Estudio Norte', from: 'facturas@example.com', to: [], subject: 'Factura de noviembre',
    receivedAt: Date.now() - 60_000, text: 'Hola', snippet: 'Hola', hasHtml: false, hasRemote: false,
    attachments: [], important: true, unread: true,
  }],
};
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/mail/inbox': inbox,
  'GET /api/mail/thread/t1': thread,
  'POST /api/mail/thread/t1/mark': { ok: true },
  'POST /api/mail/relocate': { id: 'rl1', moved: 1, failed: 0, skipped: 0, target: 'Archive', created: false, expiresAt: 2 },
  'POST /api/mail/move': { id: 'mv1', label: 'normal', threads: 1, at: 1, expiresAt: 2 },
  'POST /api/mail/move/mv1/undo': { ok: true },
});
const { appState, route, t } = await import('../web/src/store.ts');
const { mailUnread, openMail } = await import('../web/src/mail.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { MailScreen } = await import('../web/src/screens/MailScreen.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);

afterEach(async () => {
  await act(async () => { render(null, box); });
  server.routes['GET /api/mail/inbox'] = inbox;
  server.calls.length = 0;
  mailUnread.value = 0;
});

async function at(hash: string) {
  location.hash = hash;
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await settle();
}
async function draw() {
  await act(async () => { render(h(MailScreen, {}), box); });
  await settle(4);
}

test('the Correo section opens the list and a thread in the address', async () => {
  await at('#/mail');
  await draw();
  await until(() => !!box.querySelector('.bt-mail-rows .ds-row'), 'the mail rows');
  assert.equal(text(box.querySelector('h1')), tr('mail.tab'));
  const row = box.querySelector<HTMLElement>('.bt-mail-rows .ds-row')!;
  await act(async () => { row.click(); });
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await settle(4);
  assert.equal(location.hash, '#/mail/t1');
  await until(() => !!box.querySelector('.bt-mail-reader'), 'the thread, not the Bandeja');
  const back = box.querySelector<HTMLButtonElement>('.bt-mail-back')!;
  await act(async () => { back.click(); });
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await settle(4);
  assert.equal(location.hash, '#/mail');
  await until(() => !!box.querySelector('.bt-mail-rows .ds-row'), 'the list again');
});

test('an account that cannot get in still says so in Correo', async () => {
  server.routes['GET /api/mail/inbox'] = { ...inbox, sync: { a1: { state: 'needs-action', reason: 'rejected' } } };
  await at('#/mail');
  await draw();
  await until(() => !!box.querySelector('[data-mail-reason="rejected"]'), 'the account warning');
  const warning = box.querySelector('[data-mail-reason="rejected"]')!;
  assert.match(text(warning), new RegExp(tr('mail.reason.actionReview')));
  assert.ok(box.querySelector('.bt-mail-list'), 'with the list, not in the Bandeja');
});

test('archiving a thread and going back leaves Correo, not the archived thread', async () => {
  const start = '#/deliverables?from=mail-history';
  await at(start);
  await act(async () => { openMail(); });
  await until(() => location.hash === '#/mail', 'the list, as a step of its own');
  await draw();
  await until(() => !!box.querySelector('.bt-mail-rows .ds-row'), 'the mail rows');
  await act(async () => { box.querySelector<HTMLElement>('.bt-mail-rows .ds-row')!.click(); });
  await until(() => location.hash === '#/mail/t1', 'the thread, one step more');
  await until(() => !!box.querySelector('.bt-mail-reader'), 'the thread');
  await until(() => !!box.querySelector('.bt-mail-reader [aria-label="Archivar"]'), 'its actions');
  const archive = box.querySelector<HTMLButtonElement>(`.bt-mail-reader [aria-label="${tr('mail.archive')}"]`);
  assert.ok(archive, 'Archivar, in the reader');
  await act(async () => { archive.click(); });
  await until(() => location.hash === '#/mail', 'the list replaces the archived thread');
  await until(() => !!box.querySelector('.bt-mail-rows .ds-row'), 'the list again');
  history.back();
  await until(() => location.hash === start, '«atrás» leaves Correo');
  assert.equal(route.value, 'deliverables', 'not the thread just archived');
});

test('the mail keys work in the section: J chooses and A archives', async () => {
  await at('#/mail');
  await draw();
  await until(() => !!box.querySelector('.bt-mail-rows .ds-row'), 'the mail rows');
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true })); });
  await settle(3);
  assert.ok(document.activeElement?.closest('[data-mail-id="t1"]'), 'J chooses the row');
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })); });
  await until(() => server.to('POST /api/mail/relocate').length === 1, 'A archives it');
  assert.deepEqual(server.to('POST /api/mail/relocate')[0]!.body, { ids: ['t1'], from: { kind: 'inbox' }, to: { kind: 'archive' } });
});

/** One row of the folders column, by its words. */
const navRow = (label: string): HTMLButtonElement | undefined =>
  [...box.querySelectorAll<HTMLButtonElement>('.bt-mail-nav .ds-row')].find((b) => text(b).startsWith(label));

test('a folder of the column opens its list while a thread is open, and the way back is not needed', async () => {
  await at('#/mail');
  await draw();
  await until(() => !!box.querySelector('.bt-mail-rows .ds-row'), 'the mail rows');
  await act(async () => { box.querySelector<HTMLElement>('.bt-mail-rows .ds-row')!.click(); });
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await settle(4);
  await until(() => location.hash === '#/mail/t1' && !!box.querySelector('.bt-mail-reader'), 'the thread');

  const sent = navRow(tr('mail.filterSent'));
  assert.ok(sent, 'Enviados, in the column');
  await act(async () => { sent.click(); });
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await settle(4);
  assert.equal(location.hash, '#/mail', 'the thread gives way to the list');
  assert.equal(box.querySelector('.bt-mail-reader'), null, 'the thread is closed');
  await until(() => !!box.querySelector('.bt-mail-rows .ds-row'), 'the list of Enviados');
  assert.equal(text(sent), text(navRow(tr('mail.filterSent'))!), 'the column is there, with the chosen entry');

  // A tag and an account take the work area too.
  await act(async () => { box.querySelector<HTMLElement>('.bt-mail-rows .ds-row')!.click(); });
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await settle(4);
  await until(() => !!box.querySelector('.bt-mail-reader'), 'a thread again');
  const account = box.querySelector<HTMLSelectElement>(`select[aria-label="${tr('mail.accountLabel')}"]`)!;
  await act(async () => {
    account.value = 'a1';
    account.dispatchEvent(new Event('change', { bubbles: true }));
  });
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await settle(4);
  assert.equal(box.querySelector('.bt-mail-reader'), null, 'another account goes back to its list as well');
});

test('«Ninguno» empties the selection and closes its bar', async () => {
  await at('#/mail');
  await draw();
  await until(() => !!box.querySelector('.bt-mail-rows .ds-row'), 'the mail rows');
  const select = [...box.querySelectorAll<HTMLButtonElement>('.bt-mail-tools button')].find((b) => text(b) === tr('mail.select'))!;
  await act(async () => { select.click(); });
  await settle();
  await until(() => !!box.querySelector('.bt-mail-selbar'), 'the selection bar');
  const check = box.querySelector<HTMLInputElement>('.bt-mail-rows .ds-row-check input')!;
  await act(async () => { check.click(); });
  await until(() => /1/.test(text(box.querySelector('.bt-mail-selbar')!)), 'one chosen');
  assert.equal(check.checked, true, 'the row is ticked');

  const none = [...box.querySelectorAll<HTMLButtonElement>('.bt-mail-selbar button')].find((b) => text(b) === tr('mail.selectNone'))!;
  assert.ok(none, '«Ninguno», in the bar');
  await act(async () => { none.click(); });
  await settle();
  assert.equal(box.querySelector('.bt-mail-selbar'), null, 'the bar closes');
  assert.equal(box.querySelector<HTMLInputElement>('.bt-mail-rows .ds-row-check input')!.checked, false, 'the tick is gone');
  const all = box.querySelector<HTMLInputElement>('.bt-mail-toolrow input')!;
  assert.equal(all.checked, false, 'and the header check is empty');
  assert.equal(all.indeterminate, false, 'not halfway either');
});
