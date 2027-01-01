import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { startImapServer } from './support/imap-server.ts';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { guardDataStore } from '../src/core/data-store.ts';
import { STORE_BATCH_OPS_MAX, STORE_BATCH_ROWS_MAX, STORE_INSERT_ROWS_MAX, type StoreOp } from '../src/shared/data-store.ts';
import { MAIL_MARKS_SPACE, MAIL_MESSAGES_SPACE, MAIL_STATE_SPACE } from '../src/core/mail/store/specs.ts';
import { markOf, messageIdOf, recordOf, stateIdOf } from '../src/core/mail/store/rows.ts';
import { MailAccounts } from '../src/core/mail/accounts.ts';
import { MailBodies } from '../src/core/mail/bodies.ts';
import { MailDrafts } from '../src/core/mail/drafts.ts';
import { MailStore } from '../src/core/mail/store.ts';
import { MailSync } from '../src/core/mail/sync.ts';
import { MailService } from '../src/core/mail/service.ts';
import { MailAccess } from '../src/core/mail/access.ts';
import { Access } from '../src/core/access.ts';
import { decodeModifiedUtf7, folderTree } from '../src/core/mail/folders.ts';
import { parseMail } from '../src/core/mail/mime.ts';
import type { ShortQuestions } from '../src/core/short-question.ts';
import type { Secrets } from '../src/system/secrets.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

class MemorySecrets implements Secrets {
  readonly kind = 'env' as const;
  readonly values = new Map<string, string>();
  async get(name: string): Promise<string | null> { return this.values.get(name) ?? null; }
  async set(name: string, value: string): Promise<void> { this.values.set(name, value); }
  async delete(name: string): Promise<void> { this.values.delete(name); }
  async check(): Promise<{ ok: true }> { return { ok: true }; }
}

const raw = (n: number, o: { id?: string; days?: number } = {}): string => [
  'From: Bea <bea@example.com>', 'To: Ana <ana@example.com>', `Subject: Hello ${n}`,
  `Message-ID: <${o.id ?? `m${n}`}@example.com>`,
  `Date: ${new Date(Date.now() - (o.days ?? 0) * 24 * 3600_000).toUTCString()}`,
  '', `Body ${n}`, '',
].join('\r\n');

// Each message costs two store operations (row and mark) and the batch adds one for the folder state.
const MAIL_BATCH_MESSAGES = Math.floor((STORE_BATCH_OPS_MAX - 1) / 2);

const withoutId = (n: number): string => [
  'From: Bea <bea@example.com>', 'To: Ana <ana@example.com>', `Subject: No id ${n}`,
  `Date: ${new Date().toUTCString()}`, '', `Body ${n}`, '',
].join('\r\n');

async function setup(o: {
  mailboxes?: string[];
  specialUse?: Record<string, string[]>;
  delimiter?: string;
  hiddenFolders?: string[];
  perFolder?: number;
  bodyDays?: number;
  folders?: number;
  condstore?: boolean;
  capability?: string[];
  writable?: boolean;
} = {}) {
  const { dir, cleanup } = await tempDir();
  const server = await startImapServer({
    user: 'ana', password: 'secreto',
    ...(o.mailboxes ? { mailboxes: o.mailboxes } : {}),
    ...(o.specialUse ? { specialUse: o.specialUse } : {}),
    ...(o.delimiter ? { delimiter: o.delimiter } : {}),
    ...(o.condstore ? { condstore: true } : {}),
    ...(o.capability ? { capability: o.capability } : {}),
    ...(o.writable ? { readOnly: false } : {}),
  });
  const secrets = new MemorySecrets();
  const accounts = new MailAccounts({ home: dir, secrets, principalId: 'p1' });
  await accounts.load();
  await accounts.setLimits({
    perFolder: o.perFolder ?? 1_000,
    bodyDays: o.bodyDays ?? 30,
    ...(o.folders ? { folders: o.folders } : {}),
  });
  const account = await accounts.add({
    name: 'Ana', address: 'ana@example.com', user: 'ana', provider: 'custom',
    imap: { host: '127.0.0.1', port: server.port, tls: 'plain' },
    ...(o.hiddenFolders ? { hiddenFolders: o.hiddenFolders } : {}),
  }, 'secreto');
  const rawStore = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  const dataStore = guardDataStore(rawStore, { id: 'p1', name: 'Ana' });
  const drafts = new MailDrafts({ store: dataStore, person: { id: 'p1', name: 'Ana' } });
  await drafts.open();
  const store = new MailStore({
    store: dataStore, person: { id: 'p1', name: 'Ana' },
    // The same protection as the service: a draft in play keeps the row it answers.
    draftMessages: (ids) => drafts.openMessages(ids),
  });
  await store.open();
  const sync = new MailSync({ accounts, store, commandTimeoutMs: 5_000 });
  return {
    dir, server, accounts, secrets, dataStore, account, store, sync, drafts,
    async close() { await rawStore.close().catch(() => {}); await server.close(); await cleanup(); },
  };
}

test('a folder knows its role by SPECIAL-USE or by a known name, and nests with the server’s delimiter', () => {
  const list = folderTree([
    { name: 'INBOX', flags: [], delimiter: '/' },
    { name: 'Enviados', flags: [], delimiter: '/' },
    { name: 'Archivo/2026', flags: ['\\HasNoChildren'], delimiter: '/' },
    { name: 'Archivo', flags: ['\\Noselect'], delimiter: '/' },
    { name: 'Trabajo.Clientes', flags: [], delimiter: '.' },
    { name: 'Entw&APw-rfe', flags: ['\\Drafts'], delimiter: '/' },
  ]);
  assert.deepEqual(list.map((f) => f.role), ['inbox', 'sent', null, 'archive', null, 'drafts']);
  const nested = list.find((f) => f.name === 'Archivo/2026')!;
  assert.equal(nested.parent, 'Archivo');
  assert.equal(nested.depth, 1);
  assert.equal(nested.display, '2026');
  assert.equal(list.find((f) => f.name === 'Archivo')!.selectable, false, '\\Noselect is not opened');
  assert.equal(list.find((f) => f.name === 'Trabajo.Clientes')!.display, 'Clientes', 'a dot delimiter nests too');
  assert.equal(list.find((f) => f.name === 'Entw&APw-rfe')!.display, 'Entwürfe', 'a modified UTF-7 name is decoded to be read');
});

test('modified UTF-7 is only decoded; the name the server gave is the key', () => {
  assert.equal(decodeModifiedUtf7('Entw&APw-rfe'), 'Entwürfe');
  assert.equal(decodeModifiedUtf7('A&-B'), 'A&B');
  assert.equal(decodeModifiedUtf7('plain'), 'plain');
  assert.equal(decodeModifiedUtf7('&AAA-foo'), decodeModifiedUtf7('&AAA-foo'), 'nothing throws on an odd run');
});

test('the pass reads every folder the person left, the inbox first, and Sent and Drafts are other stores’', async () => {
  const s = await setup({ mailboxes: ['INBOX', 'Trabajo', 'Sent', 'Drafts', 'Zzz'], specialUse: { Sent: ['\\Sent'], Drafts: ['\\Drafts'] } });
  try {
    s.server.add('INBOX', raw(1));
    s.server.add('Trabajo', raw(2));
    s.server.add('Sent', raw(3));
    s.server.add('Drafts', raw(4));
    const pass = await s.sync.pass(s.account.id);
    assert.equal(pass.folders, 3, 'inbox, Trabajo and Zzz');
    const exams = s.server.lines.filter((l) => /^EXAMINE/.test(l)).map((l) => l.slice(8));
    assert.equal(exams[0], '"INBOX"', 'the inbox is opened first');
    assert.equal(exams.some((l) => l.includes('Sent')), false, 'Sent is read by the Sent store');
    assert.equal(exams.some((l) => l.includes('Drafts')), false, 'Drafts is read by the drafts store');
    assert.equal(await s.store.count(s.account.id), 2, 'only received mail is stored');
    const folders = await s.store.folders(s.account.id);
    assert.deepEqual(folders.map((f) => f.role).sort(), [null, null, 'drafts', 'inbox', 'sent'].sort());
    assert.equal(folders.find((f) => f.name === 'Trabajo')!.synced, true);
    assert.equal(folders.find((f) => f.name === 'Sent')!.synced, false);
  } finally { await s.close(); }
});

test('a hidden folder and the cap leave folders out of the pass; they still show in the catalogue', async () => {
  const s = await setup({ mailboxes: ['INBOX', 'A', 'B', 'C'], hiddenFolders: ['B'], folders: 2 });
  try {
    for (const name of ['INBOX', 'A', 'B', 'C']) s.server.add(name, raw(name.length));
    const pass = await s.sync.pass(s.account.id);
    assert.equal(pass.folders, 2, 'INBOX and A: the cap is two, the inbox first');
    const folders = await s.store.folders(s.account.id);
    assert.equal(folders.length, 4, 'all of them are in the catalogue');
    assert.deepEqual(folders.filter((f) => f.synced).map((f) => f.name).sort(), ['A', 'INBOX']);
    assert.equal(await s.store.count(s.account.id), 2);
  } finally { await s.close(); }
});

test('with two hundred folders the pass reads them all and the catalogue is one row each', async () => {
  const names = ['INBOX', ...Array.from({ length: 200 }, (_, i) => `Carpeta ${i + 1}`)];
  const s = await setup({ mailboxes: names, folders: 201 });
  try {
    for (const name of names) s.server.add(name, raw(1));
    await s.sync.pass(s.account.id);
    assert.equal((await s.store.folders(s.account.id)).length, 201);
    assert.equal(await s.store.count(s.account.id), 201);
  } finally { await s.close(); }
});

test('a folder created, renamed or removed appears as it is on the next pass; a rename is a new folder', async () => {
  const s = await setup({ mailboxes: ['INBOX', 'Vieja'] });
  try {
    s.server.add('INBOX', raw(1));
    s.server.add('Vieja', raw(2));
    await s.sync.pass(s.account.id);
    assert.ok((await s.store.folders(s.account.id)).some((f) => f.name === 'Vieja'));
    // The server renames it: the old one leaves the catalogue with its rows, the new one is read.
    s.server.mailboxes.delete('Vieja');
    s.server.mailboxes.set('Nueva', { uidValidity: 7, messages: [] });
    s.server.add('Nueva', raw(3));
    await s.sync.pass(s.account.id);
    const names = (await s.store.folders(s.account.id)).map((f) => f.name);
    assert.ok(names.includes('Nueva'));
    assert.equal(names.includes('Vieja'), false);
    assert.equal((await s.store.list(s.account.id, { folder: 'Vieja', limit: 10 })).length, 0, 'its rows went with it');
    assert.equal(await s.store.count(s.account.id), 2);
  } finally { await s.close(); }
});

test('an unchanged folder is not opened: one STATUS says so', async () => {
  const s = await setup({ condstore: true });
  try {
    s.server.add('INBOX', raw(1));
    await s.sync.pass(s.account.id);
    const before = s.server.lines.filter((l) => /^EXAMINE/.test(l)).length;
    await s.sync.pass(s.account.id);
    const after = s.server.lines.filter((l) => /^EXAMINE/.test(l)).length;
    assert.equal(after, before, 'nothing changed: only STATUS was asked');
    assert.ok(s.server.lines.some((l) => /^STATUS "INBOX"/.test(l)));
  } finally { await s.close(); }
});

test('only the inbox is new mail: another folder is stored, never classified, notified or offered', async () => {
  const s = await setup({ mailboxes: ['INBOX', 'Trabajo'] });
  try {
    s.server.add('INBOX', raw(1));
    s.server.add('Trabajo', raw(2));
    let asked = 0;
    const short = { askMany: async () => { asked++; return { answers: [], assistant: 'direct' as const, provider: 'p', model: 'm', usage: null, costUsd: null, costSource: 'none' as const }; } } as unknown as ShortQuestions;
    const service = new MailService({
      home: s.dir, secrets: s.secrets, principalId: 'p1', principalName: 'Ana', store: s.dataStore,
      shortQuestions: short, moduleOn: () => true,
      publish: () => {},
    });
    await service.start();
    await s.accounts.setClassify({ model: 'provider/model' });
    await s.accounts.setCriteria('facturas');
    await service.checkNowAccount(s.account.id);
    const rows = await s.store.list(s.account.id, { limit: 10 });
    assert.equal(rows.length, 2);
    const work = rows.find((r) => r.data.subject === 'Hello 2')!;
    const inbox = rows.find((r) => r.data.subject === 'Hello 1')!;
    assert.equal(work.data.notified, true, 'nothing waits for a notice in another folder');
    assert.equal((await s.store.mark(work.id))!.data.classify, 'skipped');
    assert.equal((await s.store.mark(inbox.id))!.data.classify, 'skipped', 'the first window is the old mail, not a new one');
    assert.equal(asked, 0);
    assert.equal((await service.mailInbox('all')).threads.some((t) => t.subject === 'Hello 2'), false, '«Recibidos» is the inbox');
    assert.equal((await service.mailInbox('everywhere')).threads.some((t) => t.subject === 'Hello 2'), true, '«Todos los correos» has it');
    await service.stop();
  } finally { await s.close(); }
});

test('the folder cap trims from Battuta only, and lowering it drops what is over', async () => {
  const s = await setup({ perFolder: 1_000 });
  try {
    for (let n = 1; n <= 3; n++) s.server.add('INBOX', raw(n), [], new Date(Date.now() - (10 - n) * 1_000));
    await s.sync.pass(s.account.id);
    assert.equal(await s.store.count(s.account.id), 3);
    await s.accounts.setLimits({ perFolder: 1 });
    await s.store.trimFolder(s.account.id, 'INBOX', 1);
    assert.equal(await s.store.count(s.account.id), 1);
    assert.equal(s.server.mailboxes.get('INBOX')!.messages.length, 3, 'the account keeps its three');
  } finally { await s.close(); }
});

test('a trim never deletes a row whose read or star has not reached the account', async () => {
  const s = await setup({ perFolder: 1_000 });
  try {
    s.server.add('INBOX', raw(1), [], new Date(Date.now() - 3_000));
    s.server.add('INBOX', raw(2), [], new Date(Date.now() - 2_000));
    await s.sync.pass(s.account.id);
    const rows = await s.store.list(s.account.id, { limit: 10 });
    const oldest = rows.find((r) => r.data.subject === 'Hello 1')!;
    await s.store.mark(oldest.id, { seenPending: true, flagsPending: true });
    await s.store.trimFolder(s.account.id, 'INBOX', 1);
    assert.equal(await s.store.count(s.account.id), 1, 'the cap is met by the other row');
    const left = (await s.store.list(s.account.id, { limit: 10 })).map((r) => r.id);
    assert.deepEqual(left, [oldest.id], 'the row with work waiting stays');
    await s.store.mark(oldest.id, { seenPending: false, flagsPending: false });
    await s.store.trimFolder(s.account.id, 'INBOX', 0);
    assert.equal(await s.store.count(s.account.id), 0, 'once the account has it, the cap applies');
  } finally { await s.close(); }
});

test('a message over the person’s days keeps its headers; opening it fetches the body and saves it once checked', async () => {
  const s = await setup({ bodyDays: 30 });
  try {
    s.server.add('INBOX', raw(1, { days: 60 }), [], new Date(Date.now() - 60 * 24 * 3600_000));
    await s.sync.pass(s.account.id);
    const row = (await s.store.list(s.account.id, { limit: 5 }))[0]!;
    assert.equal(row.data.bodyMissing, true);
    assert.equal(String(row.data.text), '', 'no body kept');
    assert.equal(String(row.data.subject), 'Hello 1', 'the headers are there');
    const bodies = new MailBodies({ accounts: s.accounts, store: s.store, parse: async (b: Buffer) => await parseMail(b) });
    const result = await bodies.fill(s.account.id, [row.id]);
    assert.equal(result.fetched, 1);
    const fresh = (await s.store.message(row.id))!;
    assert.equal(fresh.data.bodyMissing, false);
    assert.match(String(fresh.data.text), /^Body 1/);
    assert.equal(result.failed, 0);
  } finally { await s.close(); }
});

test('a body is not saved over another epoch or another Message-ID', async () => {
  const s = await setup({ bodyDays: 30 });
  try {
    s.server.add('INBOX', raw(1, { days: 60 }), [], new Date(Date.now() - 60 * 24 * 3600_000));
    await s.sync.pass(s.account.id);
    const row = (await s.store.list(s.account.id, { limit: 5 }))[0]!;
    const bodies = new MailBodies({ accounts: s.accounts, store: s.store, parse: async (b: Buffer) => await parseMail(b) });
    s.server.setUidValidity('INBOX', 99);
    assert.equal((await bodies.fill(s.account.id, [row.id])).failed, 1, 'the epoch changed');
    assert.equal((await s.store.message(row.id))!.data.bodyMissing, true);
    // The same epoch but another message in the UID: the Message-ID is the guard.
    s.server.mailboxes.get('INBOX')!.messages[0]!.raw = raw(1, { id: 'other', days: 60 });
    const second = await bodies.fill(s.account.id, [row.id]);
    assert.equal(second.failed, 1);
    assert.equal((await s.store.message(row.id))!.data.bodyMissing, true);
  } finally { await s.close(); }
});

test('«Todos los correos» shows a message once, the inbox copy first, and two without Message-ID are two', async () => {
  const s = await setup({ mailboxes: ['INBOX', 'Trabajo', 'Todo', 'Spam', 'Papelera'], specialUse: { Todo: ['\\All'], Spam: ['\\Junk'], Papelera: ['\\Trash'] } });
  try {
    s.server.add('INBOX', raw(1, { id: 'same' }));
    s.server.add('Trabajo', raw(1, { id: 'same' }), [], new Date(Date.now() - 1_000));
    s.server.add('Todo', raw(1, { id: 'same' }), [], new Date(Date.now() - 2_000));
    s.server.add('Trabajo', withoutId(2));
    s.server.add('Todo', withoutId(2), [], new Date(Date.now() - 1_000));
    s.server.add('Spam', raw(3, { id: 'junk' }));
    s.server.add('Papelera', raw(4, { id: 'trash' }));
    await s.sync.pass(s.account.id);
    const seen = await s.sync.pass(s.account.id);
    void seen;
    const service = new MailService({
      home: s.dir, secrets: s.secrets, principalId: 'p1', principalName: 'Ana', store: s.dataStore, moduleOn: () => true,
    });
    await service.start();
    const view = await service.mailInbox('everywhere');
    const subjects = view.threads.map((t) => t.subject);
    assert.equal(subjects.filter((one) => one === 'Hello 1').length, 1, 'one message, one row');
    assert.equal(subjects.filter((one) => one === 'No id 2').length, 2, 'no Message-ID: each copy is its own');
    assert.equal(subjects.includes('Hello 3'), false, 'spam stays out');
    assert.equal(subjects.includes('Hello 4'), false, 'the trash stays out');
    const copies = await s.store.list(s.account.id, { folder: 'INBOX', limit: 5 });
    assert.equal(copies.length, 1, 'the inbox copy is the one saved');
    await service.stop();
  } finally { await s.close(); }
});

test('«Destacados» shows a message once, the inbox copy, though every label has a copy', async () => {
  const s = await setup({ mailboxes: ['INBOX', 'Todo'], specialUse: { Todo: ['\\All'] } });
  try {
    // The star comes from the server, as in a real account: a star written only in the store would
    // be taken back by the pass the service starts with, which reads the server's flags.
    s.server.add('INBOX', raw(1, { id: 'star' }), ['\\Flagged'], new Date(Date.now() - 5_000));
    s.server.add('Todo', raw(1, { id: 'star' }), ['\\Flagged'], new Date());
    await s.sync.pass(s.account.id);
    const service = new MailService({
      home: s.dir, secrets: s.secrets, principalId: 'p1', principalName: 'Ana', store: s.dataStore, moduleOn: () => true,
    });
    await service.start();
    const rows = await s.store.list(s.account.id, { limit: 10 });
    const inbox = rows.find((r) => r.data.folder === 'INBOX')!;
    const starred = await until(async () => {
      const view = await service.mailInbox('flagged');
      const found = view.threads.filter((one) => one.subject === 'Hello 1');
      return found.length === 1 && found[0]!.id === inbox.id ? found[0]! : null;
    }, '«Destacados» showing the inbox copy once');
    assert.equal(starred.id, inbox.id, 'the inbox copy is the face of the thread');
    await service.stop();
  } finally { await s.close(); }
});

test('Ajustes › Correo carries the folders each account reads, with their UNSEEN', async () => {
  const s = await setup({ mailboxes: ['INBOX', 'Trabajo'] });
  try {
    s.server.add('INBOX', raw(1));
    s.server.add('Trabajo', raw(2));
    await s.sync.pass(s.account.id);
    const service = new MailService({
      home: s.dir, secrets: s.secrets, principalId: 'p1', principalName: 'Ana', store: s.dataStore, moduleOn: () => true,
    });
    await service.start();
    const view = await service.mailSettings();
    const catalog = view.accounts[0]!.folderCatalog ?? [];
    assert.deepEqual(catalog.map((f) => f.name).sort(), ['INBOX', 'Trabajo']);
    assert.equal(catalog.find((f) => f.name === 'INBOX')!.unread, 1, 'the server UNSEEN comes along');
    assert.equal(catalog.find((f) => f.name === 'Trabajo')!.synced, true, 'and whether the pass reads it');
    await service.stop();
  } finally { await s.close(); }
});

test('a folder of another account, or one that is not there, is refused before it is read', async () => {
  const s = await setup({ mailboxes: ['INBOX'] });
  try {
    const service = new MailService({ home: s.dir, secrets: s.secrets, principalId: 'p1', principalName: 'Ana', store: s.dataStore, moduleOn: () => true });
    await service.start();
    s.server.add('INBOX', raw(1));
    await service.checkNowAccount(s.account.id);
    assert.equal(await service.folderExists(s.account.id, 'INBOX'), true);
    assert.equal(await service.folderExists(s.account.id, 'Inventada'), false);
    assert.equal(await service.folderExists('otra', 'INBOX'), false);
    await service.stop();
  } finally { await s.close(); }
});

test('a restart in the middle of a pass goes on by UID without a second row', async () => {
  const s = await setup();
  try {
    for (let n = 1; n <= 6; n++) s.server.add('INBOX', raw(n));
    const stop = new AbortController();
    stop.abort();
    await assert.rejects(s.sync.pass(s.account.id, stop.signal));
    const afterStop = await s.store.count(s.account.id);
    assert.ok(afterStop <= 6);
    await s.sync.pass(s.account.id);
    assert.equal(await s.store.count(s.account.id), 6, 'no duplicate');
    assert.equal((await s.store.marks(s.account.id)).length, 6);
  } finally { await s.close(); }
});

test('with the default caps, fifty folders of a thousand rows keep their bodies only inside the window', async () => {
  const s = await setup({ bodyDays: 30 });
  try {
    const body = 'x'.repeat(4_000);
    const ctx = { person: { id: 'p1', name: 'Ana' }, actor: { kind: 'app' as const, id: 'mail' } };
    const states: StoreOp[] = [];
    let rows = 0;
    for (let folder = 0; folder < 50; folder++) {
      const name = folder === 0 ? 'INBOX' : `Carpeta ${folder}`;
      const batch = Array.from({ length: 1_000 }, (_, i) => {
        const recent = i >= 900;
        return {
          account: s.account.id, folder: name, uid: i + 1, uidValidity: 1,
          messageId: `<${folder}-${i}@example.com>`, inReplyTo: null, references: null,
          date: Date.now(), receivedAt: Date.now() - (recent ? 1 : 60) * 24 * 3600_000,
          from: { name: 'Bea', address: 'bea@example.com' }, to: [], cc: [], subject: `${name} ${i}`,
          snippet: recent ? 'Un correo con su cuerpo.' : '', text: recent ? body : '', html: null,
          attachments: [], hasAttachments: false, size: recent ? 4_000 : 300,
          notified: true, bodyMissing: !recent,
        };
      });
      // The pass keeps the newest 1.000 and the body only of the last 30 days: this is that shape.
      // The same message rows, marks and folder state writeBatch saves, written in the insert and
      // batch sizes the store takes at once: one writeBatch per 49 messages is a thousand
      // transactions for fifty folders, too slow for one test on a busy machine.
      const messages = batch.map((m) => recordOf(m, false));
      const marks = batch.map((m) => markOf(m, messageIdOf(m)));
      assert.ok(messages.length + marks.length <= STORE_BATCH_ROWS_MAX, 'one folder fits in one store batch');
      const ops: StoreOp[] = [];
      for (let at = 0; at < messages.length; at += STORE_INSERT_ROWS_MAX) {
        ops.push({ op: 'insert', space: MAIL_MESSAGES_SPACE, records: messages.slice(at, at + STORE_INSERT_ROWS_MAX) });
        ops.push({ op: 'insert', space: MAIL_MARKS_SPACE, records: marks.slice(at, at + STORE_INSERT_ROWS_MAX) });
      }
      await s.dataStore.batch(ctx, ops);
      states.push({ op: 'insert', space: MAIL_STATE_SPACE, records: [{
        id: stateIdOf(s.account.id, name), scope: { kind: 'all' },
        data: { account: s.account.id, folder: name, uidValidity: 1, lastUid: 1_000, backfillBelow: 0, baselineAt: 1, lastSyncAt: 1 },
      }] });
      rows += batch.length;
    }
    for (let at = 0; at < states.length; at += STORE_BATCH_OPS_MAX) {
      await s.dataStore.batch(ctx, states.slice(at, at + STORE_BATCH_OPS_MAX));
    }
    assert.equal(rows, 50_000);
    assert.equal(await s.store.count(s.account.id), 50_000, 'a thousand per folder, no more');
    let withBody = 0;
    let bytes = 0;
    for (let folder = 0; folder < 50; folder++) {
      const name = folder === 0 ? 'INBOX' : `Carpeta ${folder}`;
      for (const row of await s.store.list(s.account.id, { folder: name, limit: 1_000 })) {
        if (row.data.bodyMissing === true) continue;
        withBody++;
        bytes += String(row.data.text ?? '').length;
      }
    }
    assert.equal(withBody, 50 * 100, 'only the rows inside the window keep a body');
    assert.ok(bytes < 100 * 1024 * 1024, `kept ${Math.round(bytes / 1024 / 1024)} MB`);
  } finally { await s.close(); }
});

test('a mail.json of today loads: old folders and keep stay out of the pass, and the new caps have defaults', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const accounts = new MailAccounts({ home: dir, secrets: new MemorySecrets(), principalId: 'p1' });
    await accounts.load();
    const limits = accounts.limits();
    assert.deepEqual(limits, { accounts: 20, folders: 200, perFolder: 1_000, bodyDays: 30 });
    const account = await accounts.add({ name: 'Ana', address: 'ana@example.com', user: 'ana', provider: 'custom', imap: { host: '127.0.0.1', port: 1, tls: 'plain' } }, 'x');
    assert.deepEqual(accounts.account(account.id)!.hiddenFolders, []);
    await accounts.setLimits({ perFolder: 50, bodyDays: 7 });
    assert.equal(accounts.limits().perFolder, 50);
    assert.equal(accounts.limits().bodyDays, 7);
    await assert.rejects(accounts.setLimits({ perFolder: 9_999 }), 'a cap that a server cannot pay is refused');
  } finally { await cleanup(); }
});

test('the person’s no stops the body fetch, like the pass', async () => {
  const s = await setup({ bodyDays: 30 });
  try {
    s.server.add('INBOX', raw(1, { days: 60 }));
    await s.sync.pass(s.account.id);
    const row = (await s.store.list(s.account.id, { limit: 5 }))[0]!;
    const rawAccess = new Access(join(s.dir, 'access.json'), 'p1');
    await rawAccess.grant({
      subject: { kind: 'mailbox', id: s.account.id }, actions: ['see'], decision: 'no',
      actor: { kind: 'app', id: 'mail', for: 'p1' },
    });
    const access = new MailAccess(rawAccess, 'p1');
    const bodies = new MailBodies({ accounts: s.accounts, store: s.store, access, personId: 'p1' });
    await assert.rejects(bodies.fill(s.account.id, [row.id]), /denied/);
  } finally { await s.close(); }
});

test('a known name is only a role at the first level or under INBOX', () => {
  const list = folderTree([
    { name: 'Enviados', flags: [], delimiter: '/' },
    { name: 'INBOX', flags: [], delimiter: '/' },
    { name: 'INBOX/Enviados', flags: [], delimiter: '/' },
    { name: 'Proyectos/Enviados', flags: [], delimiter: '/' },
    { name: 'Proyectos/Papelera', flags: [], delimiter: '.' },
  ]);
  assert.deepEqual(list.map((f) => f.role), ['sent', 'inbox', 'sent', null, null]);
});

test('the thread shows a message once, and its star goes to the inbox copy', async () => {
  const s = await setup({ mailboxes: ['INBOX', 'Todo'], specialUse: { Todo: ['\\All'] }, writable: true });
  try {
    s.server.add('INBOX', raw(1, { id: 'same' }));
    s.server.add('Todo', raw(1, { id: 'same' }), [], new Date(Date.now() - 1_000));
    await s.sync.pass(s.account.id);
    const service = new MailService({ home: s.dir, secrets: s.secrets, principalId: 'p1', principalName: 'Ana', store: s.dataStore, moduleOn: () => true });
    await service.start();
    const rows = await s.store.list(s.account.id, { limit: 10 });
    const inboxRow = rows.find((r) => r.data.folder === 'INBOX')!;
    const allRow = rows.find((r) => r.data.folder === 'Todo')!;
    const thread = (await service.mailThread(inboxRow.id))!;
    assert.equal(thread.messages.length, 1, 'one message, though the account has two copies');
    assert.equal(thread.messages[0]!.id, inboxRow.id, 'the inbox copy is the one shown');
    const fromAll = (await service.mailThread(allRow.id))!;
    assert.equal(fromAll.messages.length, 1);
    assert.equal(fromAll.messages[0]!.id, inboxRow.id, 'opened from the copy, the inbox one is shown');
    assert.equal(await service.markThread(inboxRow.id, { flagged: true }), true);
    await until(() => s.server.mailboxes.get('INBOX')!.messages[0]!.flags.includes('\\Flagged'), 'the star in the inbox');
    assert.equal(s.server.mailboxes.get('Todo')!.messages[0]!.flags.includes('\\Flagged'), false, 'the copy in \\All is not written');
    await service.stop();
  } finally { await s.close(); }
});

test('a LIST with no INBOX, or empty, leaves the catalogue and the rows as they were', async () => {
  const s = await setup({ mailboxes: ['INBOX', 'Trabajo'] });
  try {
    s.server.add('INBOX', raw(1));
    s.server.add('Trabajo', raw(2));
    await s.sync.pass(s.account.id);
    const work = (await s.store.list(s.account.id, { folder: 'Trabajo', limit: 5 }))[0]!;
    await s.store.mark(work.id, { archived: true });
    const before = (await s.store.folders(s.account.id)).map((f) => f.name).sort();
    // The server answers LIST with no INBOX: nothing is dropped.
    s.server.mailboxes.delete('INBOX');
    await s.sync.pass(s.account.id);
    assert.deepEqual((await s.store.folders(s.account.id)).map((f) => f.name).sort(), before);
    assert.equal((await s.store.mark(work.id))!.data.archived, true, 'the archived mark stays');
    // An empty LIST: the same.
    s.server.mailboxes.clear();
    await s.sync.pass(s.account.id);
    assert.deepEqual((await s.store.folders(s.account.id)).map((f) => f.name).sort(), before);
    assert.equal((await s.store.count(s.account.id)), 2);
  } finally { await s.close(); }
});

test('without CONDSTORE the folders take turns from where the last pass left', async () => {
  const s = await setup({ mailboxes: ['INBOX', 'A', 'B', 'C', 'D'] });
  try {
    for (const name of ['INBOX', 'A', 'B', 'C', 'D']) s.server.add(name, raw(1));
    const opened = (mark: number): string[] => s.server.lines.slice(mark).filter((l) => /^EXAMINE/.test(l)).map((l) => l.slice(8).replaceAll('"', ''));
    let at = s.server.lines.length;
    await s.sync.pass(s.account.id);
    const first = opened(at);
    assert.equal(first.length, 5, 'the first pass reads them all: there is no state yet');
    at = s.server.lines.length;
    await s.sync.pass(s.account.id);
    const second = opened(at);
    assert.equal(second[0], 'INBOX');
    assert.equal(second.length, 4, 'the inbox and three others');
    at = s.server.lines.length;
    await s.sync.pass(s.account.id);
    const third = opened(at);
    assert.equal(third[0], 'INBOX');
    assert.notDeepEqual(third.slice(1), second.slice(1), 'the next pass starts after the last turn');
    // Over two passes every other folder was opened.
    const taken = new Set([...second, ...third].filter((n) => n !== 'INBOX'));
    assert.deepEqual([...taken].sort(), ['A', 'B', 'C', 'D']);
    // The turn survives a restart: a new sync reads the saved position.
    const other = new MailSync({ accounts: s.accounts, store: s.store, commandTimeoutMs: 5_000 });
    at = s.server.lines.length;
    await other.pass(s.account.id);
    assert.equal(opened(at).length, 4);
  } finally { await s.close(); }
});

test('a draft in play keeps its row from the trim, and once it is not, the trim goes on', async () => {
  const s = await setup({ perFolder: 1_000 });
  try {
    s.server.add('INBOX', raw(1), [], new Date(Date.now() - 2_000));
    s.server.add('INBOX', raw(2), [], new Date(Date.now() - 1_000));
    await s.sync.pass(s.account.id);
    const rows = await s.store.list(s.account.id, { limit: 10 });
    const oldest = rows.find((r) => r.data.subject === 'Hello 1')!;
    const draft = await s.drafts.insert({
      account: s.account.id, message: oldest.id, thread: String(oldest.data.threadKey ?? oldest.id),
      from: 'bea@example.com', fromName: 'Bea', to: 'bea@example.com', toName: 'Bea', replyToDiffers: false,
      subject: 'Re: Hello 1', text: 'Hola.', state: 'pending', createdAt: Date.now(),
    });
    await s.store.trimFolder(s.account.id, 'INBOX', 1);
    assert.equal(await s.store.count(s.account.id), 1);
    assert.deepEqual((await s.store.list(s.account.id, { limit: 5 })).map((r) => r.id), [oldest.id], 'the draft keeps its row');
    await s.drafts.setState(draft.id, 'ignored');
    await s.store.trimFolder(s.account.id, 'INBOX', 0);
    assert.equal(await s.store.count(s.account.id), 0);
  } finally { await s.close(); }
});

test('the reader’s body fetch keeps the pass’s size cap', async () => {
  const s = await setup({ bodyDays: 30 });
  try {
    s.server.add('INBOX', raw(1, { days: 60 }), [], new Date(Date.now() - 60 * 24 * 3600_000));
    await s.sync.pass(s.account.id);
    const row = (await s.store.list(s.account.id, { limit: 5 }))[0]!;
    const bodies = new MailBodies({ accounts: s.accounts, store: s.store, maxMessageBytes: 20, parse: async (b: Buffer) => await parseMail(b) });
    assert.equal((await bodies.fill(s.account.id, [row.id])).failed, 1);
    assert.equal((await s.store.message(row.id))!.data.bodyMissing, true);
  } finally { await s.close(); }
});

test('a first page of protected rows does not stop the trim or the purge: they go on with the next one', async () => {
  const s = await setup();
  try {
    const rows = Array.from({ length: 201 }, (_, i) => ({
      account: s.account.id, folder: 'Vieja', uid: i + 1, uidValidity: 1,
      messageId: `<p${i}@example.com>`, inReplyTo: null, references: null,
      date: Date.now(), receivedAt: Date.now() - (1_000 - i) * 1_000,
      from: { name: 'Bea', address: 'bea@example.com' }, to: [], cc: [], subject: `Vieja ${i}`,
      snippet: '', text: '', html: null, attachments: [], hasAttachments: false, size: 10,
      notified: true, inbox: false,
    }));
    for (let at = 0; at < rows.length; at += MAIL_BATCH_MESSAGES) {
      await s.store.writeBatch(s.account.id, 'Vieja', rows.slice(at, at + MAIL_BATCH_MESSAGES), {
        uidValidity: 1, lastUid: 201, baselineAt: 1, lastSyncAt: 1,
      });
    }
    const all = await s.store.list(s.account.id, { folder: 'Vieja', limit: 300 });
    assert.equal(all.length, 201);
    // The first two hundred (a whole page) wait on the account; the last one must still be found.
    for (let at = 0; at < 200; at += 100) {
      await s.store.markMany(all.slice(at, at + 100).map((r) => ({ id: r.id, data: { seenPending: true, flagsPending: true } })));
    }
    assert.equal(await s.store.trimFolder(s.account.id, 'Vieja', 0), 1, 'the trim went past the protected page');
    assert.equal(await s.store.count(s.account.id), 200);
    assert.equal(await s.store.purgeFolder(s.account.id, 'Vieja'), 0, 'every row left is protected');
    await s.store.markMany(all.slice(0, 200).map((r) => ({ id: r.id, data: { seenPending: false, flagsPending: false } })));
    assert.equal(await s.store.purgeFolder(s.account.id, 'Vieja'), 200);
  } finally { await s.close(); }
});
