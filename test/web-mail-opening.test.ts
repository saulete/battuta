import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { failure, fakeServer, settle, stateOf, text } from './web-dom.ts';
import { until } from './until.ts';
import type { MailInboxFilter, MailInboxView, MailThreadRow } from '../src/shared/mail.ts';

/**
 * Where Correo opens: in the tab that has something to show, with the menu's number about that same
 * tab, and never moving the person from the one they chose. Without an account, one screen that says
 * what Correo is and goes straight to adding one.
 */
const row = (id: string, more: Partial<MailThreadRow> = {}): MailThreadRow => ({
  id, account: 'a1', accountName: 'Trabajo', accountAddress: 'ana@example.com', subject: `Asunto ${id}`,
  fromName: 'Bea', from: 'bea@example.net', snippet: '', receivedAt: Date.now() - 60_000, messages: 1,
  unread: true, important: false, label: 'normal', reason: null, archived: false, discarded: false, hasAttachments: false, ...more,
});
const important = row('i1', { important: true, label: 'important' });
/** The server as the test wants it: the mail there is, and whether a model classifies it. */
let mail: { threads: MailThreadRow[]; review: MailThreadRow[]; model: boolean; criteria: boolean; accounts: boolean };
const reset = (): void => { mail = { threads: [row('n1'), row('n2')], review: [], model: true, criteria: true, accounts: true }; };
reset();
const view = (filter: MailInboxFilter): MailInboxView => {
  const threads = filter === 'all' ? mail.threads : mail.threads.filter((one) => one.label === filter);
  const review = filter === 'important' ? mail.review : [];
  return {
    accounts: mail.accounts ? [{ id: 'a1', name: 'Trabajo', address: 'ana@example.com' }] : [],
    threads, review: { rows: review, total: review.length, failure: null }, classifyError: null, filter, folders: [],
    unread: [...threads, ...review].filter((one) => one.unread).length, unreadByAccount: {}, hasMore: false,
    updatedAt: Date.now(), model: mail.model, criteria: mail.criteria, sync: {},
  };
};
const inboxRoute = (c: { query: URLSearchParams }) => view((c.query.get('filter') ?? 'important') as MailInboxFilter);
const server = fakeServer({ 'GET /api/mail/inbox': inboxRoute, 'GET /api/mail/drafts': { drafts: [] } });

const { appState } = await import('../web/src/store.ts');
const { loadMailUnread, mailAccount, mailFilter, mailHome, mailTabBy, mailUnread } = await import('../web/src/mail.ts');
const { composeWindows } = await import('../web/src/components/mail/compose-store.ts');
const { openImportantMail } = await import('../web/src/inbox/today/today-data.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { MailScreen } = await import('../web/src/screens/MailScreen.tsx');
appState.value = stateOf({ lang: 'es' });
const box = document.createElement('div');
document.body.append(box);

const forget = (): void => { mailHome.value = null; mailTabBy.value = 'battuta'; mailFilter.value = 'important'; };
const leave = async (): Promise<void> => { await act(async () => { render(null, box); }); };
afterEach(async () => {
  await leave();
  reset();
  forget();
  mailAccount.value = '';
  server.routes['GET /api/mail/inbox'] = inboxRoute;
  server.calls.length = 0;
});
async function enter(): Promise<void> {
  if (!/^#\/mail/.test(location.hash)) { location.hash = '#/mail'; window.dispatchEvent(new HashChangeEvent('hashchange')); }
  await act(async () => { render(h(MailScreen, {}), box); });
  await settle(4);
}
const tab = (): string => text(box.querySelector('.bt-mail-tabs [role="tab"][aria-selected="true"]') ?? document.createElement('i')).replace(/\d+$/, '').trim();
const pick = async (name: string): Promise<void> => {
  const el = [...box.querySelectorAll<HTMLButtonElement>('.bt-mail-tabs [role="tab"]')].find((b) => text(b).startsWith(name));
  assert.ok(el, name);
  await act(async () => { el.click(); });
  await settle(4);
};

test('with important mail and a model, it opens in Importantes and the menu counts them', async () => {
  mail.threads.push(important);
  await enter();
  await until(() => /Asunto i1/.test(text(box)), 'the important mail');
  assert.equal(tab(), 'Importantes');
  assert.equal(mailUnread.value, 1);
});

test('Importantes empty and mail in Todos: it opens in Todos, with its rows and its number in the menu', async () => {
  await enter();
  await until(() => /Asunto n1/.test(text(box)), 'the mail there is');
  assert.equal(tab(), 'Todos');
  assert.equal(mailUnread.value, 2, 'the number of the menu is the one of the tab');
  assert.doesNotMatch(text(box), /No hay correo importante/);
});

test('«Por revisar» is something to show: it opens in Importantes', async () => {
  mail.review = [row('r1', { review: 'doubtful' })];
  await enter();
  await until(() => /Por revisar/.test(text(box)), 'the block');
  assert.equal(tab(), 'Importantes');
});

test('no model, or a model without criteria: nothing classifies, so it opens in Todos', async () => {
  for (const off of [{ model: false }, { criteria: false }]) {
    mail.threads = [row('n1'), important];
    Object.assign(mail, off);
    await enter();
    await until(() => /Asunto n1/.test(text(box)), 'every mail');
    assert.equal(tab(), 'Todos');
    assert.equal(mailUnread.value, 2);
    await leave();
    reset();
    forget();
  }
});

test('with no mail at all it stays in Importantes, as ever', async () => {
  mail.threads = [];
  await enter();
  await until(() => /No hay correo importante/.test(text(box)), 'the empty tab');
  assert.equal(mailUnread.value, 0);
});

test('mail that arrives does not move the tab under the person; the next time they come in, it does', async () => {
  await enter();
  await until(() => tab() === 'Todos', 'Todos');
  mail.threads = [...mail.threads, important];
  await act(async () => { await loadMailUnread(); });
  await settle(4);
  assert.equal(tab(), 'Todos', 'still where they were');
  await leave();
  await enter();
  await until(() => tab() === 'Importantes', 'the important mail, on coming back');
  assert.equal(mailUnread.value, 1);
});

test('the tab the person chooses is kept when they leave and come back, even the one it had opened in', async () => {
  await enter();
  await until(() => tab() === 'Todos', 'Todos');
  await pick('Importantes');
  await until(() => /No hay correo importante/.test(text(box)), 'empty, but chosen');
  await leave();
  await enter();
  assert.equal(tab(), 'Importantes', 'chosen by them');
  await pick('Todos');
  mail.threads = [...mail.threads, important];
  await act(async () => { await loadMailUnread(); });
  await leave();
  await enter();
  assert.equal(tab(), 'Todos', 'and this one too');
});

test('«Ver los importantes» of Te toca goes to Importantes even when nothing classifies', async () => {
  mail.model = false;
  mail.threads.push(important);
  await act(async () => { await loadMailUnread(); });
  await act(async () => { openImportantMail(); });
  await enter();
  assert.equal(mailFilter.value, 'important');
  assert.equal(tab(), 'Importantes');
});

test('«Redactar» right on coming in opens the window: the accounts came with the read of the tab', async () => {
  await act(async () => { await loadMailUnread(); });
  let answer = (): void => {};
  const held = new Promise<void>((ok) => { answer = ok; });
  server.routes['GET /api/mail/inbox'] = async (c: { query: URLSearchParams }) => { await held; return inboxRoute(c); };
  await enter();
  const write = box.querySelector<HTMLButtonElement>('.bt-mail-compose-new')!;
  await act(async () => { write.click(); });
  assert.match(location.hash, /^#\/mail/, 'not sent to Ajustes');
  assert.equal(composeWindows.value.length, 1);
  composeWindows.value = [];
  answer();
});

test('the first read failing does not leave the screen waiting: the list says it and offers to retry', async () => {
  server.routes['GET /api/mail/inbox'] = () => failure(500, 'boom');
  await enter();
  await until(() => /Reintentar/.test(text(box)), 'the way to try again');
});

test('without accounts: one screen with what it is and a button straight to adding one', async () => {
  mail.accounts = false;
  mail.threads = [];
  await enter();
  await until(() => /Conecta tu correo/.test(text(box)), 'what Correo is');
  assert.equal(box.querySelector('.ds-md-nav'), null, 'no empty folders');
  assert.equal(box.querySelector('[role="tab"]'), null, 'no empty tabs');
  assert.equal(box.querySelector('input'), null, 'no search over nothing');
  assert.equal(box.querySelector('.bt-mail-compose-fab'), null, 'nothing to write from');
  const add = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Añadir cuenta')!;
  await act(async () => { add.click(); });
  assert.equal(location.hash, '#/settings/mail?add=1');
  const other = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Abrir Ajustes › Correo')!;
  await act(async () => { other.click(); });
  assert.equal(location.hash, '#/settings/mail', 'the rest of what mail has to set is one click away');
});

test('the first account added: coming back shows the mail, not the welcome', async () => {
  mail.accounts = false;
  mail.threads = [];
  await enter();
  await until(() => mailHome.value?.accounts.length === 0, 'no account yet');
  await leave();
  reset();
  await enter();
  await until(() => /Asunto n1/.test(text(box)), 'the mail of the new account');
});
