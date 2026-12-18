import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSecrets, SecretError } from '../src/system/secrets.ts';
import { SecretsFile } from '../src/system/secrets-file.ts';
import { childEnv } from '../src/system/claude-cli.ts';
import { CREDENTIAL_VARS, isSecretVar, withoutSecrets } from '../src/system/exec.ts';
import { agentEnv } from '../src/system/agent-process.ts';
import { secretsCheck } from '../src/system/checks.ts';
import { tempDir } from './helpers.ts';

const KEY = 'sk-or-v1-demo-not-a-key-5c7e';
const OTHER = 'sk-or-v1-demo-not-a-key-9b1d';
const MASTER = 'secrets.key';
const newKey = () => randomBytes(32).toString('base64');

async function setup() {
  const { dir, cleanup } = await tempDir();
  const server = join(dir, 'server');
  const person = join(dir, 'person');
  await mkdir(server);
  await mkdir(person);
  const make = (env: Record<string, string | undefined>) =>
    createSecrets({ home: server, dataHome: person, owner: 'local', env: { BATTUTA_CONTAINER: '1', ...env }, platform: 'linux', run: async () => { throw new Error('no program may run for the file store'); } });
  return { dir, server, person, cleanup, make };
}

test('BATTUTA_SECRETS_KEY_OLD never reaches a session, a script, the terminal, OpenCode or a tool', () => {
  const old = newKey();
  for (const name of ['BATTUTA_SECRETS_KEY_OLD', 'battuta_secrets_key_old']) assert.equal(isSecretVar(name), true, name);
  const env = { PATH: '/bin', BATTUTA_SECRETS_KEY_OLD: old };
  for (const e of [childEnv(env, '0.0.0'), agentEnv(env), withoutSecrets(env)]) assert.ok(!JSON.stringify(e).includes(old));
});

test('rotation: with the new key and the old one in _OLD, every key still reads and ends up sealed with the new one', async () => {
  const s = await setup();
  const a = newKey();
  const b = newKey();
  try {
    const before = s.make({ BATTUTA_SECRETS_KEY: a });
    await before.set('provider.a', KEY);
    await before.set('provider.b', OTHER);
    const rotating = s.make({ BATTUTA_SECRETS_KEY: b, BATTUTA_SECRETS_KEY_OLD: a });
    // At start, everything of this person passes to the new key.
    assert.deepEqual(await rotating.reseal?.(), { resealed: 2, unreadable: 0 });
    const after = s.make({ BATTUTA_SECRETS_KEY: b });
    assert.equal(await after.get('provider.a'), KEY);
    assert.equal(await after.get('provider.b'), OTHER);
    // Again: nothing left to do.
    assert.deepEqual(await rotating.reseal?.(), { resealed: 0, unreadable: 0 });
  } finally { await s.cleanup(); }
});

test('rotation on read: an entry opened with the old key is sealed again with the new one at once', async () => {
  const s = await setup();
  const a = newKey();
  const b = newKey();
  try {
    await s.make({ BATTUTA_SECRETS_KEY: a }).set('provider.a', KEY);
    assert.equal(await s.make({ BATTUTA_SECRETS_KEY: b, BATTUTA_SECRETS_KEY_OLD: a }).get('provider.a'), KEY);
    assert.equal(await s.make({ BATTUTA_SECRETS_KEY: b }).get('provider.a'), KEY);
  } finally { await s.cleanup(); }
});

test('from the generated key to a variable: no _OLD needed, the generated one opens what it sealed', async () => {
  const s = await setup();
  const b = newKey();
  try {
    await s.make({}).set('provider.a', KEY);
    const moved = s.make({ BATTUTA_SECRETS_KEY: b });
    assert.equal(await moved.get('provider.a'), KEY);
    await moved.reseal?.();
    assert.equal(await s.make({ BATTUTA_SECRETS_KEY: b }).get('provider.a'), KEY);
  } finally { await s.cleanup(); }
});

test('from a variable back to a generated key: only _OLD set, a key is generated and everything passes to it', async () => {
  const s = await setup();
  const a = newKey();
  try {
    await s.make({ BATTUTA_SECRETS_KEY: a }).set('provider.a', KEY);
    const back = s.make({ BATTUTA_SECRETS_KEY_OLD: a });
    assert.deepEqual(await back.reseal?.(), { resealed: 1, unreadable: 0 });
    assert.equal(await s.make({}).get('provider.a'), KEY);
  } finally { await s.cleanup(); }
});

test('a malformed _OLD is ignored: the current key keeps working and nothing is lost', async () => {
  const s = await setup();
  const a = newKey();
  const b = newKey();
  try {
    await s.make({ BATTUTA_SECRETS_KEY: a }).set('provider.a', KEY);
    const bad = s.make({ BATTUTA_SECRETS_KEY: b, BATTUTA_SECRETS_KEY_OLD: 'not-a-key' });
    assert.equal(await bad.get('provider.a'), null);
    await bad.set('provider.b', OTHER);
    assert.equal(await bad.get('provider.b'), OTHER);
    assert.deepEqual(await bad.reseal?.(), { resealed: 0, unreadable: 1 });
    // The right old key later: the first entry is still there.
    assert.equal(await s.make({ BATTUTA_SECRETS_KEY: b, BATTUTA_SECRETS_KEY_OLD: a }).get('provider.a'), KEY);
  } finally { await s.cleanup(); }
});

/** A URL: a bare Windows path (`D:\…`) is not a module specifier the ESM loader takes. */
const SECRETS_TS = new URL('../src/system/secrets.ts', import.meta.url).href;

/** Another Battuta process of the same person, saving `count` keys as fast as it can. */
function otherProcess(server: string, person: string, prefix: string, count: number): Promise<void> {
  const code = `
    const { createSecrets } = await import(${JSON.stringify(SECRETS_TS)});
    const s = createSecrets({ home: ${JSON.stringify(server)}, dataHome: ${JSON.stringify(person)}, owner: 'local', env: { BATTUTA_CONTAINER: '1' }, platform: 'linux' });
    for (let i = 0; i < ${count}; i++) await s.set('provider.${prefix}' + i, 'sk-demo-not-a-key-${prefix}-' + i);
  `;
  return new Promise((resolve, reject) => execFile(process.execPath, ['--input-type=module', '-e', code], { timeout: 60_000 }, (err, _out, stderr) => (err ? reject(new Error(stderr || err.message)) : resolve())));
}

test('two processes of the same person saving at once never drop each other’s keys', async () => {
  const s = await setup();
  try {
    await Promise.all([otherProcess(s.server, s.person, 'a', 25), otherProcess(s.server, s.person, 'b', 25)]);
    const reader = s.make({});
    for (const p of ['a', 'b']) for (let i = 0; i < 25; i++) assert.equal(await reader.get(`provider.${p}${i}`), `sk-demo-not-a-key-${p}-${i}`, `${p}${i}`);
  } finally { await s.cleanup(); }
});

test('a lock left by a process that is gone is taken away; one still held makes the save fail, never write without it', async () => {
  const s = await setup();
  try {
    const lock = join(s.person, 'secrets.enc.json.lock');
    await writeFile(lock, JSON.stringify({ pid: 2 ** 22 + 12345, at: Date.now() }));
    await s.make({}).set('provider.a', KEY);
    assert.equal(await s.make({}).get('provider.a'), KEY);
    // Held by a live process (this one), just now: the save waits, then gives up.
    await writeFile(lock, JSON.stringify({ pid: process.pid, at: Date.now() }));
    const held = new SecretsFile({ serverHome: s.server, dataHome: s.person, owner: 'local', env: {}, lockWaitMs: 300 });
    await assert.rejects(held.set('provider.b', OTHER));
    assert.equal(await s.make({}).get('provider.b'), null);
    // An old lock, even of a live process, is taken away.
    await writeFile(lock, JSON.stringify({ pid: process.pid, at: Date.now() - 120_000 }));
    assert.equal(await held.set('provider.b', OTHER), true);
  } finally { await s.cleanup(); }
});

test('an empty generated key file: Estado answers at once, it does not wait for a writer', async () => {
  const s = await setup();
  try {
    await writeFile(join(s.server, MASTER), '');
    // Left by a cut a while ago (a fresh one may still be being written, and is waited for).
    const past = new Date(Date.now() - 120_000);
    await utimes(join(s.server, MASTER), past, past);
    const started = Date.now();
    assert.deepEqual(await s.make({}).check(), { ok: false, reason: 'bad-key-file' });
    assert.ok(Date.now() - started < 300, `took ${Date.now() - started} ms`);
    await assert.rejects(s.make({}).set('provider.a', KEY), (e: unknown) => e instanceof SecretError && e.code === 'unavailable');
  } finally { await s.cleanup(); }
});

/** One person: the server's folder is their data folder, as in a container of one; said explicitly. */
async function onePerson() {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home);
  const file = (env: Record<string, string | undefined>, extra: Partial<ConstructorParameters<typeof SecretsFile>[0]> = {}) =>
    new SecretsFile({ serverHome: home, dataHome: home, owner: 'local', env, onePerson: true, ...extra });
  const make = (env: Record<string, string | undefined>) => createSecrets({ home, owner: 'local', env: { BATTUTA_CONTAINER: '1', ...env }, platform: 'linux', onePerson: true });
  return { dir, home, cleanup, make, file };
}

test('one person moving to a variable: the generated key goes on the next start, once nothing needs it', async () => {
  const s = await onePerson();
  const b = newKey();
  try {
    await s.make({}).set('provider.a', KEY);
    await s.make({}).set('provider.b', OTHER);
    assert.ok((await readdir(s.home)).includes(MASTER));
    // The start that moves the keys keeps it: a process of the previous deploy may still write.
    assert.deepEqual(await s.make({ BATTUTA_SECRETS_KEY: b }).reseal?.(), { resealed: 2, unreadable: 0 });
    assert.ok((await readdir(s.home)).includes(MASTER));
    // The next start, with nothing left that needs it, removes it.
    assert.deepEqual(await s.make({ BATTUTA_SECRETS_KEY: b }).reseal?.(), { resealed: 0, unreadable: 0 });
    assert.ok(!(await readdir(s.home)).includes(MASTER), 'no longer beside the file');
    assert.ok(!(await readdir(s.home)).some((f) => f.includes('.removing')), 'nothing left aside');
    const after = s.make({ BATTUTA_SECRETS_KEY: b });
    assert.equal(await after.get('provider.a'), KEY);
    assert.equal(await after.get('provider.b'), OTHER);
    assert.deepEqual(await after.state?.(), { old: 0, unreadable: 0, total: 2 });
  } finally { await s.cleanup(); }
});

test('the generated key is never removed unless Battuta says it is the only person, whatever the folders', async () => {
  const { dir, cleanup } = await tempDir();
  const b = newKey();
  try {
    // A tenancy that gives one person the server's own folder: same folder, but not alone.
    const home = join(dir, 'home');
    await mkdir(home);
    const make = (env: Record<string, string>) => createSecrets({ home, owner: 'p1', env: { BATTUTA_CONTAINER: '1', ...env }, platform: 'linux' });
    await make({}).set('provider.a', KEY);
    await make({ BATTUTA_SECRETS_KEY: b }).reseal?.();
    await make({ BATTUTA_SECRETS_KEY: b }).reseal?.();
    assert.ok((await readdir(home)).includes(MASTER), 'others may still need it');
  } finally { await cleanup(); }
});

test('several people: the generated key stays even after one person moved to the variable', async () => {
  const s = await setup();
  const b = newKey();
  try {
    await s.make({}).set('provider.a', KEY);
    await s.make({ BATTUTA_SECRETS_KEY: b }).reseal?.();
    await s.make({ BATTUTA_SECRETS_KEY: b }).reseal?.();
    assert.ok((await readdir(s.server)).includes(MASTER), 'others may not have moved yet');
    assert.equal(await s.make({ BATTUTA_SECRETS_KEY: b }).get('provider.a'), KEY);
  } finally { await s.cleanup(); }
});

test('a cut right before the generated key is put aside: everything still reads, and the next start finishes', async () => {
  const s = await onePerson();
  const b = newKey();
  try {
    await s.make({}).set('provider.a', KEY);
    await s.make({ BATTUTA_SECRETS_KEY: b }).reseal?.();
    const cut = s.file({ BATTUTA_SECRETS_KEY: b }, { beforeRemoveKey: () => { throw new Error('power cut'); } });
    await assert.rejects(cut.reseal(), /power cut/);
    assert.ok((await readdir(s.home)).includes(MASTER), 'not removed');
    assert.equal(await s.make({ BATTUTA_SECRETS_KEY: b }).get('provider.a'), KEY);
    await s.make({ BATTUTA_SECRETS_KEY: b }).reseal?.();
    assert.ok(!(await readdir(s.home)).includes(MASTER));
    assert.equal(await s.make({ BATTUTA_SECRETS_KEY: b }).get('provider.a'), KEY);
  } finally { await s.cleanup(); }
});

test('an entry sealed with the generated key while it is being removed brings it back', async () => {
  const s = await onePerson();
  const b = newKey();
  try {
    await s.make({}).set('provider.a', KEY);
    // What a process of the previous deploy (no variable) holds: the file sealed with the generated key.
    const stale = await readFile(join(s.home, 'secrets.enc.json'), 'utf8');
    await s.make({ BATTUTA_SECRETS_KEY: b }).reseal?.();
    const removing = s.file({ BATTUTA_SECRETS_KEY: b }, {
      // It writes its copy back right then, without the lock (another container).
      beforeRemoveKey: () => writeFile(join(s.home, 'secrets.enc.json'), stale),
    });
    await removing.reseal();
    assert.ok((await readdir(s.home)).includes(MASTER), 'put back: an entry needs it');
    assert.equal(await s.make({ BATTUTA_SECRETS_KEY: b }).get('provider.a'), KEY);
  } finally { await s.cleanup(); }
});

test('a lock taken by a process of another container is never taken away for its pid, only for its age', async () => {
  const s = await setup();
  try {
    const lock = join(s.person, 'secrets.enc.json.lock');
    // A pid that does not exist here, of another pid namespace, just now: it may be alive over there.
    await writeFile(lock, JSON.stringify({ pid: 2 ** 22 + 12345, ns: 'other-host|pid:[4026532999]', at: Date.now(), token: 'theirs' }));
    const here = new SecretsFile({ serverHome: s.server, dataHome: s.person, owner: 'local', env: {}, lockWaitMs: 300, namespace: 'this-host|pid:[4026531836]' });
    await assert.rejects(here.set('provider.a', KEY), /held/);
    assert.equal(await readFile(lock, 'utf8').then((t) => t.includes('"theirs"')), true, 'still theirs');
    // Old enough: taken away.
    await writeFile(lock, JSON.stringify({ pid: 2 ** 22 + 12345, ns: 'other-host|pid:[4026532999]', at: Date.now() - 120_000, token: 'theirs' }));
    assert.equal(await here.set('provider.a', KEY), true);
  } finally { await s.cleanup(); }
});

test('a stale lock that cannot be taken away makes a save fail in time, never spin', { skip: process.platform === 'win32' || process.getuid?.() === 0 ? 'needs a folder this user cannot write' : false }, async () => {
  const s = await setup();
  try {
    await s.make({}).set('provider.a', KEY);
    await writeFile(join(s.person, 'secrets.enc.json.lock'), JSON.stringify({ pid: 2 ** 22 + 12345, at: Date.now() - 120_000, token: 'gone' }));
    await chmod(s.person, 0o500);
    try {
      const started = Date.now();
      const f = new SecretsFile({ serverHome: s.server, dataHome: s.person, owner: 'local', env: {}, lockWaitMs: 300 });
      await assert.rejects(f.set('provider.b', OTHER));
      assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
    } finally { await chmod(s.person, 0o700); }
  } finally { await s.cleanup(); }
});

test('a holder whose lock was taken from it never writes', async () => {
  const s = await setup();
  try {
    await s.make({}).set('provider.a', KEY);
    const before = await readFile(join(s.person, 'secrets.enc.json'), 'utf8');
    const lock = join(s.person, 'secrets.enc.json.lock');
    const slow = new SecretsFile({ serverHome: s.server, dataHome: s.person, owner: 'local', env: {}, beforeRemoveKey: () => {} });
    // Paused inside its lock long enough for another process to take it: simulated by replacing it.
    const real = slow as unknown as { current: () => Promise<unknown> };
    const current = real.current.bind(slow);
    real.current = async () => { const d = await current(); await writeFile(lock, JSON.stringify({ pid: process.pid, at: Date.now(), token: 'someone-else' })); return d; };
    await assert.rejects(slow.set('provider.b', OTHER), /lost/);
    assert.equal(await readFile(join(s.person, 'secrets.enc.json'), 'utf8'), before);
  } finally { await s.cleanup(); }
});

const SECRETS_FILE_TS = new URL('../src/system/secrets-file.ts', import.meta.url).href;

/** Where a rotation is cut: inside its lock before writing, half way through the write, written but the lock not yet released. */
const CUTS = ['holding the lock', 'writing the file', 'written, lock not released'] as const;

/**
 * Another process rotating the keys, stopped for good at `cut`: it says so on its output and waits
 * there, so it is killed at that point and never ends on its own before. Resolves with the process
 * once it is there; its exit is listened to from the start, and a process that ends or cannot start
 * first rejects (never a wait for an exit that already happened).
 */
function rotationStoppedAt(server: string, person: string, b: string, a: string, cut: typeof CUTS[number]): Promise<{ kill: () => Promise<void> }> {
  const code = `
    const { SecretsFile } = await import(${JSON.stringify(SECRETS_FILE_TS)});
    const { createSecrets } = await import(${JSON.stringify(SECRETS_TS)});
    const { open } = await import('node:fs/promises');
    const cut = ${JSON.stringify(cut)};
    const stop = () => { process.stdout.write('stopped: ' + cut + '\\n'); return new Promise(() => setInterval(() => {}, 60_000)); };
    if (cut === 'holding the lock') SecretsFile.prototype.write = stop;
    if (cut === 'writing the file') {
      const h = await open(process.execPath, 'r');
      Object.getPrototypeOf(h).sync = stop;
      await h.close();
    }
    if (cut === 'written, lock not released') SecretsFile.prototype.release = stop;
    const s = createSecrets({ home: ${JSON.stringify(server)}, dataHome: ${JSON.stringify(person)}, owner: 'local', env: { BATTUTA_CONTAINER: '1', BATTUTA_SECRETS_KEY: ${JSON.stringify(b)}, BATTUTA_SECRETS_KEY_OLD: ${JSON.stringify(a)} }, platform: 'linux' });
    await s.reseal();
  `;
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, ['--input-type=module', '-e', code]);
    let out = '';
    let err = '';
    const exited = new Promise<void>((done) => child.on('exit', () => done()));
    child.on('error', reject);
    child.on('exit', (status, signal) => reject(new Error(`the rotation ended before «${cut}» (${status ?? signal}): ${err}`)));
    child.stderr?.on('data', (d) => { err += d; });
    child.stdout?.on('data', (d) => {
      out += d;
      if (out.includes(`stopped: ${cut}\n`)) resolve({ kill: async () => { child.kill('SIGKILL'); await exited; } });
    });
  });
}

test('a rotation killed half way: every key still reads with _OLD, and the next start finishes it', async () => {
  const s = await setup();
  const a = newKey();
  const b = newKey();
  try {
    const before = s.make({ BATTUTA_SECRETS_KEY: a });
    for (let i = 0; i < 150; i++) await before.set(`provider.p${i}`, `${KEY}${i}`);
    const lock = join(s.person, 'secrets.enc.json.lock');
    for (const cut of CUTS) {
      const rotation = await rotationStoppedAt(s.server, s.person, b, a, cut);
      // Killed there: its lock stays behind, held by a process that is gone.
      assert.equal(await readFile(lock, 'utf8').then(() => true, () => false), true, `a lock left at «${cut}»`);
      await rotation.kill();
      const rotating = s.make({ BATTUTA_SECRETS_KEY: b, BATTUTA_SECRETS_KEY_OLD: a });
      for (let i = 0; i < 150; i += 7) assert.equal(await rotating.get(`provider.p${i}`), `${KEY}${i}`, `killed at «${cut}»`);
    }
    await s.make({ BATTUTA_SECRETS_KEY: b, BATTUTA_SECRETS_KEY_OLD: a }).reseal?.();
    const done = s.make({ BATTUTA_SECRETS_KEY: b });
    for (let i = 0; i < 150; i++) assert.equal(await done.get(`provider.p${i}`), `${KEY}${i}`);
  } finally { await s.cleanup(); }
});

test('sealing again on a read that cannot write: the key is still given, and the old entry is left as it was', { skip: process.platform === 'win32' || process.getuid?.() === 0 ? 'needs a folder this user cannot write' : false }, async () => {
  const s = await setup();
  const a = newKey();
  const b = newKey();
  try {
    await s.make({ BATTUTA_SECRETS_KEY: a }).set('provider.a', KEY);
    const before = await readFile(join(s.person, 'secrets.enc.json'), 'utf8');
    await chmod(s.person, 0o500);
    try {
      assert.equal(await s.make({ BATTUTA_SECRETS_KEY: b, BATTUTA_SECRETS_KEY_OLD: a }).get('provider.a'), KEY);
    } finally { await chmod(s.person, 0o700); }
    assert.equal(await readFile(join(s.person, 'secrets.enc.json'), 'utf8'), before);
    assert.equal(await s.make({ BATTUTA_SECRETS_KEY: a }).get('provider.a'), KEY, 'the previous key still opens it');
  } finally { await s.cleanup(); }
});

test('the update helper, which imports nothing, takes out the same keys as everything else', async () => {
  const text = await readFile(fileURLToPath(new URL('../src/system/update-helper.ts', import.meta.url)), 'utf8');
  const list = /HELPER_CREDENTIAL_VARS = \[([\s\S]*?)\]/.exec(text)?.[1] ?? '';
  const names = [...list.matchAll(/'([A-Z0-9_]+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(names, [...CREDENTIAL_VARS].sort());
});

test('a generated key left aside by a cut while it was being removed is put back, and every key reads', async () => {
  const s = await onePerson();
  try {
    await s.make({}).set('provider.a', KEY);
    const { rename } = await import('node:fs/promises');
    await rename(join(s.home, MASTER), join(s.home, `.${MASTER}.0a1b2c.removing`));
    assert.equal(await s.make({}).get('provider.a'), KEY);
    assert.ok((await readdir(s.home)).includes(MASTER));
    assert.ok(!(await readdir(s.home)).some((f) => f.endsWith('.removing')));
  } finally { await s.cleanup(); }
});

test('Estado reads the person’s own file; with several people it never says _OLD can be removed', async () => {
  const s = await setup();
  const a = newKey();
  const b = newKey();
  try {
    await s.make({ BATTUTA_SECRETS_KEY: a }).set('provider.a', KEY);
    const env = { BATTUTA_CONTAINER: '1', BATTUTA_SECRETS_KEY: b, BATTUTA_SECRETS_KEY_OLD: a };
    await s.make(env).reseal?.();
    assert.equal((await secretsCheck(s.make(env), env, { onePerson: true })).detail, 'file-old-done');
    assert.equal((await secretsCheck(s.make(env), env, { onePerson: false })).detail, 'file-variable');
    // Without the previous key, the person's own entry counts as unreadable.
    await s.make({ BATTUTA_SECRETS_KEY: a }).set('provider.c', OTHER);
    const now = { BATTUTA_CONTAINER: '1', BATTUTA_SECRETS_KEY: b };
    const c = await secretsCheck(s.make(now), now, { onePerson: false });
    assert.deepEqual([c.detail, c.version], ['file-unreadable', '1']);
  } finally { await s.cleanup(); }
});
