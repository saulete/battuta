import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { copyName } from '../src/shared/backup-rules.ts';
import { writeBackup } from '../src/system/backup-write.ts';
import type { Secrets } from '../src/system/secrets.ts';
import { COPY_PASSWORD, desktop, destination, memoryKeychain, moveTo, type Desktop } from './support/key-destinations.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * After a restore a saved key goes only where it went right before it: the connections come back from
 * the copy, the keys do not. Fake servers keep what they get, at the copy's address and at today's.
 */
const USER = 'ana@example.invalid';
const MAIL = 'la-del-correo-5d20';
const PROVIDER = 'sk-prov-7c1f0e5a';
const CONNECTOR = 'conn-3b8d1f6a';
const loggedIn = (got: string) => got.includes('LOGIN');
/** Which keys a server got. */
const sent = (got: string): string[] => Object.entries({ provider: PROVIDER, connector: CONNECTOR, mail: MAIL }).filter(([, k]) => got.includes(k)).map(([n]) => n);

async function connect(s: Desktop, at: { http: number; imap: number }): Promise<void> {
  await s.post('/api/providers', { preset: 'custom', name: 'Pasarela', baseUrl: `http://127.0.0.1:${at.http}`, key: PROVIDER }, 201);
  await s.post('/api/connectors', { name: 'prueba', url: `http://127.0.0.1:${at.http}/mcp`, auth: 'key', key: { value: CONNECTOR } });
  await s.post('/api/mail/accounts', {
    account: { name: 'Cuenta', address: USER, user: USER, provider: 'otro', imap: { host: '127.0.0.1', port: at.imap, tls: 'plain' }, smtp: { host: '127.0.0.1', port: 9, tls: 'plain' } },
    password: MAIL,
  });
}
/** Everything that sends a key on its own or when the person looks: Estado's checks, «Comprobar» and the mail's start. */
async function use(s: Desktop) {
  const { providers } = await s.post<{ providers: { id: string; keySource: string | null; keyHint: string | null; health: { state: string } }[] }>('/api/provider-checks', { force: true });
  const { view } = await s.post<{ view: { connectors: { name: string; keys?: { field: string; set: boolean }[] }[] } }>('/api/connectors/prueba/probe', {});
  const { accounts } = await s.get<{ accounts: { id: string; address: string; password: string }[] }>('/api/mail/settings');
  const p = providers.find((x) => x.id === 'pasarela')!;
  const slots = view.connectors.find((c) => c.name === 'prueba')?.keys ?? [];
  return {
    provider: [p.keySource, p.keyHint, p.health.state === 'no-key'],
    connector: slots.map((k) => k.set),
    mail: accounts.map((a) => a.password),
    ids: { account: accounts[0]!.id, field: slots[0]!.field },
  };
}
const MISSING = { provider: [null, null, true], connector: [false], mail: ['missing'] };
const PRESENT = { provider: ['saved', PROVIDER.slice(-4), false], connector: [true], mail: ['present'] };

for (const kind of ['file', 'keychain'] as const) {
  test(`${kind}: after a restore no saved key goes to the copy's address, and each is asked again`, async () => {
    const { dir, cleanup } = await tempDir();
    const base = await realpath(dir);
    const old = await destination(USER, MAIL);
    const today = await destination(USER, MAIL);
    const chain = memoryKeychain();
    const start = () => desktop(base, kind === 'keychain' ? { secrets: chain.store() as Secrets } : {});
    let s = await start();
    try {
      await connect(s, old);
      const copy = await s.copy();
      await s.app.close();
      await moveTo(s.home, old, today);

      s = await start();
      const { ids, ...before } = await use(s);
      assert.deepEqual(before, PRESENT);
      await until(() => loggedIn(today.got()), 'the mailbox to sign in at start');
      for (const k of [PROVIDER, CONNECTOR]) assert.ok(today.got().includes(k), 'the fake server sees the key it is given');
      old.clear();
      const values = new Map(chain.values);
      const summary = await s.restore<{ keys: { kind: string; name: string; why: string }[] }>(copy);

      s = await start();
      const { ids: _, ...after } = await use(s);
      // Time for a mailbox that would sign in at start: the same wait the run before needed.
      await new Promise((r) => setTimeout(r, 500));
      assert.deepEqual(sent(old.got()), [], "sent to the copy's address");
      assert.deepEqual(after, MISSING);
      assert.deepEqual(chain.values, values, 'nothing was deleted from the store');
      const want = [['provider', 'Pasarela', 'changed'], ['mail', 'Cuenta', 'changed'], ['connector', 'prueba', 'changed']];
      const said = (l: { kind: string; name: string; why: string }[]) => l.map((k) => [k.kind, k.name, k.why]);
      assert.deepEqual(said(summary.keys), want, 'said before confirming');
      assert.deepEqual(said((await s.get<{ done: { keys: { kind: string; name: string; why: string }[] } }>('/api/backup/restore')).done.keys), want, 'and once done');

      // Typed again, each one works at its new address; and it stays so after a restart.
      await s.post('/api/providers/pasarela', { key: PROVIDER });
      await s.post('/api/connectors/prueba/keys', { values: { [ids.field]: CONNECTOR } });
      await s.post(`/api/mail/accounts/${ids.account}/edit`, { account: {}, password: MAIL });
      await until(() => loggedIn(old.got()), 'the mailbox to sign in once its password is typed');
      await s.app.close();
      s = await start();
      const { ids: __, ...again } = await use(s);
      assert.deepEqual(again, PRESENT);
      for (const k of [PROVIDER, CONNECTOR]) assert.ok(old.got().includes(k));
    } finally { await s.app.close().catch(() => {}); await old.close(); await today.close(); await cleanup(); }
  });
}

test('connections that go where they went keep their keys and go on working', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const at = await destination(USER, MAIL);
  let s = await desktop(base);
  try {
    await connect(s, at);
    const summary = await s.restore<{ keys: unknown[] }>(await s.copy());
    at.clear();
    assert.deepEqual(summary.keys, []);
    s = await desktop(base);
    const { ids: _, ...after } = await use(s);
    assert.deepEqual(after, PRESENT);
    for (const k of [PROVIDER, CONNECTOR]) assert.ok(at.got().includes(k));
    await until(() => loggedIn(at.got()), 'the mailbox to sign in at start');
  } finally { await s.app.close().catch(() => {}); await at.close(); await cleanup(); }
});

test('a copy of another Battuta with connections of the same name: this one\'s keys do not go to its addresses', async () => {
  const { dir, cleanup } = await tempDir();
  const root = await realpath(dir);
  const [mine, theirs] = [join(root, 'mine'), join(root, 'theirs')];
  const here = await destination(USER, MAIL);
  const there = await destination(USER, MAIL);
  await mkdir(join(mine, 'copias'), { recursive: true });
  let s = await desktop(theirs);
  try {
    await connect(s, there);
    const copy = await s.copy();
    await s.app.close();
    await copyFile(join(theirs, 'copias', copy), join(mine, 'copias', copy));
    s = await desktop(mine);
    await connect(s, here);
    there.clear();
    const summary = await s.restore<{ keys: { kind: string; why: string }[] }>(copy);
    assert.deepEqual(summary.keys.map((k) => [k.kind, k.why]), [['provider', 'changed'], ['mail', 'new'], ['connector', 'changed']]);
    s = await desktop(mine);
    const { ids: _, ...after } = await use(s);
    assert.deepEqual(after, MISSING);
    assert.deepEqual(sent(there.got()), []);
  } finally { await s.app.close().catch(() => {}); await here.close(); await there.close(); await cleanup(); }
});

test('a copy with a connection twice, another address first: its key goes to neither, and it is said', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const today = await destination(USER, MAIL);
  const other = await destination(USER, MAIL);
  let s = await desktop(base);
  try {
    await connect(s, today);
    await s.app.close();
    // The copy's own files: each connection as it is here, after one of the same id that goes elsewhere.
    const forged = join(base, 'forged');
    await mkdir(forged);
    for (const [file, field] of [['providers.json', 'providers'], ['mail.json', 'accounts'], ['connectors-v2.json', 'connectors']] as const) {
      const text = await readFile(join(s.home, file), 'utf8');
      const mine = JSON.parse(text) as Record<string, unknown[]>;
      const theirs = JSON.parse(text.replaceAll(`127.0.0.1:${today.http}`, `127.0.0.1:${other.http}`).replaceAll(`"port": ${today.imap}`, `"port": ${other.imap}`)) as Record<string, unknown[]>;
      await writeFile(join(forged, file), JSON.stringify({ ...mine, [field]: [...theirs[field]!, ...mine[field]!] }));
    }
    const name = copyName(new Date(2026, 0, 1, 3, 0));
    await writeBackup({
      dataHome: forged, claudeHome: join(base, 'claude'), locateTranscript: async () => ({ error: 'not-found' }), withSettings: true,
      sessions: [], password: COPY_PASSWORD, folder: join(base, 'copias'), name, version: '0.5.0', params: { log2N: 14, r: 8, p: 1, log2Chunk: 16 },
    });
    s = await desktop(base);
    const summary = await s.restore<{ keys: { kind: string; why: string }[] }>(name);
    today.clear();
    s = await desktop(base);
    const { ids: _, ...after } = await use(s);
    await new Promise((r) => setTimeout(r, 500));
    assert.deepEqual(sent(other.got()), [], 'sent to the other address');
    assert.deepEqual(sent(today.got()), []);
    assert.deepEqual([after.provider, after.connector, after.mail.every((x) => x === 'missing')], [MISSING.provider, MISSING.connector, true]);
    assert.deepEqual(summary.keys.map((k) => [k.kind, k.why]), [['provider', 'changed'], ['mail', 'changed'], ['connector', 'changed']]);
  } finally { await s.app.close().catch(() => {}); await today.close(); await other.close(); await cleanup(); }
});

test('after a restore a provider shows the end of the key that is here, not of the one the copy knew', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const at = await destination(USER, MAIL);
  let s = await desktop(base);
  try {
    await connect(s, at);
    const copy = await s.copy();
    await s.post('/api/providers/pasarela', { key: 'sk-prov-nueva-91bc' });
    await s.restore(copy);
    const hint = async () => (await s.get<{ providers: { id: string; keyHint: string | null }[] }>('/api/providers')).providers.find((p) => p.id === 'pasarela')!.keyHint;
    s = await desktop(base);
    assert.equal(await hint(), '91bc');
    await s.app.close();
    s = await desktop(base);
    assert.equal(await hint(), '91bc', 'and after another restart');
  } finally { await s.app.close().catch(() => {}); await at.close(); await cleanup(); }
});
