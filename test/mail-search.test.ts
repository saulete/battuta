import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { guardDataStore } from '../src/core/data-store.ts';
import { MailStore, type MailStoredMessage } from '../src/core/mail/store.ts';
import { localSearch, ownedAccounts, visibleAccount } from '../src/core/mail/search/index.ts';
import type { MailIo } from '../src/core/mail/service/deps.ts';
import { tempDir } from './helpers.ts';

const message = (account: string, n: number, over: Partial<MailStoredMessage> = {}): MailStoredMessage => ({
  account, folder: 'INBOX', uid: n, uidValidity: 1,
  messageId: `<${account}-${n}@example.com>`, inReplyTo: null, references: null,
  date: 1_000 + n, receivedAt: 1_000 + n,
  from: { name: 'Bea', address: 'bea@example.com' }, to: [{ name: null, address: 'ana@example.com' }], cc: [],
  subject: `Factura ${n}`, snippet: `El cuerpo de la factura ${n}`, text: `Hola, te paso la factura ${n}.`,
  html: null, attachments: [], hasAttachments: false, size: 10,
  ...over,
});

async function setup() {
  const { dir, cleanup } = await tempDir();
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  const dataStore = guardDataStore(raw, { id: 'p1', name: 'Ana' });
  const store = new MailStore({ store: dataStore, person: { id: 'p1', name: 'Ana' } });
  await store.open();
  await store.writeBatch('a1', 'INBOX', [
    message('a1', 1),
    message('a1', 2, { subject: 'Peña ✓', snippet: 'Una peña y una marca', text: 'La peña del club.' }),
    message('a1', 3, { folder: 'Facturas', subject: 'Marzo', text: 'La del mes, sin asunto.', from: { name: 'Compras', address: 'compras@example.com' }, to: [{ name: 'Ventas', address: 'ventas@example.com' }] }),
  ], { uidValidity: 1, lastUid: 3, baselineAt: 1_000 });
  await store.writeBatch('a2', 'INBOX', [message('a2', 1, { subject: 'Secreto de otra persona' })], { uidValidity: 1, lastUid: 1, baselineAt: 1_000 });
  const account = (id: string, owner: string) => ({
    id, name: id, address: `${id}@example.com`, aliases: [], user: id, provider: 'custom', createdAt: 0,
    usedBy: { kind: 'person' as const, id: owner }, imap: null, smtp: null,
  });
  const io = {
    d: { principalId: 'p1', home: dir },
    accounts: {
      accounts: () => [account('a1', 'p1'), account('a2', 'p2')],
      account: (id: string) => [account('a1', 'p1'), account('a2', 'p2')].find((one) => one.id === id) ?? null,
    },
    store,
    sentStore: null,
    access: null,
  } as unknown as MailIo;
  return { io, store, async close() { await raw.close().catch(() => {}); await cleanup(); } };
}

test('the local search finds sender, recipients, subject, snippet and body, in the person’s mailboxes only', async () => {
  const s = await setup();
  try {
    assert.deepEqual(ownedAccounts(s.io), ['a1']);
    const bySender = await localSearch(s.io, 'bea@example.com', 'all');
    assert.equal(bySender.threads.length, 2, 'the two received rows of the person');
    assert.ok(bySender.threads.every((row) => row.account === 'a1'));
    const byRecipient = await localSearch(s.io, 'ventas@example.com', 'all');
    assert.equal(byRecipient.threads.length, 1);
    assert.equal(byRecipient.threads[0]!.subject, 'Marzo');
    const byBody = await localSearch(s.io, 'sin asunto', 'all');
    assert.equal(byBody.threads.length, 1, 'a word only in the stored body');
    const bySubject = await localSearch(s.io, 'factura', 'all');
    assert.equal(bySubject.threads.length, 2);
    assert.equal((await localSearch(s.io, 'no está en ningún sitio', 'all')).threads.length, 0);
  } finally { await s.close(); }
});

test('accents and capitals do not matter, and a folder search stays in its folder', async () => {
  const s = await setup();
  try {
    const view = await localSearch(s.io, 'PENA', 'all');
    assert.equal(view.threads.length, 1);
    assert.equal(view.threads[0]!.subject, 'Peña ✓');
    const folder = await localSearch(s.io, 'factura', 'folder', 'a1', 'Facturas');
    assert.equal(folder.threads.length, 1);
    assert.equal(folder.threads[0]!.subject, 'Marzo');
  } finally { await s.close(); }
});

test('a mailbox of another person is never searched nor opened', async () => {
  const s = await setup();
  try {
    assert.equal((await localSearch(s.io, 'Secreto', 'all')).threads.length, 0, 'the other person’s row is not a result');
    assert.equal((await localSearch(s.io, 'Secreto', 'all', 'a2')).threads.length, 0, 'nor asked by its account');
    assert.throws(() => visibleAccount(s.io, 'a2'), (e: unknown) => (e as { code?: string }).code === 'not-found');
    assert.equal(visibleAccount(s.io, 'a1').id, 'a1');
  } finally { await s.close(); }
});

test('the search text never keeps a control character, and it never becomes an order', async () => {
  const s = await setup();
  try {
    const view = await localSearch(s.io, 'factura\r\nUID STORE 1 +FLAGS (\\Deleted)\u0000', 'all');
    assert.equal(view.query, 'factura UID STORE 1 +FLAGS (\\Deleted)');
    assert.equal(view.threads.length, 0, 'the whole text is searched, never run');
  } finally { await s.close(); }
});
