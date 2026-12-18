import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, nextFrame, settle, stateOf, text } from './web-dom.ts';
import { until } from './until.ts';
import type { MailInboxView, MailThreadRow, MailThreadView } from '../src/shared/mail.ts';

/**
 * The screen's own cases: no accounts, two accounts together, an empty tab, going back to the list
 * where it was, a thread by its address, the next thread after moving the open one, and the phone's
 * folders in their drawer with the focus inside.
 */
const row = (id: string, over: Partial<MailThreadRow> = {}): MailThreadRow => ({
  id, account: 'a1', accountName: 'Trabajo', accountAddress: 'ana@example.com',
  subject: `Asunto ${id}`, fromName: `Remitente ${id}`, from: `persona-${id}@example.com`,
  snippet: 'Un fragmento del correo.', receivedAt: Date.now() - 60_000, messages: 1,
  unread: false, important: false, label: 'normal', reason: null, archived: false, discarded: false, hasAttachments: false,
  ...over,
});
const thread = (one: MailThreadRow): MailThreadView => ({
  thread: one,
  messages: [{
    id: `m-${one.id}`, fromName: one.fromName, from: one.from, to: [{ name: 'Ana', address: 'ana@example.com' }],
    subject: one.subject, receivedAt: one.receivedAt, text: 'Hola.', snippet: 'Hola.',
    hasHtml: false, hasRemote: false, attachments: [], important: one.important, unread: one.unread,
  }],
});
const base: MailInboxView = {
  accounts: [{ id: 'a1', name: 'Trabajo', address: 'ana@example.com' }],
  threads: [row('t1', { unread: true, important: true, label: 'important' }), row('t2')],
  review: { rows: [], total: 0, failure: null },
  classifyError: null, filter: 'important', folders: [], unread: 1, unreadByAccount: {}, hasMore: false, updatedAt: Date.now(), model: true, criteria: true, sync: {},
};
let inbox: MailInboxView = base;
const server = fakeServer({
  'GET /api/mail/inbox': (c: { query: URLSearchParams }) => {
    const filter = (c.query.get('filter') ?? 'important') as MailInboxView['filter'];
    const account = c.query.get('account');
    return {
      ...inbox,
      filter,
      threads: filter === 'spam' ? [] : inbox.threads.filter((one) => !account || one.account === account),
    };
  },
  'GET /api/mail/thread/t1': thread(base.threads[0]!),
  'GET /api/mail/thread/t2': thread(base.threads[1]!),
  'GET /api/mail/drafts': { drafts: [] },
  'POST /api/mail/move': { id: 'mv1', label: 'normal', threads: 1, at: 1, expiresAt: 2 },
  'POST /api/mail/move/mv1/undo': { ok: true },
  'POST /api/mail/thread/t1/mark': { ok: true },
  'POST /api/mail/thread/t2/mark': { ok: true },
  // Archived in the account: nothing moved, so the reader stays on the thread in front.
  'POST /api/mail/relocate': { id: null, moved: 0, failed: 0, skipped: 1, target: null, created: false, expiresAt: 0 },
});
const { appState, routeId } = await import('../web/src/store.ts');
const { mailAccount, mailFilter, mailFolder, openMail } = await import('../web/src/mail.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { MailScreen } = await import('../web/src/screens/MailScreen.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = (await import('../web/src/store.ts')).t.value;
const box = document.createElement('div');
document.body.append(box);

afterEach(async () => {
  await act(async () => { render(null, box); });
  inbox = base;
  mailFilter.value = 'important';
  mailAccount.value = '';
  mailFolder.value = null;
  server.calls.length = 0;
});

async function at(hash: string): Promise<void> {
  location.hash = hash;
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await settle();
}
async function draw(): Promise<void> {
  await act(async () => { render(h(MailScreen, {}), box); });
  await settle(4);
}

test('without accounts the list says so and offers Ajustes › Correo', async () => {
  inbox = { ...base, accounts: [], threads: [], unread: 0 };
  await at('#/mail');
  await draw();
  await until(() => /Sin cuentas de correo/.test(text(box)), 'the no-accounts state');
  assert.match(text(box), /Añade una cuenta/);
  assert.match(text(box), /Abrir Ajustes/);
  assert.ok(box.querySelector('.ds-md-nav'), 'the folders column is still there');
});

test('«Todas las cuentas» and each one: picking an account reads it alone', async () => {
  inbox = {
    ...base,
    accounts: [{ id: 'a1', name: 'Trabajo', address: 'ana@example.com' }, { id: 'a2', name: 'Casa', address: 'ana@example.org' }],
    threads: [base.threads[0]!, row('t9', { account: 'a2', accountName: 'Casa', accountAddress: 'ana@example.org' })],
  };
  await at('#/mail');
  await draw();
  await until(() => !!box.querySelector('.ds-md-nav select'), 'the account picker');
  const select = box.querySelector<HTMLSelectElement>('.ds-md-nav select')!;
  assert.deepEqual([...select.options].map((o) => o.textContent), ['Todas las cuentas', 'Trabajo', 'Casa']);
  select.value = 'a2';
  select.dispatchEvent(new Event('change', { bubbles: true }));
  await until(() => mailAccount.value === 'a2', 'the chosen account');
  await until(() => server.to('GET /api/mail/inbox').some((c) => c.query.get('account') === 'a2'), 'the read of that account');
});

test('the column shows the real folders nested, with their UNSEEN, and one opens as its own filter', async () => {
  const { mailFolder } = await import('../web/src/mail.ts');
  inbox = {
    ...base,
    folders: [
      { account: 'a1', name: 'INBOX', display: 'INBOX', role: 'inbox', parent: null, depth: 0, selectable: true, synced: true, unread: 4 },
      { account: 'a1', name: 'Proyectos', display: 'Proyectos', role: null, parent: null, depth: 0, selectable: true, synced: true, unread: 2 },
      { account: 'a1', name: 'Proyectos/Clientes', display: 'Clientes', role: null, parent: 'Proyectos', depth: 1, selectable: true, synced: true, unread: 1 },
      { account: 'a1', name: 'Junk', display: 'Junk', role: 'junk', parent: null, depth: 0, selectable: true, synced: true, unread: 3 },
      { account: 'a1', name: 'Trash', display: 'Trash', role: 'trash', parent: null, depth: 0, selectable: true, synced: true, unread: 7 },
    ],
  };
  await at('#/mail');
  await draw();
  await until(() => !!box.querySelector('.bt-mail-nav .ds-tree'), 'the tree of folders');
  const nav = box.querySelector<HTMLElement>('.bt-mail-nav')!;
  assert.match(text(nav), /Todos los correos/);
  assert.match(text(nav), /Borradores/);
  assert.match(text(nav), /Proyectos/);
  assert.match(text(nav), /Clientes/);
  assert.match(text(nav), /Spam/);
  assert.match(text(nav), /Papelera/);
  assert.match(text(nav), /Carpetas/);
  assert.ok(nav.querySelector('.ds-tree-kids'), 'the nested level has its guide line');
  // The real Junk of the account is a tree row of its own; its Trash is the fixed «Papelera», which
  // shows the real Trash of every account at once. «Spam» is Battuta's spam label.
  assert.equal([...nav.querySelectorAll('.ds-tree .ds-row')].filter((b) => /^Junk/.test(text(b).trim())).length, 1, 'the account’s junk, in the tree');
  assert.equal([...nav.querySelectorAll('.ds-tree .ds-row')].filter((b) => /^Trash/.test(text(b).trim())).length, 0, 'its Trash is the fixed entry, not a second row');
  const fixedSpam = [...nav.querySelectorAll<HTMLButtonElement>('.ds-row')].find((b) => text(b).trim().startsWith('Spam'))!;
  await act(async () => { fixedSpam.click(); });
  await settle(4);
  assert.equal(mailFilter.value, 'spam', 'Spam is the label filter, not the account’s folder');
  const fixedTrash = [...nav.querySelectorAll<HTMLButtonElement>('.ds-row')].find((b) => text(b).trim().startsWith('Papelera'))!;
  await act(async () => { fixedTrash.click(); });
  await settle(4);
  assert.equal(mailFilter.value, 'discarded', 'Papelera is the accounts’ real Trash, with its account chosen too');
  const inboxRow = [...nav.querySelectorAll<HTMLButtonElement>('.ds-row')].find((b) => text(b).includes('Recibidos'))!;
  assert.match(inboxRow.textContent ?? '', /4/, 'the UNSEEN of the inbox');
  const clients = [...nav.querySelectorAll<HTMLButtonElement>('.ds-row')].find((b) => text(b).includes('Clientes'))!;
  await act(async () => { clients.click(); });
  await settle(4);
  assert.equal(mailAccount.value, 'a1', 'the folder picks its account');
  assert.equal(mailFilter.value, 'folder');
  assert.equal(mailFolder.value?.name, 'Proyectos/Clientes');
  await until(() => server.to('GET /api/mail/inbox').some((c) => c.query.get('filter') === 'folder' && c.query.get('folder') === 'Proyectos/Clientes' && c.query.get('account') === 'a1'), 'the folder read');
  await until(() => !!box.querySelector('.bt-mail-pagehead') && /Clientes/.test(text(box.querySelector('.bt-mail-pagehead')!)), 'the folder heading');
});

test('the column lists every folder, marks those beyond the cap without content and says so when opened', async () => {
  inbox = {
    ...base,
    folders: [
      { account: 'a1', name: 'INBOX', display: 'INBOX', role: 'inbox', parent: null, depth: 0, selectable: true, synced: true, unread: 1 },
      { account: 'a1', name: 'Oculta', display: 'Oculta', role: null, parent: null, depth: 0, selectable: true, synced: false, hidden: true, unread: 0 },
      ...Array.from({ length: 30 }, (_, i) => ({
        account: 'a1', name: `Carpeta ${i + 1}`, display: `Carpeta ${i + 1}`, role: null, parent: null, depth: 0,
        selectable: true, synced: i < 2, unread: i === 29 ? 4 : 0,
      })),
    ],
  };
  await at('#/mail');
  await draw();
  await until(() => /Carpeta 30/.test(text(box.querySelector('.bt-mail-nav')!)), 'every folder in the column');
  const nav = box.querySelector<HTMLElement>('.bt-mail-nav')!;
  assert.doesNotMatch(text(nav), /Oculta/, 'a folder hidden in Settings stays out of the column');
  const beyond = [...nav.querySelectorAll<HTMLButtonElement>('.bt-mail-nav-account .ds-row')].find((b) => text(b).includes('Carpeta 30'))!;
  assert.match(text(beyond), /Sin contenido/, 'a folder outside the cap says it has no content');
  assert.match(beyond.getAttribute('aria-label') ?? '', /Carpeta 30, Sin contenido, 4 sin leer/);
  await act(async () => { beyond.click(); });
  await settle(4);
  assert.equal(mailFolder.value?.name, 'Carpeta 30');
  assert.equal(mailFilter.value, 'folder');
  await until(() => /Battuta no lee esta carpeta/.test(text(box)), 'the folder outside the cap says so');
  assert.doesNotMatch(text(box), /Esta carpeta no tiene correo/, 'it never pretends to be empty');
});

test('an empty tab says it, and «Por revisar» empty says nothing', async () => {
  inbox = { ...base, threads: [], unread: 0, review: { rows: [], total: 0, failure: null } };
  await at('#/mail');
  await draw();
  await until(() => /No hay correo importante/.test(text(box)), 'the empty tab');
  assert.equal(box.querySelector('.bt-mail-review'), null, 'no empty review block');
});

test('going back from a thread: the list keeps its place and its selection', async () => {
  await at('#/mail');
  await draw();
  await until(() => !!box.querySelector('.bt-mail-rows .ds-row'), 'the rows');
  const list = box.querySelector<HTMLElement>('.bt-mail-listbody')!;
  list.scrollTop = 120;
  list.dispatchEvent(new Event('scroll'));
  const check = box.querySelector<HTMLInputElement>('.bt-mail-rows .bt-mail-row input[type="checkbox"]')!;
  await act(async () => { check.click(); });
  await settle();
  assert.ok(box.querySelector('.bt-mail-selbar'), 'the selection is open');
  await act(async () => { openMail('t2'); });
  await settle(4);
  await until(() => !!box.querySelector('.bt-mail-reader'), 'the thread');
  await act(async () => { box.querySelector<HTMLButtonElement>('.bt-mail-back')!.click(); });
  await settle(4);
  await until(() => !!box.querySelector('.bt-mail-rows .ds-row'), 'the list again');
  assert.equal(box.querySelector<HTMLElement>('.bt-mail-listbody')!.scrollTop, 120, 'its place');
  const again = box.querySelector<HTMLButtonElement>('.bt-mail-rows .bt-mail-row .ds-row')!;
  assert.equal(again.getAttribute('aria-pressed'), 'true', 'and its selection');
  assert.ok(box.querySelector('.bt-mail-selbar'));
});

test('a thread in the address opens on its own, before the list is read', async () => {
  await at('#/mail/t1');
  await draw();
  assert.equal(routeId.value, 't1');
  await until(() => !!box.querySelector('.bt-mail-reader'), 'the thread of the address');
  assert.match(text(box.querySelector('.bt-mail-reader')!), /Asunto t1/);
  await settle(4);
  await until(() => !!box.querySelector('.bt-mail-list .bt-mail-rows .ds-row'), 'the list behind it, for the way back');
});

test('moving the open thread opens the next, with the undo of the move', async () => {
  const { toast } = await import('../web/src/toast.ts');
  await act(async () => { toast.value = null; });
  await at('#/mail');
  await draw();
  await until(() => !!box.querySelector('.bt-mail-rows .ds-row'), 'the rows');
  await act(async () => { box.querySelector<HTMLElement>('.bt-mail-rows .ds-row')!.click(); });
  await settle(4);
  await until(() => location.hash === '#/mail/t1', 'the first thread');
  await until(() => !!box.querySelector('.bt-mail-reader'), 'its reader');
  const normal = [...box.querySelectorAll<HTMLButtonElement>('.bt-mail-movestrip button')].find((b) => text(b) === tr('mail.labelNormal'));
  assert.ok(normal, 'the classification');
  await act(async () => { normal.click(); });
  await until(() => server.to('POST /api/mail/move').length === 1, 'the move');
  await until(() => location.hash === '#/mail/t2', 'the next thread takes its place');
  await until(() => toast.value?.text === 'Movido a Normal.', 'its undo');
  assert.ok(toast.value?.undo, 'the undo is there');
});

test('with the reader open the keys follow it: J opens the next and A archives the one in front', async () => {
  await at('#/mail');
  await draw();
  await until(() => !!box.querySelector('.bt-mail-rows .ds-row'), 'the rows');
  await act(async () => { openMail('t1'); });
  await settle(4);
  await until(() => routeId.value === 't1' && !!box.querySelector('.bt-mail-reader'), 'the first thread');
  // The list is hidden behind the reader: J is the reader's «next», not a row nobody sees.
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j' })); });
  await settle(4);
  await until(() => routeId.value === 't2', 'the next thread, by its key');
  await until(() => !!box.querySelector('.bt-mail-reader'), 'the reader of the next');
  await nextFrame();
  assert.ok(box.querySelector('.bt-mail-reader')!.contains(document.activeElement), 'the focus follows the reader');
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' })); });
  await until(() => server.to('POST /api/mail/relocate').length === 1, 'A archives the thread in front');
  assert.deepEqual(server.to('POST /api/mail/relocate')[0]!.body, { ids: ['t2'], from: { kind: 'inbox' }, to: { kind: 'archive' } });
  assert.ok(box.querySelector('.bt-mail-reader')!.contains(document.activeElement), 'the focus stays in the reader');
});

test('the folders of the phone open in their drawer, with the focus inside, and Esc gives it back', async () => {
  await at('#/mail');
  await draw();
  await until(() => !!box.querySelector('.bt-mail-rows .ds-row'), 'the rows');
  const open = box.querySelector<HTMLButtonElement>('.bt-mail-mobile-head button')!;
  assert.equal(open.getAttribute('aria-label'), 'Carpetas');
  open.focus();
  await act(async () => { open.click(); });
  await settle(4);
  await until(() => !!box.querySelector('.ds-drawer'), 'the drawer');
  await until(() => box.querySelector('.ds-drawer')!.contains(document.activeElement), 'the focus inside the drawer');
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  await settle(4);
  await until(() => !box.querySelector('.ds-drawer'), 'the drawer closed');
  await until(() => document.activeElement === open, 'the focus comes back to its button');
});

test('on a phone the focus goes to the way back and comes back to the row', async () => {
  const wide = globalThis.matchMedia;
  globalThis.matchMedia = ((query: string) => ({ ...wide(query), matches: /max-width:\s*899/.test(query) })) as typeof globalThis.matchMedia;
  try {
    await at('#/mail');
    await draw();
    await until(() => !!box.querySelector('.bt-mail-rows .ds-row'), 'the rows');
    const row = box.querySelector<HTMLButtonElement>('.bt-mail-rows .ds-row')!;
    row.focus();
    await act(async () => { row.click(); });
    await settle(4);
    await until(() => !!box.querySelector('.bt-mail-reader'), 'the thread');
    assert.equal(document.activeElement, box.querySelector('.bt-mail-back'), 'the focus on «‹ Recibidos», not on the hidden row');
    await act(async () => { box.querySelector<HTMLButtonElement>('.bt-mail-back')!.click(); });
    await settle(4);
    await until(() => !!box.querySelector('.bt-mail-rows .ds-row'), 'the list');
    assert.equal(document.activeElement, box.querySelector('.bt-mail-rows .ds-row'), 'and back on the row that opened it');
  } finally {
    globalThis.matchMedia = wide;
  }
});

test('the tabs are walked with the arrow keys, and the chosen one changes', async () => {
  await at('#/mail');
  await draw();
  await until(() => !!box.querySelector('.bt-mail-tabs [role="tab"][aria-selected="true"]'), 'the tabs');
  const active = box.querySelector<HTMLButtonElement>('.bt-mail-tabs [role="tab"][aria-selected="true"]')!;
  active.focus();
  await act(async () => { active.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
  await settle(3);
  await until(() => mailFilter.value === 'normal', 'the next tab');
  const next = box.querySelector<HTMLButtonElement>('.bt-mail-tabs [role="tab"][aria-selected="true"]')!;
  assert.equal(document.activeElement, next, 'the focus walks with the tabs');
});
