import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { copyFile, link, mkdir, open, readdir, readFile, stat, unlink, utimes, writeFile, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { createSecrets, SecretError, type SecretsOptions } from '../src/system/secrets.ts';
import { SecretsFile } from '../src/system/secrets-file.ts';
import { agentEnv } from '../src/system/agent-process.ts';
import { childEnv } from '../src/system/claude-cli.ts';
import { isSecretVar, withoutSecrets } from '../src/system/exec.ts';
import { tempDir } from './helpers.ts';

const KEY = 'sk-or-v1-demo-not-a-key-5c7e';
const OTHER = 'sk-or-v1-demo-not-a-key-9b1d';
const FILE = 'secrets.enc.json';
const MASTER = 'secrets.key';
const posix = process.platform !== 'win32';

/** A store as in the container: the server's folder for the master key, the person's for the file. */
async function setup(env: Record<string, string | undefined> = { BATTUTA_CONTAINER: '1' }, extra: Partial<SecretsOptions> = {}) {
  const { dir, cleanup } = await tempDir();
  const server = join(dir, 'server');
  const person = join(dir, 'person');
  await mkdir(server);
  await mkdir(person);
  const make = (e = env, o: Partial<SecretsOptions> = extra) =>
    createSecrets({ home: server, dataHome: person, owner: 'local', env: e, platform: 'linux', run: async () => { throw new Error('no program may run for the file store'); }, ...o });
  return { dir, server, person, cleanup, make, secrets: make() };
}

const mode = async (p: string) => (await stat(p)).mode & 0o777;

test('in a container with no variables: the key is saved encrypted in the person’s folder, 0600, and comes back', async () => {
  const s = await setup();
  try {
    assert.equal(s.secrets.kind, 'file');
    assert.deepEqual(await s.secrets.check(), { ok: true });
    assert.equal(await s.secrets.get('provider.openrouter'), null);
    await s.secrets.set('provider.openrouter', KEY);
    assert.equal(await s.secrets.get('provider.openrouter'), KEY);
    // Another process of the same person (a restart) reads it with the master key left on the volume.
    assert.equal(await s.make().get('provider.openrouter'), KEY);
    const raw = await readFile(join(s.person, FILE), 'utf8');
    assert.ok(!raw.includes(KEY) && !raw.includes(KEY.slice(4)), 'never in clear');
    assert.ok(!(await readdir(s.server)).includes(FILE), 'the file is the person’s, not the server’s');
    if (posix) {
      assert.equal(await mode(join(s.person, FILE)), 0o600);
      assert.equal(await mode(join(s.server, MASTER)), 0o600);
    }
    await s.secrets.delete('provider.openrouter');
    assert.equal(await s.secrets.get('provider.openrouter'), null);
    await s.secrets.delete('provider.openrouter');
  } finally { await s.cleanup(); }
});

test('names and values are checked as in the other stores', async () => {
  const s = await setup();
  try {
    await assert.rejects(s.secrets.set('Bad Name', KEY), (e: unknown) => e instanceof SecretError && e.code === 'bad-name');
    await assert.rejects(s.secrets.set('provider.x', 'has space'), (e: unknown) => e instanceof SecretError && e.code === 'bad-value');
  } finally { await s.cleanup(); }
});

test('a BATTUTA_SECRET_* variable wins over what was saved', async () => {
  const s = await setup();
  try {
    await s.secrets.set('provider.openrouter', KEY);
    const withVar = s.make({ BATTUTA_CONTAINER: '1', BATTUTA_SECRET_PROVIDER_OPENROUTER: OTHER });
    assert.equal(await withVar.get('provider.openrouter'), OTHER);
  } finally { await s.cleanup(); }
});

test('BATTUTA_SECRETS=env stays variables-only in a container; an unknown value counts as env, said without the value', async () => {
  const said: string[] = [];
  const warn = console.warn;
  console.warn = (...a: unknown[]) => { said.push(a.map(String).join(' ')); };
  try {
  for (const value of ['env', 'ENV', 'evn', 'keychain']) {
    const s = await setup({ BATTUTA_CONTAINER: '1', BATTUTA_SECRETS: value, BATTUTA_SECRET_PROVIDER_A: OTHER });
    try {
      assert.equal(s.secrets.kind, 'env', value);
      assert.equal(await s.secrets.get('provider.a'), OTHER);
      await assert.rejects(s.secrets.set('provider.b', KEY), (e: unknown) => e instanceof SecretError && e.code === 'read-only');
      assert.deepEqual(await readdir(s.person), [], 'nothing written');
      assert.deepEqual(await readdir(s.server), [], 'no master key made');
    } finally { await s.cleanup(); }
  }
  } finally { console.warn = warn; }
  assert.equal(said.length, 1, said.join('\n'));
  assert.match(said[0]!, /not recognized/);
  assert.ok(!/evn|keychain/.test(said[0]!), 'never the value itself');
});

test('BATTUTA_SECRETS=file uses the file on any system; without it, a desktop keeps its system store', async () => {
  const s = await setup({ BATTUTA_SECRETS: 'file' }, { platform: 'darwin' });
  try {
    assert.equal(s.secrets.kind, 'file');
    assert.equal(s.make({}, { platform: 'darwin', run: async () => ({ code: 0, stdout: '' }) }).kind, 'keychain');
    assert.equal(s.make({}, { platform: 'linux', run: async () => ({ code: 0, stdout: '' }) }).kind, 'libsecret');
  } finally { await s.cleanup(); }
});

test('with BATTUTA_SECRETS_KEY the master key comes from it and none is left on the volume', async () => {
  const master = randomBytes(32).toString('base64');
  const s = await setup({ BATTUTA_CONTAINER: '1', BATTUTA_SECRETS_KEY: master });
  try {
    await s.secrets.set('provider.openrouter', KEY);
    assert.ok(!(await readdir(s.server)).includes(MASTER));
    assert.equal(await s.make().get('provider.openrouter'), KEY);
    // Without the variable, a generated key does not open it: the entry reads as missing.
    assert.equal(await s.make({ BATTUTA_CONTAINER: '1' }).get('provider.openrouter'), null);
  } finally { await s.cleanup(); }
});

test('a malformed BATTUTA_SECRETS_KEY never falls back to a generated key: nothing is saved, variables still read', async () => {
  for (const bad of ['short', randomBytes(16).toString('base64'), 'x'.repeat(44)]) {
    const s = await setup({ BATTUTA_CONTAINER: '1', BATTUTA_SECRETS_KEY: bad, BATTUTA_SECRET_PROVIDER_A: OTHER });
    try {
      assert.deepEqual(await s.secrets.check(), { ok: false, reason: 'bad-master-key' });
      await assert.rejects(s.secrets.set('provider.b', KEY), (e: unknown) => e instanceof SecretError && e.code === 'unavailable');
      assert.equal(await s.secrets.get('provider.b'), null);
      assert.equal(await s.secrets.get('provider.a'), OTHER);
      assert.ok(!(await readdir(s.server)).includes(MASTER));
    } finally { await s.cleanup(); }
  }
});

test('a changed master key: that entry reads as missing and stays intact; saving another touches nothing else', async () => {
  const first = randomBytes(32).toString('base64');
  const second = randomBytes(32).toString('base64');
  const s = await setup({ BATTUTA_CONTAINER: '1', BATTUTA_SECRETS_KEY: first });
  try {
    await s.secrets.set('provider.openrouter', KEY);
    const changed = s.make({ BATTUTA_CONTAINER: '1', BATTUTA_SECRETS_KEY: second });
    assert.equal(await changed.get('provider.openrouter'), null);
    await changed.set('provider.deepseek', OTHER);
    assert.equal(await changed.get('provider.deepseek'), OTHER);
    // The old key back: the first entry is there again.
    assert.equal(await s.make().get('provider.openrouter'), KEY);
    // Typing it again under the new key replaces only that entry.
    await changed.set('provider.openrouter', KEY);
    assert.equal(await changed.get('provider.openrouter'), KEY);
  } finally { await s.cleanup(); }
});

test('a broken file is set aside, never lost, and saving starts a new one', async () => {
  const s = await setup();
  try {
    await writeFile(join(s.person, FILE), '{not json');
    assert.equal(await s.secrets.get('provider.openrouter'), null);
    await s.secrets.set('provider.openrouter', KEY);
    assert.equal(await s.secrets.get('provider.openrouter'), KEY);
    const aside = (await readdir(s.person)).filter((f) => f.startsWith('secrets.enc.corrupt-'));
    assert.equal(aside.length, 1);
    assert.equal(await readFile(join(s.person, aside[0]!), 'utf8'), '{not json');
    if (posix) assert.equal(await mode(join(s.person, aside[0]!)), 0o600);
  } finally { await s.cleanup(); }
});

test('entries cannot be swapped, and a file copied from another person opens nothing', async () => {
  const s = await setup();
  try {
    await s.secrets.set('provider.a', KEY);
    await s.secrets.set('provider.b', OTHER);
    const file = join(s.person, FILE);
    const original = await readFile(file, 'utf8');
    const d = JSON.parse(original) as { entries: Record<string, unknown> };
    [d.entries['provider.a'], d.entries['provider.b']] = [d.entries['provider.b'], d.entries['provider.a']];
    await writeFile(file, JSON.stringify(d));
    assert.equal(await s.secrets.get('provider.a'), null);
    assert.equal(await s.secrets.get('provider.b'), null);
    await writeFile(file, original);
    // Same server, same master key, another person: their folder holds a copy of this file.
    const other = join(s.dir, 'other');
    await mkdir(other);
    await copyFile(file, join(other, FILE));
    const theirs = s.make(undefined, { dataHome: other, owner: 'someone-else' });
    assert.equal(await theirs.get('provider.a'), null);
    assert.equal(await s.secrets.get('provider.a'), KEY);
  } finally { await s.cleanup(); }
});

test('two processes starting at once agree on one generated master key', async () => {
  const s = await setup();
  try {
    const stores = Array.from({ length: 6 }, () => s.make());
    await Promise.all(stores.map((x, i) => x.set(`provider.p${i}`, `${KEY}${i}`)));
    const reader = s.make();
    for (let i = 0; i < stores.length; i++) assert.equal(await reader.get(`provider.p${i}`), `${KEY}${i}`);
    assert.equal(Buffer.from((await readFile(join(s.server, MASTER), 'utf8')).trim(), 'base64').length, 32);
  } finally { await s.cleanup(); }
});

test('saves in one process never drop each other', async () => {
  const s = await setup();
  try {
    await Promise.all(Array.from({ length: 10 }, (_, i) => s.secrets.set(`provider.p${i}`, `${KEY}${i}`)));
    for (let i = 0; i < 10; i++) assert.equal(await s.secrets.get(`provider.p${i}`), `${KEY}${i}`);
  } finally { await s.cleanup(); }
});

test('nothing of a key or of the master key reaches the log', async () => {
  const master = randomBytes(32).toString('base64');
  const lines: string[] = [];
  const saved = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
  const s = await setup({ BATTUTA_CONTAINER: '1', BATTUTA_SECRETS_KEY: master });
  try {
    await s.secrets.set('provider.openrouter', KEY);
    await writeFile(join(s.person, FILE), '{not json');
    await s.secrets.get('provider.openrouter');
    await s.secrets.set('provider.openrouter', KEY);
    await s.make({ BATTUTA_CONTAINER: '1', BATTUTA_SECRETS_KEY: randomBytes(32).toString('base64') }).get('provider.openrouter');
    await s.make({ BATTUTA_CONTAINER: '1', BATTUTA_SECRETS_KEY: 'bad' }).check();
    await s.make({ BATTUTA_CONTAINER: '1', BATTUTA_SECRETS: 'evn' }).check();
  } finally {
    Object.assign(console, saved);
    await s.cleanup();
  }
  const all = lines.join('\n');
  assert.ok(!all.includes(KEY) && !all.includes(master), all);
});

test('the master key variable never reaches a program Battuta starts', () => {
  for (const name of ['BATTUTA_SECRETS_KEY', 'battuta_secrets_key']) assert.equal(isSecretVar(name), true, name);
  assert.equal(isSecretVar('BATTUTA_SECRETS'), false);
  const env = { PATH: '/bin', BATTUTA_SECRETS: 'file', BATTUTA_SECRETS_KEY: 'k' };
  assert.deepEqual(withoutSecrets(env), { PATH: '/bin', BATTUTA_SECRETS: 'file' });
  assert.equal(childEnv(env, '0.0.0').BATTUTA_SECRETS_KEY, undefined);
});

test('on a volume without hard links the key is still made once, and the store works', async () => {
  for (const code of ['EPERM', 'EXDEV', 'ENOTSUP']) {
    const s = await setup();
    try {
      let refused = 0;
      const fs = { link: async () => { refused++; throw Object.assign(new Error('no links here'), { code }); } };
      const stores = Array.from({ length: 6 }, (_, i) => new SecretsFile({ serverHome: s.server, dataHome: join(s.dir, `p${i}`), owner: `p${i}`, env: {}, fs }));
      for (let i = 0; i < stores.length; i++) await mkdir(join(s.dir, `p${i}`));
      await Promise.all(stores.map((x, i) => x.set('provider.openrouter', `${KEY}${i}`)));
      assert.ok(refused > 0, code);
      for (let i = 0; i < stores.length; i++) {
        const again = new SecretsFile({ serverHome: s.server, dataHome: join(s.dir, `p${i}`), owner: `p${i}`, env: {} });
        assert.equal(await again.get('provider.openrouter'), `${KEY}${i}`, code);
      }
      if (posix) assert.equal(await mode(join(s.server, MASTER)), 0o600);
      assert.deepEqual((await readdir(s.server)).filter((f) => f.endsWith('.tmp')), [], 'no temporary file left');
    } finally { await s.cleanup(); }
  }
});

test('the lock of the file appears whole or not at all: linked into place already holding its owner, no temporary file left', async () => {
  const s = await setup();
  try {
    // A process cut between creating the lock and writing it left an empty one, which held every
    // other process until it was old (30 s); now only a whole lock is ever put in place.
    const placed: string[] = [];
    const fs = { link: async (from: string, to: string) => {
      if (to.endsWith('.lock')) placed.push(await readFile(from, 'utf8'));
      await link(from, to);
    } };
    const store = new SecretsFile({ serverHome: s.server, dataHome: s.person, owner: 'local', env: {}, fs });
    await store.set('provider.openrouter', KEY);
    await store.set('provider.other', OTHER);
    assert.ok(placed.length >= 2, 'every lock placed by a link');
    for (const body of placed) assert.equal((JSON.parse(body) as { pid: number }).pid, process.pid, 'with its owner inside');
    assert.deepEqual((await readdir(s.person)).filter((f) => f.endsWith('.tmp') || f.endsWith('.lock')), [], 'nothing left behind');
    assert.equal(await new SecretsFile({ serverHome: s.server, dataHome: s.person, owner: 'local', env: {} }).get('provider.other'), OTHER);
  } finally { await s.cleanup(); }
});

const temps = async (dir: string) => (await readdir(dir)).filter((f) => f.endsWith('.tmp'));

test('a lock held by another: no temporary file is made for it, and none is left when the wait gives up', async () => {
  const s = await setup();
  try {
    // Held by a live process (this one), fresh: every turn of the wait finds it taken.
    await writeFile(join(s.person, `${FILE}.lock`), JSON.stringify({ pid: process.pid, ns: 'x', at: Date.now(), token: 'someone-else' }));
    // A process cut during the wait would leave each one it made: none is made while the lock is taken.
    let made = 0;
    const counting = async (path: string, flags: string, mode: number) => { if (path.includes('.lock.')) made++; return open(path, flags, mode); };
    const store = new SecretsFile({ serverHome: s.server, dataHome: s.person, owner: 'local', env: {}, lockWaitMs: 300, namespace: 'x', fs: { link, open: counting } });
    await assert.rejects(store.set('provider.openrouter', KEY), /held/);
    assert.equal(made, 0, 'no temporary file for a lock that is taken');
    assert.deepEqual(await temps(s.person), []);
  } finally { await s.cleanup(); }
});

test('a temporary file that cannot be written (a full disk) is removed, for the lock and for the generated key', async () => {
  const s = await setup();
  try {
    const full = async (path: string, flags: string, mode: number) => {
      const h = await open(path, flags, mode);
      return Object.assign(Object.create(h) as FileHandle, { writeFile: async () => { throw Object.assign(new Error('no space'), { code: 'ENOSPC' }); }, close: () => h.close() });
    };
    const store = new SecretsFile({ serverHome: s.server, dataHome: s.person, owner: 'local', env: {}, fs: { link, open: full } });
    await assert.rejects(store.set('provider.openrouter', KEY));
    assert.deepEqual(await temps(s.person), [], 'the lock\'s');
    assert.deepEqual(await temps(s.server), [], 'the key\'s');
  } finally { await s.cleanup(); }
});

test('the temporary files of a lock left by processes cut while taking it go once they are old; a fresh one stays', async () => {
  const s = await setup();
  try {
    const old = join(s.person, `${FILE}.lock.aaaaaaaaaaaa.tmp`);
    const fresh = join(s.person, `${FILE}.lock.bbbbbbbbbbbb.tmp`);
    await writeFile(old, '{}');
    await writeFile(fresh, '{}');
    const then = new Date(Date.now() - 60_000);
    await utimes(old, then, then);
    await new SecretsFile({ serverHome: s.server, dataHome: s.person, owner: 'local', env: {} }).set('provider.openrouter', KEY);
    assert.deepEqual(await temps(s.person), [`${FILE}.lock.bbbbbbbbbbbb.tmp`]);
  } finally { await s.cleanup(); }
});

test('over NFS a link that reached the server can answer EEXIST: a lock holding its own token is taken', async () => {
  const s = await setup();
  try {
    const nfs = { link: async (from: string, to: string) => {
      await link(from, to);
      if (to.endsWith('.lock')) throw Object.assign(new Error('retransmitted'), { code: 'EEXIST' });
    } };
    const store = new SecretsFile({ serverHome: s.server, dataHome: s.person, owner: 'local', env: {}, fs: nfs, lockWaitMs: 1000 });
    await store.set('provider.openrouter', KEY);
    assert.equal(await new SecretsFile({ serverHome: s.server, dataHome: s.person, owner: 'local', env: {} }).get('provider.openrouter'), KEY);
    assert.deepEqual((await readdir(s.person)).filter((f) => f.endsWith('.lock') || f.endsWith('.tmp')), [], 'released, nothing left');
  } finally { await s.cleanup(); }
});

test('without hard links, several processes of one person on one folder take the lock in turn: no save is lost, nothing left', async () => {
  for (const code of ['EPERM', 'ENOTSUP']) {
    const s = await setup();
    try {
      const fs = { link: async () => { throw Object.assign(new Error('no links here'), { code }); } };
      const stores = Array.from({ length: 6 }, () => new SecretsFile({ serverHome: s.server, dataHome: s.person, owner: 'local', env: {}, fs }));
      await Promise.all(stores.flatMap((x, i) => [0, 1, 2].map((j) => x.set(`provider.p${i}x${j}`, `${KEY}${i}${j}`))));
      const again = new SecretsFile({ serverHome: s.server, dataHome: s.person, owner: 'local', env: {} });
      for (let i = 0; i < stores.length; i++) for (const j of [0, 1, 2]) assert.equal(await again.get(`provider.p${i}x${j}`), `${KEY}${i}${j}`, `${code} ${i} ${j}`);
      assert.deepEqual((await readdir(s.person)).filter((f) => f.endsWith('.lock') || f.endsWith('.tmp')), [], code);
    } finally { await s.cleanup(); }
  }
});

test('a generated key file that is not a key: Estado says so, nothing is saved and it is never overwritten', async () => {
  const s = await setup();
  try {
    await writeFile(join(s.server, MASTER), 'not a key at all, and long enough to not be half written\n');
    assert.deepEqual(await s.secrets.check(), { ok: false, reason: 'bad-key-file' });
    await assert.rejects(s.secrets.set('provider.openrouter', KEY), (e: unknown) => e instanceof SecretError && e.code === 'unavailable');
    assert.match(await readFile(join(s.server, MASTER), 'utf8'), /^not a key/);
    assert.ok(!(await readdir(s.person)).includes(FILE));
  } finally { await s.cleanup(); }
});

test('BATTUTA_SECRETS_KEY never reaches a session, a routine script, the terminal or OpenCode', () => {
  const master = randomBytes(32).toString('base64');
  const env = { PATH: '/bin', HOME: '/h', BATTUTA_SECRETS_KEY: master, BATTUTA_SECRET_PROVIDER_X: KEY };
  // Sessions, routine scripts and the terminal start from childEnv; OpenCode from agentEnv; an
  // extension's launcher and every other tool from withoutSecrets.
  for (const [what, e] of [['session, routine script, terminal', childEnv(env, '0.0.0')], ['OpenCode', agentEnv(env, { OPENCODE_CONFIG_CONTENT: '{}' })], ['launcher and tools', withoutSecrets(env)]] as const) {
    const text = JSON.stringify(e);
    assert.ok(!text.includes(master) && !text.includes(KEY), what);
  }
});

test('the generated master key removed or replaced while running: what is saved after still opens after a restart', async () => {
  const s = await setup();
  try {
    await s.secrets.set('provider.a', KEY);
    // Removed: a save makes a new key, and a restart reads with it.
    await unlink(join(s.server, MASTER));
    await s.secrets.set('provider.b', OTHER);
    assert.ok((await readdir(s.server)).includes(MASTER));
    assert.equal(await s.make().get('provider.b'), OTHER);
    // Replaced by another key: the next save is sealed with that one.
    await writeFile(join(s.server, MASTER), `${randomBytes(32).toString('base64')}\n`, { mode: 0o600 });
    await s.secrets.set('provider.c', KEY);
    assert.equal(await s.make().get('provider.c'), KEY);
  } finally { await s.cleanup(); }
});
