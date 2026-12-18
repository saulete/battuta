import assert from 'node:assert/strict';
import test from 'node:test';
import type { MailStoredMessage } from '../src/core/mail/store.ts';
import { setupMail } from './support/mail-service.ts';
import { until } from './until.ts';

const raw = (n: number): string =>
  `Message-ID: <mas-${n}@example.com>\r\nFrom: Bea <bea@example.com>\r\nTo: ana@example.com\r\nSubject: Correo ${n}\r\nDate: Mon, 7 Dec 2026 12:${String(n % 60).padStart(2, '0')}:00 +0000\r\n\r\nCuerpo ${n}\r\n`;

const windowMessage = (account: string, n: number, receivedAt: number): MailStoredMessage => ({
  account, folder: 'INBOX', uid: 10_000 + n, uidValidity: 1,
  messageId: `<ventana-${n}@example.com>`, inReplyTo: null, references: null,
  date: receivedAt, receivedAt,
  from: { name: 'Bea', address: 'bea@example.com' }, to: [], cc: [],
  subject: `Ventana ${n}`, snippet: `Ventana ${n}`, text: `Ventana ${n}`,
  html: null, attachments: [], hasAttachments: false, size: 10, bodyMissing: true,
});

test('«Cargar más» asks the account for the page below the folder’s cap, without moving the cap or its last UID', async () => {
  const h = await setupMail({
    before: async ({ imap }) => { for (let n = 2; n <= 60; n++) imap.add('INBOX', raw(n)); },
  });
  try {
    await h.service.saveMailSettings({ limits: { perFolder: 10 } });
    await h.service.checkNowAccount(h.accountId);
    await until(async () => {
      const rows = await h.store.list(h.accountId, { limit: 100 });
      return rows.length === 10 && ((await h.store.minUid(h.accountId, 'INBOX')) ?? 0) > 1;
    }, 'the cap keeps ten and the older ones are in the account');
    const view = await h.service.mailInbox('folder', h.accountId, 60, 0, 'INBOX');
    assert.equal(view.hasOlder, true, 'the account has mail below the ten');
    const state = await h.store.state(h.accountId, 'INBOX');
    const lastUid = state!.lastUid;
    const minBefore = await h.store.minUid(h.accountId, 'INBOX');
    const page = await h.service.mailFolderOlder(h.accountId, 'INBOX');
    assert.equal(page.threads.length, 50);
    assert.ok(page.threads.some((thread) => thread.subject === 'Correo 50'));
    assert.equal(page.hasMore, false, 'the folder ends at the first message');
    const minAfter = await h.store.minUid(h.accountId, 'INBOX');
    assert.ok(minAfter !== null && minBefore !== null && minAfter < minBefore);
    assert.equal((await h.store.state(h.accountId, 'INBOX'))!.lastUid, lastUid, 'the pass’s line does not move');
    const searches = h.imap.lines.filter((line) => line.startsWith('UID SEARCH UID 1:')).length;
    const again = await h.service.mailFolderOlder(h.accountId, 'INBOX');
    assert.deepEqual(again, { threads: [], hasMore: false });
    assert.equal(h.imap.lines.filter((line) => line.startsWith('UID SEARCH UID 1:')).length, searches, 'at the first message no order is sent');
  } finally { await h.close(); }
});

test('the rows outside the pass keep their own cap of 500 per account and never drop a mark waiting', async () => {
  const h = await setupMail();
  try {
    await until(async () => (await h.store.state(h.accountId, 'INBOX')) !== null, 'the folder has its state');
    const messages = Array.from({ length: 600 }, (_, i) => windowMessage(h.accountId, i, 1_000 + i));
    assert.equal(await h.store.writeWindow(h.accountId, 'INBOX', 1, messages), 600);
    const first = messages[0]!;
    const firstId = h.store.idOf(first);
    await h.store.mark(firstId, { seenPending: true, flagsPending: true });
    assert.equal(await h.store.trimWindow(h.accountId, 500), 100);
    const rows = (await h.store.list(h.accountId, { limit: 1_000 })).filter((row) => row.data.origin === 'window');
    assert.equal(rows.length, 500);
    assert.ok(await h.store.message(firstId), 'a mark waiting is never trimmed away');
  } finally { await h.close(); }
});
