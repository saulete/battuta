import assert from 'node:assert/strict';
import test from 'node:test';
import { quote } from '../src/core/mail/imap.ts';
import { MailSearchError } from '../src/core/mail/search/index.ts';
import { MailService } from '../src/core/mail/service.ts';
import { MemorySecrets, setupMail } from './support/mail-service.ts';
import { until } from './until.ts';

/** A raw message for the account, with a body the search can only find in the account. */
const raw = (id: string, subject: string, body: string): string =>
  `Message-ID: <${id}@example.com>\r\nFrom: Bea <bea@example.com>\r\nTo: ana@example.com\r\nSubject: ${subject}\r\nDate: Mon, 7 Dec 2026 11:00:00 +0000\r\n\r\n${body}\r\n`;

test('a text with accents and an emoji goes as a literal, and the hit opens with its body from the account', async () => {
  const h = await setupMail({
    imap: { searchLiteralsOnly: true, capability: ['IMAP4rev1', 'IDLE', 'LITERAL+'] },
    before: async ({ imap }) => {
      imap.add('INBOX', raw('pena', 'Peña ✓', 'El cuerpo único que solo está en la cuenta.'));
      for (const n of [1, 2]) imap.add('INBOX', raw(`after-${n}`, `Después ${n}`, 'Otro.'));
    },
  });
  try {
    // A cap of two in the folder: the pass keeps the two newest, and Peña's is in the account alone,
    // as «Cargar más» leaves it (mail-more). Were it in the pass, the pass would keep it as its own.
    await h.service.saveMailSettings({ limits: { perFolder: 2 } });
    await h.service.checkNowAccount(h.accountId);
    await until(async () => (await h.store.list(h.accountId, { limit: 10 })).length === 2 && ((await h.store.minUid(h.accountId, 'INBOX')) ?? 0) > 1, 'the cap keeps two and the oldest is in the account');
    const from = h.imap.lines.length;
    const page = await h.service.mailSearchAccount('Peña ✓', 'all', h.accountId);
    assert.equal(page.threads.length, 1);
    assert.equal(page.threads[0]!.source, 'account');
    const sent = h.imap.lines.slice(from);
    assert.ok(sent.some((line) => line === 'UID SEARCH CHARSET UTF-8 TEXT Peña ✓'), `a UTF-8 literal, not a quoted string: ${sent.join(' | ')}`);
    const id = page.threads[0]!.id;
    const stored = await h.store.message(id);
    assert.equal(stored?.data.notified, true, 'a hit is never new mail');
    assert.equal(stored?.data.origin, 'window');
    assert.equal(stored?.data.rules, null);
    const mark = await h.store.mark(id);
    assert.equal(mark?.data.classify, 'skipped');
    assert.equal(mark?.data.preconnect, false);
    const thread = await h.service.mailThread(id);
    assert.ok(thread);
    assert.match(thread!.messages[0]!.text, /El cuerpo único que solo está en la cuenta/);
  } finally { await h.close(); }
});

test('Gmail’s own query is sent with X-GM-RAW when the server offers it', async () => {
  const h = await setupMail({ imap: { capability: ['IMAP4rev1', 'IDLE', 'X-GM-EXT-1'] } });
  try {
    const from = h.imap.lines.length;
    const page = await h.service.mailSearchAccount('from:bea factura', 'all', h.accountId);
    assert.ok(page.threads.length >= 1);
    assert.ok(h.imap.lines.slice(from).some((line) => line === 'UID SEARCH X-GM-RAW "from:bea factura"'), h.imap.lines.slice(from).join(' | '));
    const all = await h.service.mailSearchAccount('from:bea factura', 'all', undefined);
    assert.ok(all.threads.length >= 1, '«Todas las cuentas» asks each of the person’s mailboxes');
  } finally { await h.close(); }
});

test('Gmail with a text that is not ASCII gets it as a literal, and finds «Peña ✓»', async () => {
  const h = await setupMail({
    imap: { capability: ['IMAP4rev1', 'IDLE', 'X-GM-EXT-1', 'LITERAL+'], searchLiteralsOnly: true },
    before: async ({ imap }) => { imap.add('INBOX', raw('gmail-pena', 'Peña ✓', 'El cuerpo que solo está en la cuenta.')); },
  });
  try {
    const from = h.imap.lines.length;
    const page = await h.service.mailSearchAccount('Peña ✓', 'all', h.accountId);
    assert.equal(page.threads.length, 1);
    const sent = h.imap.lines.slice(from);
    assert.ok(sent.some((line) => line === 'UID SEARCH CHARSET UTF-8 X-GM-RAW Peña ✓'), `as a UTF-8 literal, not quoted: ${sent.join(' | ')}`);
    assert.ok(!sent.some((line) => line.includes('X-GM-RAW "')), 'the text never goes between quotes');
  } finally { await h.close(); }
});

test('a quoted, a backslash, a line break, a star and an accent never become another order', async () => {
  const h = await setupMail();
  try {
    const from = h.imap.lines.length;
    await h.service.mailSearchAccount('Factura "rara" \\ * SEARCH\r\nUID STORE 1 +FLAGS (\\Deleted)', 'all', h.accountId);
    const sent = h.imap.lines.slice(from);
    assert.equal(sent.filter((line) => line.startsWith('UID SEARCH TEXT ')).length, 1, 'one order, never two');
    assert.ok(sent.every((line) => !/[\r\n\u0000]/.test(line)));
    assert.throws(() => quote('a\r\nb'), (e: unknown) => (e as { code?: string }).code === 'injection');
  } finally { await h.close(); }
});

test('a search in another person’s mailbox is answered as a 404', async () => {
  const h = await setupMail();
  try {
    const other = new MailService({
      home: h.home, secrets: new MemorySecrets(), principalId: 'p2', principalName: 'Bea',
      store: h.dataStore, moduleOn: () => true,
    });
    await other.accounts.load();
    await assert.rejects(
      () => other.mailSearchAccount('Factura', 'all', h.accountId),
      (e: unknown) => e instanceof MailSearchError && e.code === 'not-found',
    );
  } finally { await h.close(); }
});

test('the server’s own answer never carries the text into an error', async () => {
  const h = await setupMail({ imap: { searchEchoRefusal: true } });
  try {
    await assert.rejects(
      () => h.service.mailSearchAccount('Factura secreta', 'all', h.accountId),
      (e: unknown) => e instanceof MailSearchError && e.code === 'failed' && !/Factura/.test(e.message),
    );
  } finally { await h.close(); }
});

test('a server without CHARSET UTF-8 says so and never gets the text as an order', async () => {
  const h = await setupMail({ imap: { searchCharset: false } });
  try {
    await assert.rejects(
      () => h.service.mailSearchAccount('Peña', 'all', h.accountId),
      (e: unknown) => e instanceof MailSearchError && e.code === 'unsupported-charset',
    );
  } finally { await h.close(); }
});

test('a slow account search can be cancelled and never holds the account’s watch', async () => {
  const h = await setupMail({ imap: { searchDelayMs: 400 } });
  try {
    await until(() => h.imap.idleCount() >= 1, 'the account’s watch is idle');
    const stop = new AbortController();
    const from = h.imap.lines.length;
    const pending = h.service.mailSearchAccount('Factura', 'all', h.accountId, undefined, stop.signal);
    await until(() => h.imap.lines.slice(from).some((line) => line.startsWith('UID SEARCH TEXT ')), 'the order left');
    assert.ok(h.imap.idleCount() >= 1, 'the watch keeps its own connection');
    stop.abort();
    await assert.rejects(pending, (e: unknown) => e instanceof MailSearchError && e.code === 'cancelled');
    const page = await h.service.mailSearchAccount('Factura', 'all', h.accountId);
    assert.ok(page.threads.length >= 1, 'the account answers again after a cancel');
  } finally { await h.close(); }
});

test('a window row is never written into a folder whose epoch changed', async () => {
  const h = await setupMail();
  try {
    await until(async () => (await h.store.state(h.accountId, 'INBOX')) !== null, 'the folder has its state');
    const saved = await h.store.writeWindow(h.accountId, 'INBOX', 999, [{
      account: h.accountId, folder: 'INBOX', uid: 500, uidValidity: 999,
      messageId: '<otra@example.com>', inReplyTo: null, references: null,
      date: 1_000, receivedAt: 1_000, from: { name: 'Bea', address: 'bea@example.com' },
      to: [], cc: [], subject: 'Otra', snippet: 'Otra', text: 'Otra', html: null,
      attachments: [], hasAttachments: false, size: 5, bodyMissing: true,
    }]);
    assert.equal(saved, 0);
    assert.equal(await h.store.message(await h.store.idOf({
      account: h.accountId, folder: 'INBOX', messageId: '<otra@example.com>', date: 1_000, from: { name: 'Bea', address: 'bea@example.com' }, subject: 'Otra', size: 5,
    })), null);
  } finally { await h.close(); }
});
