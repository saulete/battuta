import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { startImapServer } from './support/imap-server.ts';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { guardDataStore } from '../src/core/data-store.ts';
import { MailAccounts } from '../src/core/mail/accounts.ts';
import { MailStore } from '../src/core/mail/store.ts';
import { MailSync } from '../src/core/mail/sync.ts';
import { MailImports } from '../src/core/mail/import.ts';
import { MailService } from '../src/core/mail/service.ts';
import { parseMail } from '../src/core/mail/mime.ts';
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

const raw = (n: number): string => [
  'From: Bea <bea@example.com>', 'To: Ana <ana@example.com>', `Subject: Old ${n}`,
  `Message-ID: <old${n}@example.com>`,
  `Date: ${new Date(Date.UTC(2026, 10, 28, 8, 0, n)).toUTCString()}`,
  '', `Body ${n}`, '',
].join('\r\n');

async function setup(o: { count: number; keep?: number; keepImported?: number; parse?: (raw: Buffer) => Promise<unknown>; noFetch?: number[] }) {
  const { dir, cleanup } = await tempDir();
  const server = await startImapServer({ user: 'ana', password: 'secreto', ...(o.noFetch ? { noFetch: o.noFetch } : {}) });
  const secrets = new MemorySecrets();
  const accounts = new MailAccounts({ home: dir, secrets, principalId: 'p1' });
  await accounts.load();
  if (o.keep) await accounts.setLimits({ perFolder: o.keep });
  const account = await accounts.add({
    name: 'Ana', address: 'ana@example.com', user: 'ana', provider: 'custom',
    imap: { host: '127.0.0.1', port: server.port, tls: 'plain' },
    ...(o.keepImported ? { keepImported: o.keepImported } : {}),
  }, 'secreto');
  for (let n = 1; n <= o.count; n++) {
    server.add('INBOX', raw(n), [], new Date(Date.UTC(2026, 10, 28, 8, 0, n)));
  }
  const rawStore = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  const dataStore = guardDataStore(rawStore, { id: 'p1', name: 'Ana' });
  const store = new MailStore({ store: dataStore, person: { id: 'p1', name: 'Ana' } });
  await store.open();
  const sync = new MailSync({ accounts, store, commandTimeoutMs: 5_000 });
  await sync.pass(account.id);
  const imports = new MailImports({
    accounts, store, commandTimeoutMs: 5_000, batchSize: 40,
    ...(o.parse ? { parse: o.parse as never } : {}),
  });
  return { dir, server, accounts, secrets, dataStore, store, sync, imports, account, async close() { await rawStore.close().catch(() => {}); await server.close(); await cleanup(); } };
}

test('the import takes the old UIDs below the recent window, read-only, skipped and without noticing', async () => {
  const s = await setup({ count: 60, keep: 10 });
  try {
    const r = await s.imports.run(s.account.id);
    assert.equal(r.state, 'done');
    assert.equal(r.toUid, 50);
    assert.equal(r.stored, 50);
    assert.equal(await s.store.count(s.account.id), 60);
    const imported = (await s.store.list(s.account.id, { limit: 100 })).filter((x) => x.data.origin === 'import');
    assert.equal(imported.length, 50);
    const marks = await s.store.marks(s.account.id);
    const importedMarks = marks.filter((m) => imported.some((x) => x.id === String(m.data.message)));
    assert.equal(importedMarks.length, 50);
    assert.equal(imported.every((x) => x.data.notified === true), true);
    assert.equal(importedMarks.every((m) => m.data.classify === 'skipped' && m.data.important === false), true);
    assert.equal((await s.store.importantUnnotified()).length, 0);
    assert.equal((await s.store.pending()).length, 0, 'neither the imported mail nor the first sync window waits for the model');
    const again = await s.imports.run(s.account.id);
    assert.equal(again.state, 'done');
    assert.equal(await s.store.count(s.account.id), 60, 'the done import does not duplicate');
  } finally { await s.close(); }
});

test('a stopped import resumes from its next UID and keeps the batches it already saved', async () => {
  const s = await setup({ count: 120, keep: 10 });
  try {
    const stop = new AbortController();
    let parsed = 0;
    const partial = new MailImports({
      accounts: s.accounts, store: s.store, commandTimeoutMs: 5_000, batchSize: 40,
      parse: async (body: Buffer) => { if (++parsed === 15) stop.abort(); return await parseMail(body); },
    });
    const first = await partial.run(s.account.id, undefined, stop.signal);
    assert.equal(first.state, 'stopped');
    assert.equal(first.stored, 15);
    const saved = (await s.store.state(s.account.id, 'INBOX'))!;
    assert.equal(saved.importNextUid, 95);
    assert.equal(saved.importStored, 15, 'the last batch is counted before the stop');
    assert.equal(await s.store.count(s.account.id), 25, 'ten recent plus fifteen old');
    const second = await s.imports.run(s.account.id);
    assert.equal(second.state, 'done');
    assert.equal(await s.store.count(s.account.id), 120);
    assert.equal((await s.store.list(s.account.id, { limit: 200 })).filter((x) => x.data.origin === 'import').length, 110);
  } finally { await s.close(); }
});

test('a UIDVALIDITY change stops the import until it is explicitly restarted', async () => {
  const s = await setup({ count: 60, keep: 10 });
  try {
    s.server.setUidValidity('INBOX', 5);
    const stale = await s.imports.run(s.account.id);
    assert.equal(stale.state, 'uidvalidity');
    assert.equal((await s.store.list(s.account.id, { limit: 100 })).filter((x) => x.data.origin === 'import').length, 0);
    const restarted = await s.imports.run(s.account.id, undefined, undefined, true);
    assert.equal(restarted.state, 'not-synced', 'the sync has not read the new epoch yet');
    await s.sync.pass(s.account.id);
    const done = await s.imports.run(s.account.id, undefined, undefined, true);
    assert.equal(done.state, 'done');
    assert.equal((await s.store.list(s.account.id, { limit: 100 })).filter((x) => x.data.origin === 'import').length, 50);
  } finally { await s.close(); }
});

test('the import stops at the account keepImported and keeps the newest old rows', async () => {
  const s = await setup({ count: 20, keep: 5, keepImported: 3 });
  try {
    const r = await s.imports.run(s.account.id);
    assert.equal(r.state, 'done');
    const imported = (await s.store.list(s.account.id, { limit: 100 })).filter((x) => x.data.origin === 'import');
    assert.equal(imported.length, 3);
    assert.deepEqual(imported.map((x) => Number(x.data.uid)).sort((a, b) => a - b), [13, 14, 15]);
    const ids = new Set(imported.map((x) => x.id));
    const marks = (await s.store.marks(s.account.id)).filter((m) => ids.has(String(m.data.message)));
    assert.equal(marks.length, 3);
  } finally { await s.close(); }
});

test('a message over the size cap is skipped and does not block the import', async () => {
  const s = await setup({ count: 20, keep: 5, parse: async (body: Buffer) => await parseMail(body) });
  try {
    const small = new MailImports({ accounts: s.accounts, store: s.store, commandTimeoutMs: 5_000, maxMessageBytes: 100, batchSize: 40 });
    const r = await small.run(s.account.id);
    assert.equal(r.state, 'done');
    assert.equal(r.skipped, 15, 'the old messages are larger than 100 bytes, so they are skipped');
    assert.equal(r.stored, 0);
  } finally { await s.close(); }
});

test('the import is not read-write: the test server sees only EXAMINE and searches', async () => {
  const s = await setup({ count: 20, keep: 5 });
  try {
    const r = await s.imports.run(s.account.id);
    assert.equal(r.state, 'done');
    // The server refuses SELECT/STORE/MOVE/EXPUNGE/APPEND; a write here would have failed the import.
    const allowed = new Set(['CAPABILITY', 'LOGIN', 'LIST', 'STATUS', 'EXAMINE', 'LOGOUT']);
    assert.equal(s.server.commands.every((cmd) => allowed.has(cmd) || cmd.startsWith('UID ')), true, JSON.stringify(s.server.commands));
    assert.equal(s.server.commands.some((cmd) => ['SELECT', 'STORE', 'MOVE', 'EXPUNGE', 'APPEND', 'COPY'].includes(cmd)
      || /^UID (?:STORE|MOVE|COPY|EXPUNGE)$/.test(cmd)), false);
    assert.equal((await s.store.list(s.account.id, { limit: 100 })).length, 20);
  } finally { await s.close(); }
});


test('the service starts and reports the import in the background', async () => {
  const s = await setup({ count: 60, keep: 10 });
  try {
    const service = new MailService({
      home: s.dir, secrets: s.secrets, principalId: 'p1', principalName: 'Ana', store: s.dataStore,
      moduleOn: () => true,
    });
    await service.start();
    const started = service.startImport(s.account.id);
    assert.equal(started.state, 'running');
    await until(() => service.importStatus(s.account.id)?.state === 'done', 'the import to finish');
    assert.equal(service.importStatus(s.account.id)?.state, 'done');
    assert.equal(await s.store.count(s.account.id), 60);
    await service.stop();
  } finally { await s.close(); }
});

test('changing an account’s notice level lets its old-mail import go on', async () => {
  const s = await setup({ count: 60, keep: 10 });
  try {
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let waiting = false;
    const service = new MailService({
      home: s.dir, secrets: s.secrets, principalId: 'p1', principalName: 'Ana', store: s.dataStore,
      moduleOn: () => true,
      importParse: async (raw: Buffer) => {
        if (!waiting) { waiting = true; await gate; }
        return await parseMail(raw);
      },
    });
    await service.start();
    assert.equal(service.startImport(s.account.id).state, 'running');
    await until(() => waiting, 'the import to reach its first old message');
    await service.setAccountNotices(s.account.id, 'all');
    assert.equal(service.importStatus(s.account.id)?.state, 'running', 'the import goes on');
    release!();
    await until(() => service.importStatus(s.account.id)?.state === 'done', 'the import to finish');
    assert.equal(await s.store.count(s.account.id), 60);
    assert.equal((await service.mailSettings()).accounts[0]?.notices, 'all');
    await service.stop();
  } finally { await s.close(); }
});

test('an import never moves the sync lastUid, its epoch or its lastSyncAt', async () => {
  const s = await setup({ count: 60, keep: 10 });
  try {
    await s.store.writeBatch(s.account.id, 'INBOX', [], {
      uidValidity: 1, lastUid: 61, baselineAt: 5, lastSyncAt: 9,
    });
    const r = await s.imports.run(s.account.id);
    assert.equal(r.state, 'done');
    const state = (await s.store.state(s.account.id, 'INBOX'))!;
    assert.equal(state.lastUid, 61);
    assert.equal(state.uidValidity, 1);
    assert.equal(state.lastSyncAt, 9);
    assert.equal(state.importDone, true);
    assert.equal(state.importToUid, 50);
  } finally { await s.close(); }
});

test('a UIDVALIDITY change between a stop and the resume is caught although the sync already moved', async () => {
  const s = await setup({ count: 60, keep: 10 });
  try {
    const stop = new AbortController();
    let parsed = 0;
    const partial = new MailImports({
      accounts: s.accounts, store: s.store, commandTimeoutMs: 5_000, batchSize: 5,
      parse: async (body: Buffer) => { if (++parsed === 5) stop.abort(); return await parseMail(body); },
    });
    const first = await partial.run(s.account.id, undefined, stop.signal);
    assert.equal(first.state, 'stopped');
    let state = (await s.store.state(s.account.id, 'INBOX'))!;
    assert.equal(state.importUidValidity, 1);
    assert.ok((state.importNextUid ?? 0) < 50);

    // The sync notices the new epoch and rewrites only its own uidValidity.
    s.server.setUidValidity('INBOX', 7);
    await s.sync.pass(s.account.id);
    state = (await s.store.state(s.account.id, 'INBOX'))!;
    assert.equal(state.uidValidity, 7);
    assert.equal(state.importUidValidity, 1, 'the import keeps the epoch its range was fixed in');

    const stale = await s.imports.run(s.account.id);
    assert.equal(stale.state, 'uidvalidity');
    const restarted = await s.imports.run(s.account.id, undefined, undefined, true);
    assert.equal(restarted.state, 'done');
    assert.equal((await s.store.list(s.account.id, { limit: 100 })).filter((x) => x.data.origin === 'import').length, 50);
  } finally { await s.close(); }
});

test('a transient failure is retried per UID and skipped at the third attempt', async () => {
  const s = await setup({ count: 20, keep: 5, noFetch: [10] });
  try {
    const first = await s.imports.run(s.account.id);
    assert.equal(first.state, 'error');
    assert.equal(first.nextUid, 10);
    let state = (await s.store.state(s.account.id, 'INBOX'))!;
    assert.equal(state.importFailures?.['10'], 1);
    assert.equal(state.importNextUid, 10);

    const second = await s.imports.run(s.account.id);
    assert.equal(second.state, 'error');
    state = (await s.store.state(s.account.id, 'INBOX'))!;
    assert.equal(state.importFailures?.['10'], 2);

    const third = await s.imports.run(s.account.id);
    assert.equal(third.state, 'done');
    assert.equal(third.skipped, 1);
    const imported = (await s.store.list(s.account.id, { limit: 100 })).filter((x) => x.data.origin === 'import');
    assert.equal(imported.length, 14, 'fifteen old ones, one skipped at the third failure');
    assert.equal(imported.some((x) => Number(x.data.uid) === 10), false);
  } finally { await s.close(); }
});

test('one import per account at a time, with the status updated in place', async () => {
  const s = await setup({ count: 20, keep: 5, keepImported: 5 });
  try {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const slow = new MailImports({
      accounts: s.accounts, store: s.store, commandTimeoutMs: 5_000, batchSize: 40,
      parse: async (body: Buffer) => { await gate; return await parseMail(body); },
    });
    const first = slow.start(s.account.id);
    const second = slow.start(s.account.id, 'INBOX');
    assert.equal(first, second, 'the same running status, not a second import');
    release();
    await until(() => slow.status(s.account.id)?.state === 'done', 'the import to finish');
    assert.equal(first.state, 'done', 'the object returned by start is updated');
    assert.equal(first.stored, 5);
    assert.equal(s.server.loginCount(), 2, 'one connection for the sync pass and one for the import');
  } finally { await s.close(); }
});

test('an unfinished first window is not imported', async () => {
  const s = await setup({ count: 20, keep: 5 });
  try {
    await s.store.writeBatch(s.account.id, 'INBOX', [], {
      uidValidity: 1, lastUid: 20, backfillBelow: 10, baselineAt: 1, lastSyncAt: 2,
    });
    const r = await s.imports.run(s.account.id);
    assert.equal(r.state, 'not-synced');
    assert.equal((await s.store.list(s.account.id, { limit: 100 })).filter((x) => x.data.origin === 'import').length, 0);
  } finally { await s.close(); }
});

test('the service reports the import after a stop and restart from mail.state', async () => {
  const s = await setup({ count: 60, keep: 10 });
  try {
    const service = new MailService({
      home: s.dir, secrets: s.secrets, principalId: 'p1', principalName: 'Ana', store: s.dataStore,
      moduleOn: () => true,
    });
    await service.start();
    const started = service.startImport(s.account.id);
    assert.equal(started.state, 'running');
    await until(() => service.importStatus(s.account.id)?.state === 'done', 'the import to finish');
    const done = service.importStatus(s.account.id)!;
    assert.equal(done.stored, 50);
    assert.equal(done.toUid, 50);
    await service.stop();

    const again = new MailService({
      home: s.dir, secrets: s.secrets, principalId: 'p1', principalName: 'Ana', store: s.dataStore,
      moduleOn: () => true,
    });
    await again.start();
    const restored = again.importStatus(s.account.id);
    assert.equal(restored?.state, 'done');
    assert.equal(restored?.stored, 50);
    assert.equal(restored?.toUid, 50);
    await again.stop();
  } finally { await s.close(); }
});


test('stopping the module mid-import saves the resume point for the next start', async () => {
  const s = await setup({ count: 20, keep: 5 });
  try {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let entered = 0;
    const service = new MailService({
      home: s.dir, secrets: s.secrets, principalId: 'p1', principalName: 'Ana', store: s.dataStore,
      moduleOn: () => true,
      importParse: async (body: Buffer) => { entered++; await gate; return await parseMail(body); },
    });
    await service.start();
    assert.equal(service.startImport(s.account.id).state, 'running');
    await until(() => entered > 0, 'the import to start');
    const stopping = service.stop();
    release();
    await stopping;
    const state = (await s.store.state(s.account.id, 'INBOX'))!;
    assert.equal(state.importDone, false);
    assert.equal(state.importUidValidity, 1);
    assert.ok((state.importNextUid ?? 0) > 0);

    const again = new MailService({
      home: s.dir, secrets: s.secrets, principalId: 'p1', principalName: 'Ana', store: s.dataStore,
      moduleOn: () => true,
    });
    await again.start();
    const restored = again.importStatus(s.account.id);
    assert.equal(restored?.state, 'stopped');
    assert.equal(restored?.nextUid, state.importNextUid);
    await again.stop();
  } finally { await s.close(); }
});

test('removing an account mid-import stops it and deletes its rows', async () => {
  const s = await setup({ count: 20, keep: 5 });
  try {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let entered = 0;
    const service = new MailService({
      home: s.dir, secrets: s.secrets, principalId: 'p1', principalName: 'Ana', store: s.dataStore,
      moduleOn: () => true,
      importParse: async (body: Buffer) => { entered++; await gate; return await parseMail(body); },
    });
    await service.start();
    service.startImport(s.account.id);
    await until(() => entered > 0, 'the import to start');
    const removing = service.removeAccount(s.account.id);
    release();
    await removing;
    assert.equal(service.accounts.account(s.account.id), null);
    assert.equal(await s.store.count(s.account.id), 0, 'rows, marks and state go with the account');
    assert.equal(service.importStatus(s.account.id), null);
  } finally { await s.close(); }
});
