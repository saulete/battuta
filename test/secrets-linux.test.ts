import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createSecrets, SecretError, type RunOutcome, type Runner } from '../src/system/secrets.ts';
import { tempDir } from './helpers.ts';

const KEY = 'sk-or-v1-demo-not-a-key-5c7e';
const BUS = { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' };

/** A stand-in for secret-tool: the probe's answer, then a working store kept in memory. */
function fakeTool(probe: RunOutcome) {
  const kept = new Map<string, string>();
  const calls: { args: string[]; input?: string }[] = [];
  let answer = probe;
  const run: Runner = async (_file, args, input) => {
    calls.push({ args, ...(input !== undefined ? { input } : {}) });
    const account = args[args.indexOf('account') + 1] ?? '';
    if (args[0] === 'lookup' && account === 'battuta.probe') return answer;
    if (args[0] === 'store') { kept.set(account, input ?? ''); return { code: 0, stdout: '' }; }
    if (args[0] === 'lookup') return kept.has(account) ? { code: 0, stdout: `${kept.get(account)}\n` } : { code: 1, stdout: '', stderr: '' };
    if (args[0] === 'clear') { kept.delete(account); return { code: 0, stdout: '' }; }
    return { code: 0, stdout: '' };
  };
  return { run, kept, calls, answerNext: (r: RunOutcome) => { answer = r; } };
}

async function linux(env: Record<string, string>, tool: ReturnType<typeof fakeTool>) {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'home'));
  const make = () => createSecrets({ platform: 'linux', env, home: join(dir, 'home'), run: tool.run });
  return { dir, home: join(dir, 'home'), cleanup, make, secrets: make() };
}

const fileOf = async (home: string) => (await readdir(home)).includes('secrets.enc.json');

test('Linux without secret-tool: the encrypted file, which works', async () => {
  const s = await linux(BUS, fakeTool({ code: null, stdout: '', error: 'ENOENT' }));
  try {
    await s.secrets.set('provider.openrouter', KEY);
    assert.equal(s.secrets.kind, 'file');
    assert.equal(await s.make().get('provider.openrouter'), KEY);
    assert.ok(await fileOf(s.home));
    assert.deepEqual(await s.secrets.check(), { ok: true, reason: 'no-secret-service' });
  } finally { await s.cleanup(); }
});

test('Linux without a session bus: the encrypted file, and secret-tool is never asked', async () => {
  const tool = fakeTool({ code: 0, stdout: '' });
  const s = await linux({}, tool);
  try {
    await s.secrets.set('provider.openrouter', KEY);
    assert.equal(s.secrets.kind, 'file');
    assert.equal(tool.calls.length, 0);
    assert.equal(await s.make().get('provider.openrouter'), KEY);
  } finally { await s.cleanup(); }
});

test('Linux with a locked keychain: a save says «locked», never goes to the file, and it is asked again next time', async () => {
  const tool = fakeTool({ code: 1, stdout: '', stderr: 'secret-tool: Cannot get secret of a locked object' });
  const s = await linux(BUS, tool);
  try {
    await assert.rejects(s.secrets.set('provider.openrouter', KEY), (e: unknown) => e instanceof SecretError && e.code === 'locked');
    assert.equal(s.secrets.kind, 'libsecret');
    assert.equal(await fileOf(s.home), false, 'nothing written to the file');
    assert.deepEqual(await s.secrets.check(), { ok: false, reason: 'locked' });
    // Unlocked now: the next save asks again and goes to the keychain.
    tool.answerNext({ code: 1, stdout: '', stderr: '' });
    await s.secrets.set('provider.openrouter', KEY);
    assert.equal(tool.kept.get('provider.openrouter'), KEY);
    assert.equal(await fileOf(s.home), false);
  } finally { await s.cleanup(); }
});

test('Linux with a keychain that does not answer in time: the same as locked, never the file', async () => {
  const s = await linux(BUS, fakeTool({ code: null, stdout: '', timedOut: true }));
  try {
    await assert.rejects(s.secrets.set('provider.openrouter', KEY), (e: unknown) => e instanceof SecretError && e.code === 'locked');
    assert.equal(await fileOf(s.home), false);
  } finally { await s.cleanup(); }
});

test('Linux with a working keychain: saves there, through stdin; reads from it; deletes from both', async () => {
  const tool = fakeTool({ code: 1, stdout: '', stderr: '' });
  const s = await linux(BUS, tool);
  try {
    await s.secrets.set('provider.openrouter', KEY);
    assert.equal(s.secrets.kind, 'libsecret');
    const store = tool.calls.find((c) => c.args[0] === 'store')!;
    assert.equal(store.input, KEY);
    assert.ok(!store.args.includes(KEY), 'never in a process argument');
    assert.equal(await fileOf(s.home), false);
    assert.equal(await s.make().get('provider.openrouter'), KEY);
    await s.secrets.delete('provider.openrouter');
    assert.equal(tool.kept.has('provider.openrouter'), false);
  } finally { await s.cleanup(); }
});

test('Linux where the service has no collection to keep keys in: the encrypted file', async () => {
  const s = await linux(BUS, fakeTool({ code: 1, stdout: '', stderr: 'secret-tool: No such secret collection at path: /org/freedesktop/secrets/aliases/default' }));
  try {
    await s.secrets.set('provider.openrouter', KEY);
    assert.equal(s.secrets.kind, 'file');
    assert.equal(await s.make().get('provider.openrouter'), KEY);
  } finally { await s.cleanup(); }
});

test('Linux that gains its keychain later: a key saved in the file still reads, and saving it again moves it', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    await mkdir(home);
    const tool = fakeTool({ code: 1, stdout: '', stderr: '' });
    const headless = createSecrets({ platform: 'linux', env: {}, home, run: tool.run });
    await headless.set('provider.openrouter', KEY);
    const desktop = createSecrets({ platform: 'linux', env: BUS, home, run: tool.run });
    assert.equal(await desktop.get('provider.openrouter'), KEY, 'from the file');
    await desktop.set('provider.openrouter', KEY);
    assert.equal(tool.kept.get('provider.openrouter'), KEY);
    // The file no longer has it: no stale copy shadows a key changed later in the keychain.
    tool.kept.set('provider.openrouter', `${KEY}-new`);
    assert.equal(await desktop.get('provider.openrouter'), `${KEY}-new`);
  } finally { await cleanup(); }
});

test('Linux: secret-tool that could not start for another reason (too many files) is not «no service»: nothing to the file', async () => {
  const s = await linux(BUS, fakeTool({ code: null, stdout: '', error: 'EMFILE' }));
  try {
    await assert.rejects(s.secrets.set('provider.openrouter', KEY), (e: unknown) => e instanceof SecretError && e.code === 'locked');
    assert.equal(await fileOf(s.home), false);
  } finally { await s.cleanup(); }
});

test('Linux: without the bus variable, the bus where systemd puts it still counts', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const runtime = join(dir, 'run');
    await mkdir(runtime);
    await writeFile(join(runtime, 'bus'), '');
    const home = join(dir, 'home');
    await mkdir(home);
    const tool = fakeTool({ code: 1, stdout: '', stderr: '' });
    const s = createSecrets({ platform: 'linux', env: { XDG_RUNTIME_DIR: runtime }, home, run: tool.run });
    await s.set('provider.openrouter', KEY);
    assert.equal(tool.kept.get('provider.openrouter'), KEY, 'the keychain, not the file');
    assert.equal(await fileOf(home), false);
  } finally { await cleanup(); }
});

test('Linux: a bus with no Secret Service behind it (not activatable, no autolaunch) is the file', async () => {
  for (const stderr of ['secret-tool: The name org.freedesktop.secrets is not activatable', 'secret-tool: Cannot autolaunch D-Bus without X11 $DISPLAY']) {
    const s = await linux(BUS, fakeTool({ code: 1, stdout: '', stderr }));
    try {
      await s.secrets.set('provider.openrouter', KEY);
      assert.equal(s.secrets.kind, 'file', stderr);
    } finally { await s.cleanup(); }
  }
});

test('Linux: removing a key while the keychain is locked says so, so that it is not left behind unseen', async () => {
  const s = await linux(BUS, fakeTool({ code: 1, stdout: '', stderr: 'secret-tool: Cannot get secret of a locked object' }));
  try {
    await assert.rejects(s.secrets.delete('provider.openrouter'), (e: unknown) => e instanceof SecretError && e.code === 'locked');
  } finally { await s.cleanup(); }
});
