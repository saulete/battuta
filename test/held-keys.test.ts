import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { KEY_RULES } from '../src/core/key-destinations.ts';
import { ProviderError, Providers } from '../src/core/providers/index.ts';
import { HELD_FILE, holdKeys, withHeldKeys } from '../src/system/held-keys.ts';
import { applyPendingRestore, JOURNAL_FILE, PENDING_FILE, readRestoreResult, restoreUnsettled, STAGING_DIR } from '../src/system/restore-apply.ts';
import type { Secrets } from '../src/system/secrets.ts';
import { memoryKeychain } from './support/key-destinations.ts';
import { tempDir } from './helpers.ts';

/** The keys a restore leaves without their destination: held, never deleted, and let go when typed again. */
const ID = 'held01';
const ASIDE = 'trash/restore-2026-11-17T12-00-00-000';
const providers = (host: string) => JSON.stringify({ version: 1, providers: [{ id: 'x', preset: 'custom', name: 'X', baseUrl: `https://${host}`, models: [], keyHint: 'ey-x' }, { id: 'y', preset: 'custom', name: 'Y', baseUrl: 'https://same.example', models: [], keyHint: 'ey-y' }] });

/** A data folder with its keys, and a copy checked and confirmed that takes provider X elsewhere. */
async function pending(dir: string) {
  const home = join(dir, 'home');
  const staged = join(home, STAGING_DIR, ID, 'data');
  await mkdir(staged, { recursive: true });
  await writeFile(join(home, 'providers.json'), providers('today.example'));
  await writeFile(join(staged, 'providers.json'), providers('copy.example'));
  await writeFile(join(home, PENDING_FILE), JSON.stringify({ version: 1, id: ID, at: Date.now() }));
  const chain = memoryKeychain();
  for (const n of ['provider.x', 'provider.y']) chain.values.set(n, `key-${n.at(-1)}`);
  const start = () => applyPendingRestore({ dataHome: home, claudeHome: join(dir, 'claude'), withSettings: true, keyRules: KEY_RULES, log: () => {} });
  const store = async () => withHeldKeys(chain.store(), home, await restoreUnsettled(home));
  const keys = async () => { const s = await store(); return [await s.get('provider.x'), await s.get('provider.y')]; };
  const host = async () => new URL((JSON.parse(await readFile(join(home, 'providers.json'), 'utf8')) as { providers: { baseUrl: string }[] }).providers[0]!.baseUrl).host;
  return { home, staged, chain, start, store, keys, host };
}
type Pending = Awaited<ReturnType<typeof pending>>;
const inTemp = (run: (p: Pending) => Promise<void>) => async () => {
  const { dir, cleanup } = await tempDir();
  try { await run(await pending(dir)); } finally { await cleanup(); }
};
const noChmod = process.platform === 'win32' ? 'Windows has no POSIX permission bits' : process.getuid?.() === 0 ? 'root writes everywhere' : false;

test('nothing is held before the restore is applied; then only the key whose destination changed', inTemp(async (p) => {
  assert.deepEqual(await p.keys(), ['key-x', 'key-y']);
  await p.start();
  assert.equal(await p.host(), 'copy.example');
  assert.deepEqual(await p.keys(), [null, 'key-y']);
  assert.equal(p.chain.values.get('provider.x'), 'key-x', 'still in the store');
  assert.deepEqual((await readRestoreResult(p.home))!.keys, [{ scope: 'provider.x', kind: 'provider', name: 'X', why: 'changed' }]);
}));

test('a session with a held provider does not start: its key is missing, and no other is touched', inTemp(async (p) => {
  await p.start();
  const providers = new Providers({ home: p.home, secrets: await p.store() });
  await providers.load();
  assert.deepEqual(providers.views().map((v) => [v.id, v.keySource, v.keyHint]), [['x', null, null], ['y', 'saved', 'ey-y']]);
  await assert.rejects(providers.launchEnv('x', 'm'), (e: unknown) => e instanceof ProviderError && e.code === 'no-key');
  assert.ok(JSON.stringify(await providers.launchEnv('y', 'm')).includes('key-y'));
}));

// A version that knew nothing of this, stopped in the middle, and this one finishes it.
for (const at of ['listed', 'moved', 'placed', 'conversations'] as const) {
  test(`a restore begun by an earlier version and cut with the file ${at}: its key is held all the same`, inTemp(async (p) => {
    const file = 'providers.json';
    if (at !== 'listed') {
      await mkdir(dirname(join(p.home, ASIDE, file)), { recursive: true });
      await rename(join(p.home, file), join(p.home, ASIDE, file));
    }
    if (at === 'placed' || at === 'conversations') await rename(join(p.staged, file), join(p.home, file));
    await writeFile(join(p.home, JOURNAL_FILE), JSON.stringify({
      version: 1, id: ID, aside: ASIDE, parts: [file], moved: at === 'listed' ? [] : [file], placed: at === 'placed' || at === 'conversations' ? [file] : [],
      conversations: at === 'conversations', at: 1,
    }));
    assert.deepEqual(await p.keys(), [null, null], 'before it is finished, none is free');
    await p.start();
    assert.equal(await p.host(), 'copy.example');
    assert.deepEqual(await p.keys(), [null, 'key-y']);
    assert.equal(p.chain.values.size, 2);
  }));
}

test('cut after the keys were held: the next start finishes, and one typed again meanwhile stays free', inTemp(async (p) => {
  await p.start();
  await (await p.store()).set('provider.x', 'key-new');
  await writeFile(join(p.home, JOURNAL_FILE), JSON.stringify({ version: 1, id: ID, aside: ASIDE, parts: ['providers.json'], moved: ['providers.json'], placed: ['providers.json'], conversations: true, held: true, at: 1 }));
  await p.start();
  assert.deepEqual(await p.keys(), ['key-new', 'key-y']);
}));

test('a restore the disk refuses is undone: every key as it was', { skip: noChmod }, inTemp(async (p) => {
  await chmod(p.staged, 0o500);
  try { assert.equal(await p.start(), null); } finally { await chmod(p.staged, 0o700).catch(() => {}); }
  assert.equal(await p.host(), 'today.example');
  assert.deepEqual(await p.keys(), ['key-x', 'key-y']);
}));

test('a list that cannot be written undoes the restore: a key is never free with its connection changed', inTemp(async (p) => {
  // A folder in its place: the list cannot be written there.
  await mkdir(join(p.home, HELD_FILE, 'x'), { recursive: true });
  assert.equal(await p.start(), null);
  assert.equal(await p.host(), 'today.example');
}));

test('a restore that could be neither applied nor undone: what it changed is held, once', inTemp(async (p) => {
  await mkdir(join(p.home, ASIDE), { recursive: true });
  await rename(join(p.home, 'providers.json'), join(p.home, ASIDE, 'providers.json'));
  await rename(join(p.staged, 'providers.json'), join(p.home, 'providers.json'));
  await writeFile(join(p.home, JOURNAL_FILE), JSON.stringify({ version: 1, id: ID, aside: ASIDE, parts: ['providers.json'], moved: ['providers.json'], placed: ['providers.json'], failed: true, at: 1 }));
  assert.equal(await p.start(), null);
  assert.deepEqual(await p.keys(), [null, 'key-y']);
  await (await p.store()).set('provider.x', 'key-new');
  await p.start();
  assert.deepEqual(await p.keys(), ['key-new', 'key-y']);
}));

test('a copy that spells a file another way holds its key too: some disks take it for the same one', inTemp(async (p) => {
  await rename(join(p.staged, 'providers.json'), join(p.staged, 'ProviderS.json'));
  await p.start();
  assert.equal((await p.keys())[0], null);
}));

test('a second restore holds again a key typed after the first', inTemp(async (p) => {
  await p.start();
  await (await p.store()).set('provider.x', 'key-new');
  await holdKeys(p.home, ['provider.x']);
  assert.deepEqual(await p.keys(), [null, 'key-y']);
}));

test('the store with held names: each long and short name under one, let go one by one; the rest and a variable pass', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const chain = memoryKeychain();
    const open = async (more: Partial<Secrets> = {}) => withHeldKeys(Object.assign(chain.store(), more), dir);
    const long = 'z'.repeat(2000);
    await (await open()).setLong!('connector.c.oauth', long);
    await (await open()).set('connector.c.token', 't');
    await (await open()).set('connector.cc.token', 'other');
    await (await open()).set('backup.password', 'b');
    await holdKeys(dir, ['connector.c']);
    let s = await open();
    const read = async () => [await s.getLong!('connector.c.oauth'), await s.get('connector.c.token'), await s.get('connector.cc.token'), await s.get('backup.password')];
    assert.deepEqual(await read(), [null, null, 'other', 'b']);
    assert.deepEqual([s.kind, s.held!('connector.c.token'), s.held!('connector.cc.token'), await s.check()], ['keychain', true, false, { ok: true }]);
    await Promise.all([s.setLong!('connector.c.oauth', `${long}2`), s.set('connector.c.token', 't2')]);
    assert.deepEqual(await read(), [`${long}2`, 't2', 'other', 'b']);
    s = await open();
    assert.deepEqual(await read(), [`${long}2`, 't2', 'other', 'b'], 'after a restart too');

    await holdKeys(dir, ['connector.c']);
    s = await open({ variableHint: (n) => (n === 'connector.c.token' ? '…t2' : null) });
    assert.deepEqual([await s.get('connector.c.token'), s.held!('connector.c.token'), await s.getLong!('connector.c.oauth')], ['t2', false, null]);

    // A list nobody can read: every key with a destination waits, and the ones with none do not.
    await writeFile(join(dir, HELD_FILE), '{');
    s = await open();
    assert.deepEqual(await read(), [null, null, null, 'b']);
    await s.set('connector.cc.token', 'typed');
    s = await open();
    assert.deepEqual(await read(), [null, null, 'typed', 'b']);
    assert.deepEqual(await readdir(dir), [HELD_FILE]);
  } finally { await cleanup(); }
});
