import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { guardDataStore } from '../src/core/data-store.ts';
import { MailAccounts, MailAccountError } from '../src/core/mail/accounts.ts';
import { MailStore, storedMessageOf, type MailStoredMessage } from '../src/core/mail/store.ts';
import { MailService } from '../src/core/mail/service.ts';
import { parseMail } from '../src/core/mail/mime.ts';
import { startImapServer, type ImapServer } from './support/imap-server.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { SecretError, type Secrets, type SecretsKind } from '../src/system/secrets.ts';

/**
 * «Pasar a IMAP»: an account an earlier version read by POP is not synced; passing it to IMAP signs
 * in first, changes mail.json in one write, keeps the id, password, aliases and owner, and the first
 * IMAP window finds the POP rows by their Message-ID: label, reason and read mark stay, nothing is
 * duplicated and nothing goes to the model.
 */
class MemorySecrets implements Secrets {
  kind: SecretsKind = 'file';
  /** A store that refuses to save (locked, read-only), as a keychain can. */
  refuseSet = false;
  readonly values = new Map<string, string>();
  async get(name: string): Promise<string | null> { return this.values.get(name) ?? null; }
  async set(name: string, value: string): Promise<void> {
    if (this.refuseSet) throw new SecretError('locked');
    this.values.set(name, value);
  }
  async delete(name: string): Promise<void> { this.values.delete(name); }
  async check(): Promise<{ ok: true }> { return { ok: true }; }
}

const raw = (id: string | null, subject: string): string => [
  'From: Bea <bea@example.com>', 'To: Ana <ana@example.com>', `Subject: ${subject}`,
  'Date: Mon, 30 Nov 2026 10:00:00 +0000', ...(id ? [`Message-ID: <${id}@example.com>`] : []),
  'Content-Type: text/plain; charset=utf-8', '', 'Hola.', '',
].join('\r\n');

async function closedPort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((resolve) => s.close(() => resolve()));
  return port;
}

/** What POP saved for one message: parsed and stored as the POP download did, in INBOX. */
async function popRow(account: string, n: number, text: string, label: Partial<MailStoredMessage>): Promise<MailStoredMessage> {
  const mail = await parseMail(Buffer.from(text));
  return { ...storedMessageOf(account, 'INBOX', n, 1, mail, mail.date ?? 1_000), origin: 'sync', notified: true, classify: 'done', ...label };
}

/**
 * A home with an account as an earlier version saved it (POP, its password in the store) and a
 * test IMAP server for the same mailbox.
 */
async function setup(o: { principal?: string; imapPassword?: string; imap?: ImapServer; sync?: boolean; gapMs?: number } = {}) {
  const principal = o.principal ?? 'p1';
  const { dir, cleanup } = await tempDir();
  const secrets = new MemorySecrets();
  const imap = o.imap ?? await startImapServer({ user: 'ana', password: o.imapPassword ?? 'secreto', mailboxes: ['INBOX'] });
  const accounts = new MailAccounts({ home: dir, secrets, principalId: principal });
  await accounts.load();
  await accounts.setLimits({ perFolder: 50 });
  const added = await accounts.add({
    name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
    imap: { host: '127.0.0.1', port: imap.port, tls: 'plain' },
    smtp: { host: '127.0.0.1', port: 2525, tls: 'plain' }, aliases: ['ana.alias@example.com'], ...(o.sync ? { sync: true } : {}),
  }, 'secreto');
  const file = join(dir, 'mail.json');
  const saved = JSON.parse(await readFile(file, 'utf8'));
  delete saved.accounts[0].imap;
  saved.accounts[0].pop = { host: '127.0.0.1', port: 1, tls: 'plain' };
  await writeFile(file, JSON.stringify(saved));
  const rawStore = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  const data = guardDataStore(rawStore, { id: principal, name: 'Ana' });
  const store = new MailStore({ store: data, person: { id: principal, name: 'Ana' } });
  await store.open();
  const events: string[] = [];
  const service = new MailService({
    home: dir, secrets, principalId: principal, principalName: 'Ana', store: data, moduleOn: () => true,
    publish: (type) => { events.push(type); }, resolveMx: async () => [], checkGapMs: o.gapMs ?? 0,
  });
  return {
    dir, file, imap, secrets, id: added.id, store, data, service, events,
    async close() {
      await service.stop().catch(() => {});
      await rawStore.close().catch(() => {});
      if (!o.imap) await imap.close().catch(() => {});
      await cleanup();
    },
  };
}

test('an account saved with POP loads without error, is not synced and says so, and «Comprobar ahora» says why', async () => {
  const s = await setup();
  try {
    await s.service.start();
    const view = await s.service.mailSettings();
    const a = view.accounts.find((x) => x.id === s.id)!;
    assert.equal(a.pop?.host, '127.0.0.1');
    assert.deepEqual(a.status, { state: 'needs-action', reason: 'pop' });
    const inbox = await s.service.mailInbox('all');
    assert.deepEqual(inbox.sync[s.id], { state: 'needs-action', reason: 'pop' });
    assert.deepEqual(await s.service.checkNowAccount(s.id), { account: s.id, state: 'failed', fetched: 0, reason: 'pop' });
    await s.service.retryAccount(s.id);
    assert.equal(s.imap.loginCount(), 0, 'nothing signed in for it');
    await assert.rejects(s.service.editAccount(s.id, { name: 'Otro' }), (e: unknown) => e instanceof MailAccountError && e.message === 'bad-input: pop-unsupported');
  } finally { await s.close(); }
});

test('«Pasar a IMAP» keeps the id, password, aliases and owner, and every message keeps its label, marks and reason', async () => {
  // An old file with `sync` on: it reads, and the account passed to IMAP is a client like any other.
  const s = await setup({ sync: true });
  try {
    const a = s.imap.add('INBOX', raw('a', 'Importante'));
    const b = s.imap.add('INBOX', raw('b', 'Boletín'));
    s.imap.add('INBOX', raw(null, 'Sin identificador'));
    s.imap.add('INBOX', raw('d', 'Nuevo en IMAP'));
    s.imap.setUidValidity('INBOX', 7);
    // What POP had saved, with the labels the person and the rules gave.
    const rows = [
      await popRow(s.id, 1, raw('a', 'Importante'), { category: 'important', important: true, reason: 'thread-replied' }),
      await popRow(s.id, 2, raw('b', 'Boletín'), { category: 'bulletin', reason: 'list' }),
      await popRow(s.id, 3, raw(null, 'Sin identificador'), { category: 'spam', reason: 'blocked' }),
    ];
    await s.store.writeBatch(s.id, 'INBOX', rows, { uidValidity: 1, lastUid: 3 });
    await s.store.clearState(s.id);
    const [idA, idB] = [s.store.idOf(rows[0]!), s.store.idOf(rows[1]!)];
    await s.store.mark(idA, { seen: true });
    await s.store.mark(idB, { manual: true, manualLabel: 'bulletin' });
    const before = Object.fromEntries((await s.store.marks(s.id)).map((m) => [m.id, m.data]));
    await s.service.start();

    const proposal = await s.service.imapProposal(s.id);
    assert.deepEqual(proposal, { host: '127.0.0.1', port: 143, tls: 'plain' }, 'the POP host on the IMAP port');
    const r = await s.service.passToImap(s.id, { imap: { host: '127.0.0.1', port: s.imap.port, tls: 'plain' } });
    assert.deepEqual(r, { ok: true, imap: { host: '127.0.0.1', port: s.imap.port, tls: 'plain' } });

    const saved = JSON.parse(await readFile(s.file, 'utf8')).accounts[0];
    assert.equal(saved.id, s.id);
    assert.equal(saved.pop, undefined);
    assert.deepEqual(saved.imap, { host: '127.0.0.1', port: s.imap.port, tls: 'plain' });
    assert.deepEqual(saved.aliases, ['ana.alias@example.com']);
    assert.deepEqual(saved.usedBy, { kind: 'person', id: 'p1' });
    assert.equal('sync' in saved, false, 'the old switch is not written again');
    assert.equal(Buffer.from(s.secrets.values.get(`mail.${s.id}`)!, 'base64url').toString('utf8'), 'secreto', 'the password stayed');

    // The first IMAP window: the new message comes, the old rows get their IMAP UID.
    await until(async () => (await s.store.list(s.id, { limit: 50 })).some((m) => m.data.messageId === '<d@example.com>'), 'the new message');
    await until(async () => Number((await s.store.message(idA))?.data.uid) === a.uid, 'the old row with its IMAP UID');
    assert.equal(Number((await s.store.message(idB))?.data.uid), b.uid);
    const list = await s.store.list(s.id, { limit: 50 });
    const ids = list.map((m) => m.data.messageId);
    assert.equal(ids.filter((x) => x === '<a@example.com>').length, 1, 'not duplicated');
    assert.equal(ids.filter((x) => x === '<b@example.com>').length, 1, 'not duplicated');
    assert.equal(list.length, 4, 'the message without a Message-ID is found by its fingerprint too');
    // Read in the account decides: what POP marked read only in Battuta is unread on the server, and
    // the first pass takes that without writing anything there.
    await until(async () => (await s.store.mark(idA))?.data.serverSeen === false, 'the server’s read state taken');
    const after = Object.fromEntries((await s.store.marks(s.id)).map((m) => [m.id, m.data]));
    for (const id of [idA, idB, s.store.idOf(rows[2]!)]) {
      for (const field of ['category', 'important', 'reason', 'manual', 'manualLabel', 'classify', 'model']) {
        assert.deepEqual(after[id]![field], before[id]![field], `${field} of ${id} kept`);
      }
    }
    assert.equal(before[idA]!.seen, true);
    assert.equal(after[idA]!.seen, false, 'unread as in the account');
    assert.equal(s.imap.commands.some((c) => c === 'UID STORE' || c === 'STORE'), false, 'nothing written');
    assert.equal(Number((await s.store.message(idA))?.data.uidValidity), 7, 'linked again with the server’s epoch, UID and epoch together');
    // What IMAP brings that POP never had is the sync's own first window: treated, no notice, and a
    // Normal one with the «before connecting» mark that «Clasificarlos ahora» reads.
    const fresh = list.find((m) => m.data.messageId === '<d@example.com>')!;
    assert.equal(after[fresh.id]!.classify, 'skipped', 'old mail of the first window does not go to the model');
    assert.equal(after[fresh.id]!.category, 'normal');
    assert.equal(after[fresh.id]!.preconnect, true, 'it stays offered to «Clasificarlos ahora»');
    assert.equal(fresh.data.notified, true, 'no notice for it');
    assert.deepEqual((await s.service.mailSettings()).accounts[0]!.status?.reason, undefined, 'no longer «sin admitir»');
    assert.equal(await s.store.clearPop(s.id), 0, 'the POP UIDLs were dropped');
  } finally { await s.close(); }
});

test('an account with no mail saved passes to IMAP and gets its first window', async () => {
  const s = await setup();
  try {
    s.imap.add('INBOX', raw('x', 'Primero'));
    await s.service.start();
    const r = await s.service.passToImap(s.id, { imap: { host: '127.0.0.1', port: s.imap.port, tls: 'plain' } });
    assert.equal(r.ok, true);
    await until(async () => (await s.store.count(s.id)) === 1, 'the first window');
  } finally { await s.close(); }
});

test('a POP row IMAP does not find stays unlinked: on a server with epoch 1, an action on it touches no message', async () => {
  // POP saved its order number as UID and 1 as epoch; this server's epoch is 1 too, and its UID 1 is
  // another message. Without unlinking, archiving the old row would move that other message.
  const imap = await startImapServer({ user: 'ana', password: 'secreto', readOnly: false, mailboxes: ['INBOX', 'Archive'], specialUse: { Archive: ['\\Archive'] } });
  const s = await setup({ imap });
  try {
    const other = imap.add('INBOX', raw('other', 'Otro mensaje'));
    assert.equal(other.uid, 1);
    const gone = await popRow(s.id, 1, raw('gone', 'Borrado del servidor'), { category: 'important', important: true });
    await s.store.writeBatch(s.id, 'INBOX', [gone], { uidValidity: 1, lastUid: 1 });
    await s.store.clearState(s.id);
    const goneId = s.store.idOf(gone);
    assert.equal(Number((await s.store.message(goneId))?.data.uid), 1, 'POP left its order number');
    await s.service.start();
    assert.equal((await s.service.passToImap(s.id, { imap: { host: '127.0.0.1', port: imap.port, tls: 'plain' } })).ok, true);
    await until(async () => (await s.store.list(s.id, { limit: 10 })).some((m) => m.data.messageId === '<other@example.com>'), 'the first window');
    const row = (await s.store.message(goneId))!;
    assert.deepEqual([Number(row.data.uid), String(row.data.uidValidity)], [0, '0'], 'unlinked');
    // An action on the old row: the server is not touched.
    const before = imap.commands.length;
    const r = await s.service.relocate([goneId], { kind: 'inbox' }, { kind: 'archive' });
    assert.deepEqual([r.moved, r.failed, r.error], [0, 1, 'not-found']);
    const sent = imap.commands.slice(before);
    assert.ok(!sent.some((c) => /^(UID )?(MOVE|COPY|STORE|EXPUNGE)$/.test(c)), `nothing written: ${sent.join(', ')}`);
    assert.equal(imap.mailboxes.get('INBOX')!.messages.length, 1, 'the other message is still in INBOX');
    assert.equal(imap.mailboxes.get('Archive')!.messages.length, 0);
  } finally { await s.close(); await imap.close(); }
});

test('a stop between saving mail.json and clearing the POP UIDLs is cleaned at the next start, and again is harmless', async () => {
  const s = await setup();
  const ctx = { person: { id: 'p1', name: 'Ana' }, actor: { kind: 'app' as const, id: 'mail' } };
  const popRows = async (): Promise<string[]> => (await s.data.find(ctx, 'mail.pop', { limit: 100 })).map((r) => String(r.data.account));
  try {
    await s.data.insert(ctx, 'mail.pop', [
      { id: createHash('sha256').update('u1').digest('hex'), scope: { kind: 'all' }, data: { account: s.id, uidl: 'u1', at: 1 } },
      { id: createHash('sha256').update('u2').digest('hex'), scope: { kind: 'all' }, data: { account: 'still-pop', uidl: 'u2', at: 1 } },
    ]);
    // The other account still reads by POP: its UIDLs stay until it passes.
    const saved = JSON.parse(await readFile(s.file, 'utf8'));
    saved.accounts.push({ ...saved.accounts[0], id: 'still-pop', address: 'otra@example.com', aliases: [] });
    // What «Pasar a IMAP» saved just before the stop: this account is IMAP, its UIDLs not cleared yet.
    delete saved.accounts[0].pop;
    saved.accounts[0].imap = { host: '127.0.0.1', port: s.imap.port, tls: 'plain' };
    await writeFile(s.file, JSON.stringify(saved));
    assert.deepEqual((await popRows()).sort(), [s.id, 'still-pop'].sort());
    await s.service.start();
    await until(async () => (await popRows()).length === 1, 'the cleanup at start');
    assert.deepEqual(await popRows(), ['still-pop']);
    await s.service.stop();
    await s.service.start();
    await s.service.mailSettings();
    assert.deepEqual(await popRows(), ['still-pop'], 'a second start finds nothing to do');
  } finally { await s.close(); }
});

test('when IMAP refuses the password or does not answer, the account stays POP «sin admitir» and nothing is deleted', async () => {
  const s = await setup({ imapPassword: 'otra' });
  try {
    const row = await popRow(s.id, 1, raw('a', 'Uno'), { category: 'important', important: true });
    await s.store.writeBatch(s.id, 'INBOX', [row], { uidValidity: 1, lastUid: 1 });
    await s.store.clearState(s.id);
    await s.service.start();
    const before = await readFile(s.file, 'utf8');
    const refused = await s.service.passToImap(s.id, { imap: { host: '127.0.0.1', port: s.imap.port, tls: 'plain' } });
    assert.equal(refused.ok, false);
    assert.equal(refused.reason, 'rejected');
    const port = await closedPort();
    const silent = await s.service.passToImap(s.id, { imap: { host: '127.0.0.1', port, tls: 'plain' } });
    assert.deepEqual([silent.ok, silent.reason], [false, 'unreachable']);
    assert.equal(await readFile(s.file, 'utf8'), before, 'mail.json was not touched');
    assert.deepEqual((await s.service.mailSettings()).accounts[0]!.status, { state: 'needs-action', reason: 'pop' });
    assert.equal(await s.store.count(s.id), 1, 'its mail is still there');
    assert.equal((await s.store.mark(s.store.idOf(row)))?.data.category, 'important');
  } finally { await s.close(); }
});

test('the stored password only goes to the proposed or the POP host: another host needs it typed, and then it is saved', async () => {
  const s = await setup();
  try {
    await s.service.start();
    await assert.rejects(s.service.passToImap(s.id, { imap: { host: 'localhost', port: s.imap.port, tls: 'plain' } }),
      (e: unknown) => e instanceof MailAccountError && e.message === 'bad-input: password-needed');
    assert.equal(s.imap.loginCount(), 0, 'nothing was sent anywhere');
    assert.ok(JSON.parse(await readFile(s.file, 'utf8')).accounts[0].pop, 'still POP');
    const r = await s.service.passToImap(s.id, { imap: { host: 'localhost', port: s.imap.port, tls: 'plain' }, password: 'secreto' });
    assert.equal(r.ok, true);
    assert.equal(JSON.parse(await readFile(s.file, 'utf8')).accounts[0].imap.host, 'localhost');
  } finally { await s.close(); }
});

test('a Battuta that cannot save passwords refuses a typed one before signing in, and passes with the stored one to the proposed server', async () => {
  const s = await setup();
  try {
    s.secrets.kind = 'env';
    await s.service.start();
    const before = await readFile(s.file, 'utf8');
    await assert.rejects(s.service.passToImap(s.id, { imap: { host: 'localhost', port: s.imap.port, tls: 'plain' }, password: 'secreto' }),
      (e: unknown) => e instanceof MailAccountError && e.code === 'secrets');
    assert.equal(s.imap.loginCount(), 0, 'nothing was sent anywhere');
    assert.equal(await readFile(s.file, 'utf8'), before, 'mail.json was not touched');
    // The POP host is a known one: its stored password may go there.
    assert.equal((await s.service.passToImap(s.id, { imap: { host: '127.0.0.1', port: s.imap.port, tls: 'plain' } })).ok, true);
  } finally { await s.close(); }
});

test('if the typed password cannot be saved after mail.json, the account is written back as POP and nothing starts', async () => {
  const s = await setup();
  try {
    await s.service.start();
    s.secrets.refuseSet = true;
    await assert.rejects(s.service.passToImap(s.id, { imap: { host: 'localhost', port: s.imap.port, tls: 'plain' }, password: 'secreto' }),
      (e: unknown) => e instanceof MailAccountError && e.code === 'secrets');
    const saved = JSON.parse(await readFile(s.file, 'utf8')).accounts[0];
    assert.ok(saved.pop && !saved.imap, 'POP again: the old password never goes to the typed server');
    const again = new MailAccounts({ home: s.dir, secrets: s.secrets, principalId: 'p1' });
    await again.load();
    assert.ok(again.account(s.id)?.pop && !again.account(s.id)?.imap, 'a restart reads it as POP');
    assert.deepEqual((await s.service.mailSettings()).accounts[0]!.status, { state: 'needs-action', reason: 'pop' });
    const logins = s.imap.loginCount();
    await s.service.retryAccount(s.id);
    assert.equal(s.imap.loginCount(), logins, 'no sync started for it');
  } finally { await s.close(); }
});

test('«Pasar a IMAP» signs in outside the service queue, with the same gap between attempts as checking an account', async () => {
  const imap = await startImapServer({ user: 'ana', password: 'otra', mailboxes: ['INBOX'], drip: ['LOGIN'], dripMs: 40 });
  const s = await setup({ imap, gapMs: 60_000 });
  try {
    await s.service.start();
    const to = { imap: { host: '127.0.0.1', port: imap.port, tls: 'plain' as const } };
    let done = false;
    const running = s.service.passToImap(s.id, to).then((r) => { done = true; return r; });
    await until(() => imap.commands.includes('LOGIN'), 'the sign-in under way');
    // Another write of the module goes through the queue while the slow server answers.
    await assert.rejects(s.service.editAccount(s.id, { name: 'Otro' }), (e: unknown) => e instanceof MailAccountError && e.message === 'bad-input: pop-unsupported');
    assert.equal(done, false, 'the queue was not held by the sign-in');
    await assert.rejects(s.service.passToImap(s.id, to), (e: unknown) => e instanceof MailAccountError && e.code === 'busy', 'one at a time');
    assert.equal((await running).reason, 'rejected');
    await assert.rejects(s.service.passToImap(s.id, to), (e: unknown) => e instanceof MailAccountError && e.code === 'busy', 'a gap after it');
    assert.equal(imap.loginCount(), 1, 'one sign-in attempt in all');
  } finally { await s.close(); await imap.close(); }
});

test('a restart finds the account POP or IMAP, never half: mail.json changes once, only after IMAP let it in', async () => {
  const imap = await startImapServer({ user: 'ana', password: 'secreto', mailboxes: ['INBOX'], drip: ['LOGIN'], dripMs: 5 });
  const s = await setup({ imap });
  try {
    await s.service.start();
    const running = s.service.passToImap(s.id, { imap: { host: '127.0.0.1', port: imap.port, tls: 'plain' } });
    // While it signs in, a Battuta starting again on the same folder reads the account as POP.
    await until(() => imap.commands.includes('LOGIN'), 'the sign-in under way');
    const meanwhile = new MailAccounts({ home: s.dir, secrets: s.secrets, principalId: 'p1' });
    await meanwhile.load();
    assert.ok(meanwhile.account(s.id)?.pop && !meanwhile.account(s.id)?.imap, 'POP while it is not done');
    assert.equal((await running).ok, true);
    await s.service.stop();
    const again = new MailAccounts({ home: s.dir, secrets: s.secrets, principalId: 'p1' });
    await again.load();
    assert.ok(again.account(s.id)?.imap && !again.account(s.id)?.pop, 'IMAP once it is done');
  } finally { await s.close(); await imap.close(); }
});

test('one person passing an account to IMAP does not touch another person’s accounts', async () => {
  const one = await setup({ principal: 'p1' });
  const two = await setup({ principal: 'p2' });
  try {
    await one.service.start();
    await two.service.start();
    const before = await readFile(two.file, 'utf8');
    assert.equal((await one.service.passToImap(one.id, { imap: { host: '127.0.0.1', port: one.imap.port, tls: 'plain' } })).ok, true);
    assert.equal(await readFile(two.file, 'utf8'), before);
    assert.deepEqual((await two.service.mailSettings()).accounts[0]!.status, { state: 'needs-action', reason: 'pop' });
    await assert.rejects(one.service.passToImap(two.id), (e: unknown) => e instanceof MailAccountError && e.code === 'not-found');
  } finally { await one.close(); await two.close(); }
});

test('the proposed server: the provider’s own, then the one its MX names, then pop. becomes imap.', async () => {
  const s = await setup();
  try {
    await s.service.start();
    const saved = JSON.parse(await readFile(s.file, 'utf8'));
    saved.accounts[0].pop = { host: 'pop.example.org', port: 995, tls: 'implicit' };
    await writeFile(s.file, JSON.stringify(saved));
    await s.service.stop();
    await s.service.start();
    assert.deepEqual(await s.service.imapProposal(s.id), { host: 'imap.example.org', port: 993, tls: 'implicit' });
    saved.accounts[0].provider = 'gmail';
    await writeFile(s.file, JSON.stringify(saved));
    await s.service.stop();
    await s.service.start();
    assert.deepEqual(await s.service.imapProposal(s.id), { host: 'imap.gmail.com', port: 993, tls: 'implicit' });
  } finally { await s.close(); }
  const mx = await setup();
  try {
    const byMx = new MailService({
      home: mx.dir, secrets: mx.secrets, principalId: 'p1', moduleOn: () => true,
      resolveMx: async () => [{ exchange: 'aspmx.l.google.com', priority: 1 }],
    });
    await byMx.start();
    assert.deepEqual(await byMx.imapProposal(mx.id), { host: 'imap.gmail.com', port: 993, tls: 'implicit' });
    await byMx.stop();
  } finally { await mx.close(); }
});
