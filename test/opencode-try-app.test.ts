import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { access, chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { CLAUDE_MIN } from '../src/system/claude-cli.ts';
import type { Secrets } from '../src/system/secrets.ts';
import type { BinaryRelease } from '../src/system/assistant-binary.ts';
import { zipOf } from './archive-fixtures.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * «Probar sin cuenta ni clave», the whole Battuta: OpenCode and its free models turned on in one
 * step, from the first start or later (after «Ahora no»), with the free models on only once the program
 * is there and checked. Claude Code not ready (a CLI that says it is logged out); a made-up release
 * served by a fake network.
 */
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const exe = Buffer.from('#!/bin/sh\necho opencode 9.9.9\n'.repeat(100));
const zip = zipOf([{ name: 'opencode', data: exe }]);
const release: BinaryRelease = {
  id: 'opencode', version: '9.9.9', base: 'https://github.com/example/opencode/releases/download/v9.9.9',
  assets: { 'test-os': { file: 'opencode-test.zip', size: zip.length, sha256: sha(zip), member: 'opencode', binarySize: exe.length, binarySha256: sha(exe) } },
};
const secrets: Secrets = { kind: 'env', get: async () => null, set: async () => {}, delete: async () => {}, check: async () => ({ ok: true }) };

const authJson = (loggedIn: boolean) => JSON.stringify({ loggedIn, authMethod: loggedIn ? 'oauth_token' : 'none', apiProvider: 'firstParty' });

/** A fake Claude Code: a shell script, or a `.cmd` on Windows, where Battuta runs it with a shell. Labels, not `if (...)` blocks: a parenthesis inside `echo` would close the block. */
const cli = (loggedIn: boolean) => process.platform === 'win32'
  ? `@echo off\r\nif "%1"=="--version" goto version\r\nif "%1"=="auth" goto auth\r\nexit /b 1\r\n:version\r\necho ${CLAUDE_MIN} (Claude Code)\r\nexit /b 0\r\n:auth\r\necho ${authJson(loggedIn)}\r\nexit /b ${loggedIn ? 0 : 1}\r\n`
  : `#!/bin/sh
if [ "$1" = "--version" ]; then printf '%s\\n' "${CLAUDE_MIN} (Claude Code)"; exit 0; fi
if [ "$1" = "auth" ]; then printf '%s\\n' '${authJson(loggedIn)}'; exit ${loggedIn ? 0 : 1}; fi
exit 1
`;

type Net = { mode: 'ok' | 'fail' | 'hang'; asked: number };
function network(net: Net) {
  return async (_url: string, init?: RequestInit): Promise<Response> => {
    net.asked++;
    if (net.mode === 'fail') return new Response('no', { status: 500 });
    if (net.mode === 'hang') await new Promise((_, j) => { if (init?.signal?.aborted) j(new Error('aborted')); init?.signal?.addEventListener('abort', () => j(new Error('aborted'))); });
    return new Response(new Uint8Array(zip), { status: 200, headers: { 'content-length': String(zip.length) } });
  };
}

type State = { prepare: boolean; ready?: string[]; startup?: { block: boolean }; opencode?: { on: boolean; freeModels?: boolean; canTry?: boolean } };
type Settings = { opencode: { on: boolean }; program: { state: string; reason?: string; received?: number; total?: number } | null; freeModels: { on: boolean } };

async function start(o: { dir?: string; home?: string; env?: Record<string, string>; net?: Net; loggedIn?: boolean } = {}) {
  const own = o.dir ? null : await tempDir();
  const dir = o.dir ?? own!.dir;
  const home = o.home ?? join(dir, 'home');
  await mkdir(home, { recursive: true });
  const claude = join(dir, process.platform === 'win32' ? 'claude.cmd' : 'claude');
  await writeFile(claude, cli(o.loggedIn ?? false));
  await chmod(claude, 0o755);
  const net = o.net ?? { mode: 'ok', asked: 0 };
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude-config'), BATTUTA_CLAUDE_PATH: claude, PATH: process.env.PATH, LANG: 'en', ...o.env },
    port: 0, webRoot: dir, engine: new FakeEngine(), secrets,
    opencodeDownload: { release, platform: 'test-os', fetch: network(net) },
  });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const get = async <T>(p: string) => (await fetch(`${base}${p}`, { headers: h })).json() as Promise<T>;
  const post = (p: string, b: unknown) => fetch(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(b) });
  return {
    dir, home, net, get, post,
    tryIt: () => post('/api/assistants/opencode/try', {}),
    view: () => get<Settings>('/api/settings/opencode'),
    state: () => get<State>('/api/state'),
    kept: async () => JSON.parse(await readFile(join(home, 'assistant-settings.json'), 'utf8')) as { opencode: { on?: boolean; freeModels?: boolean } },
    stop: async () => { await app.close(); await own?.cleanup(); },
  };
}

test('Claude Code ready: nothing new, no file written, Claude Code the only one ready', async () => {
  const s = await start({ loggedIn: true });
  try {
    await until(async () => ((await s.state()).ready ?? []).length > 0, 'the start-up checks');
    const st = await s.state();
    assert.equal(st.prepare, false);
    assert.deepEqual(st.ready, ['claude-code']);
    await assert.rejects(access(join(s.home, 'assistant-settings.json')), 'no setting written on update');
  } finally { await s.stop(); }
});

test('whoever already uses Claude Code updates: the settings written before are the same after, and nothing is asked', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    await mkdir(home, { recursive: true });
    const before = JSON.stringify({ version: 1, language: 'es', modules: { start: 'development' }, firstTime: 'done', prepare: 'done' }, null, 2);
    await writeFile(join(home, 'settings.json'), before);
    const s = await start({ dir, home, loggedIn: true });
    try {
      // Which assistants are ready is known once the start-up checks ran: waited for, not read at once.
      await until(async () => ((await s.state()).ready ?? []).length > 0, 'the start-up checks');
      const st = await s.state();
      assert.equal(st.prepare, false);
      assert.deepEqual(st.ready, ['claude-code']);
      const created = (await (await s.post('/api/sessions', { cwd: dir, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
      const view = await s.get<{ summary: { assistant: string } }>(`/api/sessions/${created.id}`);
      assert.equal(view.summary.assistant, 'claude-code', 'a session without an assistant named is still Claude Code\'s');
    } finally { await s.stop(); }
    const after = JSON.parse(await readFile(join(home, 'settings.json'), 'utf8')) as Record<string, unknown>;
    const was = JSON.parse(before) as Record<string, unknown>;
    for (const k of Object.keys(was)) assert.deepEqual(after[k], was[k], k);
    assert.equal(after.prepare, 'done');
    await assert.rejects(access(join(home, 'assistant-settings.json')), 'no assistant setting written');
  } finally { await cleanup(); }
});

test('only OpenCode ready: a session asked for without an assistant is OpenCode\'s', async () => {
  const s = await start();
  try {
    await s.tryIt();
    await until(async () => (await s.state()).ready?.includes('opencode') === true, 'OpenCode ready');
    const r = await s.post('/api/sessions', { cwd: s.dir, text: 'hola', permissionMode: 'default' });
    assert.equal(r.status, 201);
    const { id } = (await r.json()) as { id: string };
    assert.equal((await s.get<{ summary: { assistant: string } }>(`/api/sessions/${id}`)).summary.assistant, 'opencode');
  } finally { await s.stop(); }
});

test('the first start: trying turns OpenCode and its free models on together, and the start-up is answered', async () => {
  const s = await start();
  try {
    const before = await s.state();
    assert.equal(before.prepare, true);
    assert.deepEqual(before.ready, []);
    assert.equal(before.opencode?.canTry, true);
    const r = await s.tryIt();
    assert.equal(r.status, 202, 'downloading: the page follows its program');
    await until(async () => (await s.state()).opencode?.freeModels === true, 'both on once checked');
    const after = await s.state();
    assert.equal(after.opencode?.on, true);
    assert.deepEqual(after.ready, ['opencode']);
    assert.equal(after.prepare, false, 'answered: an assistant is ready');
    assert.equal(after.startup?.block, true, 'Claude Code\'s own view stays as it is');
    assert.deepEqual((await s.kept()).opencode, { on: true, freeModels: true });
    assert.equal(s.net.asked, 1);
  } finally { await s.stop(); }
});

test('the free models are never on before the program is there', async () => {
  const net: Net = { mode: 'hang', asked: 0 };
  const s = await start({ net });
  try {
    await s.tryIt();
    await until(async () => (await s.view()).program?.state === 'downloading', 'downloading');
    const v = await s.view();
    // The page's bar: the bytes received of the archive's total, from the moment it is asked for.
    await until(async () => (await s.view()).program?.total === zip.length, 'the total in the program view');
    assert.equal((await s.view()).program?.received, 0);
    assert.equal(v.opencode.on, false);
    assert.equal(v.freeModels.on, false);
    assert.equal((await s.state()).prepare, true, 'still waiting');
    await s.post('/api/settings/opencode', { on: false });
  } finally { await s.stop(); }
});

test('a download that fails leaves both off and says why; trying again works', async () => {
  const net: Net = { mode: 'fail', asked: 0 };
  const s = await start({ net });
  try {
    await s.tryIt();
    await until(async () => (await s.view()).program?.state === 'failed', 'failed');
    const v = await s.view();
    assert.equal(v.program?.reason, 'network');
    assert.equal(v.opencode.on, false);
    assert.equal(v.freeModels.on, false);
    assert.equal((await s.state()).prepare, true);
    net.mode = 'ok';
    await s.tryIt();
    await until(async () => (await s.state()).opencode?.freeModels === true, 'on after trying again');
  } finally { await s.stop(); }
});

test('stopped while it downloads (OpenCode turned off): the free models stay off', async () => {
  const net: Net = { mode: 'hang', asked: 0 };
  const s = await start({ net });
  try {
    await s.tryIt();
    await until(async () => (await s.view()).program?.state === 'downloading', 'downloading');
    await s.post('/api/settings/opencode', { on: false });
    await until(async () => (await s.view()).program?.state === 'absent', 'stopped');
    const v = await s.view();
    assert.equal(v.opencode.on, false);
    assert.equal(v.freeModels.on, false);
  } finally { await s.stop(); }
});

test('after «Ahora no»: the same way in, from anywhere, without the first-start screen', async () => {
  const s = await start();
  try {
    await s.post('/api/prepare', { action: 'skipped' });
    const skipped = await s.state();
    assert.equal(skipped.prepare, false);
    assert.deepEqual(skipped.ready, [], 'nothing ready: «Nueva sesión» shows the two ways');
    assert.equal(skipped.opencode?.canTry, true, 'offered after «Ahora no» too');
    assert.equal((await s.tryIt()).status, 202);
    await until(async () => (await s.state()).ready?.includes('opencode') === true, 'OpenCode ready');
    assert.equal((await s.state()).prepare, false);
  } finally { await s.stop(); }
});

test('the program already there: trying is immediate (200), nothing downloaded again', async () => {
  const s = await start();
  try {
    await s.post('/api/settings/opencode', { on: true });
    await until(async () => (await s.view()).opencode.on, 'on');
    await s.post('/api/settings/opencode', { on: false });
    const r = await s.tryIt();
    assert.equal(r.status, 200);
    assert.equal((await s.state()).opencode?.freeModels, true);
    assert.deepEqual((await s.state()).ready, ['opencode']);
    assert.equal(s.net.asked, 1);
  } finally { await s.stop(); }
});

test('kept across a restart: OpenCode still ready, the start-up still answered', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    const s = await start({ dir, home });
    try {
      await s.tryIt();
      await until(async () => (await s.state()).opencode?.freeModels === true, 'on');
    } finally { await s.stop(); }
    const again = await start({ dir, home });
    try {
      const st = await again.state();
      assert.deepEqual(st.ready, ['opencode']);
      assert.equal(st.prepare, false);
    } finally { await again.stop(); }
  } finally { await cleanup(); }
});

test('a machine that turns the free models off: not offered, and refused', async () => {
  const s = await start({ env: { OPENCODE_DISABLE_FREE_MODELS: '1' } });
  try {
    assert.equal((await s.state()).opencode?.canTry, false);
    const r = await s.tryIt();
    assert.equal(r.status, 403);
    assert.deepEqual(await r.json(), { error: 'free-models-not-allowed' });
    assert.equal(s.net.asked, 0, 'nothing downloaded');
  } finally { await s.stop(); }
});

/** Several people through an extension, on no public address: a server. */
async function teamEnv(dir: string) {
  const file = join(dir, 'extension.mjs');
  await writeFile(file, `export async function createExtension(ctx) {
  const me = { id: 'p1', name: 'Ana' };
  return {
    tenancy: { identity: { current: () => me }, data: { forPrincipal: () => ctx.env.EXT_HOME }, launcher: { launch: async () => ({ code: 0 }) }, audit: { record: async () => {} } },
    auth: { people: async () => ({ id: 'p1', name: 'Ana' }), onePersonSignIn: true },
  };
}
`);
  return { BATTUTA_EXTENSION: file, EXT_HOME: join(dir, 'people', 'p1') };
}

test('on a server: offered only when whoever runs it allows both OpenCode and its free models', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const team = await teamEnv(dir);
    const home = join(dir, 'server');
    const cases: [Record<string, string>, number, string | null][] = [
      [{}, 403, 'opencode-not-allowed'],
      [{ BATTUTA_OPENCODE_FREE_MODELS: 'allow' }, 403, 'opencode-not-allowed'],
      [{ BATTUTA_OPENCODE: 'allow' }, 403, 'free-models-not-allowed'],
      [{ BATTUTA_OPENCODE: 'allow', BATTUTA_OPENCODE_FREE_MODELS: 'allow' }, 202, null],
    ];
    for (const [vars, status, error] of cases) {
      const s = await start({ dir, home, env: { ...team, ...vars } });
      try {
        const label = JSON.stringify(vars);
        assert.equal((await s.state()).opencode?.canTry, status !== 403, label);
        const r = await s.tryIt();
        assert.equal(r.status, status, label);
        if (error) assert.deepEqual(await r.json(), { error }, label);
        else await until(async () => (await s.state()).opencode?.freeModels === true, 'on, for this person');
      } finally { await s.stop(); }
    }
    assert.deepEqual(JSON.parse(await readFile(join(team.EXT_HOME, 'assistant-settings.json'), 'utf8')).opencode, { on: true, freeModels: true }, 'in the person\'s own folder');
    // Another person on the same server: one person's «probar» turns nothing on for them.
    const other = await start({ dir, home, env: { ...team, EXT_HOME: join(dir, 'people', 'p2'), BATTUTA_OPENCODE: 'allow', BATTUTA_OPENCODE_FREE_MODELS: 'allow' } });
    try {
      const st = await other.state();
      assert.equal(st.opencode?.on, false, 'not on for the other person');
      assert.equal(st.opencode?.freeModels, false);
      assert.equal(st.opencode?.canTry, true, 'theirs to try');
      assert.deepEqual(st.ready, []);
      assert.equal((await other.tryIt()).status, 200, 'the program is the server\'s: nothing downloaded again');
      assert.equal((await other.state()).opencode?.freeModels, true);
    } finally { await other.stop(); }
  } finally { await cleanup(); }
});

test('Claude Code set up but blocked for a while (a key that does not answer): sessions without an assistant stay Claude Code\'s', async () => {
  const s = await start();
  try {
    await s.tryIt();
    await until(async () => (await s.state()).ready?.includes('opencode') === true, 'OpenCode ready');
    // The key way in, with a key the store does not keep: Claude Code is chosen, and blocked.
    assert.equal((await s.post('/api/claude-auth', { mode: 'key', key: 'sk-ant-made-up' })).status, 200);
    const st = await s.state() as State & { startup?: { code: string } };
    assert.equal(st.startup?.code, 'claude-key');
    assert.deepEqual(st.ready, ['claude-code', 'opencode'], 'still the person\'s assistant, first');
    const r = await s.post('/api/sessions', { cwd: s.dir, text: 'hola', permissionMode: 'default' });
    const { id } = (await r.json()) as { id: string };
    assert.equal((await s.get<{ summary: { assistant: string } }>(`/api/sessions/${id}`)).summary.assistant, 'claude-code', 'never sent to OpenCode by a passing block');
  } finally { await s.stop(); }
});

test('OpenCode on but its program gone (a new pinned version): not ready, and trying downloads it again', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    const first = await start({ dir, home });
    try {
      await first.tryIt();
      await until(async () => (await first.state()).ready?.includes('opencode') === true, 'ready');
    } finally { await first.stop(); }
    const { rm } = await import('node:fs/promises');
    await rm(join(home, 'assistants', 'opencode', '9.9.9'), { recursive: true, force: true });
    const net: Net = { mode: 'ok', asked: 0 };
    const again = await start({ dir, home, net });
    try {
      await until(async () => (await again.view()).program?.state === 'absent', 'looked at');
      assert.deepEqual((await again.state()).ready, [], 'on, but nothing to run');
      assert.equal((await again.tryIt()).status, 202, 'downloaded first');
      await until(async () => (await again.state()).ready?.includes('opencode') === true, 'ready again');
      assert.equal(net.asked, 1);
    } finally { await again.stop(); }
  } finally { await cleanup(); }
});
