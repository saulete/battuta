import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { CLAUDE_MIN } from '../src/system/claude-cli.ts';
import { sourceUrl } from '../src/shared/source-url.ts';
import pkg from '../package.json' with { type: 'json' };
import { tempDir } from './helpers.ts';
import type { AppState, StartupView } from '../src/shared/api.ts';
import type { Secrets } from '../src/system/secrets.ts';
import type { Fetch } from '../src/core/providers/index.ts';
import { UNTIL_MS } from './until.ts';

/** A forced fake at the minimum is never «old»; one at 0.0.1 always is. */
const CLI_VERSION = CLAUDE_MIN;

/** The answer to `auth status --json`, as the fake CLI prints it. */
const authJson = (loggedIn: boolean) => JSON.stringify({ loggedIn, authMethod: loggedIn ? 'oauth_token' : 'none', apiProvider: 'firstParty', email: 'a@b.c', organization: 'Acme' });

/**
 * A fake Claude Code: a shell script on macOS and Linux, and a `.cmd` on Windows, where a CLI is
 * installed like that (npm) and Battuta runs it with a shell. Labels, not `if (...)` blocks: a
 * parenthesis inside `echo` would close the block.
 */
const script = (loggedIn: boolean) => process.platform === 'win32'
  ? `@echo off\r\nif "%1"=="--version" goto version\r\nif "%1"=="auth" goto auth\r\nexit /b 1\r\n:version\r\necho ${CLI_VERSION} (Claude Code)\r\nexit /b 0\r\n:auth\r\necho ${authJson(loggedIn)}\r\nexit /b ${loggedIn ? 0 : 1}\r\n`
  : `#!/bin/sh
if [ "$1" = "--version" ]; then printf '%s\\n' "${CLI_VERSION} (Claude Code)"; exit 0; fi
if [ "$1" = "auth" ]; then printf '%s\\n' '${authJson(loggedIn)}'; exit ${loggedIn ? 0 : 1}; fi
exit 1
`;

function memorySecrets(): Secrets {
  const values = new Map<string, string>();
  return {
    kind: 'keychain',
    async get(name) { return values.get(name) ?? null; },
    async set(name, value) { values.set(name, value); },
    async delete(name) { values.delete(name); },
    async check() { return { ok: true }; },
  };
}

async function open(base: string, opts: { loggedIn?: boolean; secrets?: Secrets; fetch?: Fetch; cli?: string; engine?: FakeEngine } = {}) {
  const user = join(base, 'user');
  const home = join(base, 'home');
  await mkdir(user, { recursive: true });
  await mkdir(home, { recursive: true });
  const claude = join(base, process.platform === 'win32' ? 'claude.cmd' : 'claude');
  await writeFile(claude, opts.cli ?? script(opts.loggedIn ?? true));
  await chmod(claude, 0o755);
  await writeFile(join(home, 'catalog.json'), JSON.stringify({ models: [], account: { email: 'a@b.c', organization: 'Acme', subscriptionType: 'max', apiKeySource: null, apiProvider: 'firstParty' } }));
  const app = await createApp({
    env: { HOME: user, BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(base, 'claude-config'), BATTUTA_CLAUDE_PATH: claude, PATH: process.env.PATH },
    port: 0, webRoot: base, engine: opts.engine ?? new FakeEngine(), ...(opts.secrets ? { secrets: opts.secrets } : {}), ...(opts.fetch ? { fetch: opts.fetch } : {}),
  });
  const url = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${url}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${url}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const get = (path: string) => fetch(`${url}${path}`, { headers: h });
  const post = (path: string, body: unknown) => fetch(`${url}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  return { app, get, post, home, claude, url, h };
}

/** One event stream read until `until` appears (test/server.test.ts has the same shape). */
async function readEvents(url: string, headers: Record<string, string>, until: string, trigger?: () => void | Promise<void>): Promise<string> {
  const ac = new AbortController();
  const res = await fetch(url, { headers, signal: ac.signal });
  assert.equal(res.headers.get('content-type'), 'text/event-stream');
  const reader = res.body!.getReader();
  await trigger?.();
  let text = '';
  const timer = setTimeout(() => ac.abort(), 3000);
  try {
    while (!text.includes(until)) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
  } finally { clearTimeout(timer); ac.abort(); }
  assert.ok(text.includes(until), `stream ended without ${until}: ${text}`);
  return text;
}

type Checks = { checks: { id: string; ok: boolean }[]; startup: StartupView };

test('the start-up view uses the chosen CLI, rechecks it, and never keeps its email or organization', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const c = await open(base);
  try {
    const state = (await (await c.get('/api/state')).json()) as AppState;
    assert.equal(state.startup?.code, 'ready-account');
    assert.equal(state.startup?.engine.source, 'forced');
    assert.equal(state.startup?.engine.version, CLI_VERSION);
    assert.equal(state.startup?.block, false);
    assert.equal(state.prepare, false, 'ready: the adaptive step is answered without showing it');
    // Ajustes › Acerca de links the source of the running version (AGPL §13), from package.json.
    assert.equal(state.source, sourceUrl((pkg as { repository?: unknown }).repository));
    assert.ok(state.source, 'a link');

    // A catalog from an earlier version is rewritten without the email, the organization or the plan.
    await new Promise((r) => setTimeout(r, 50));
    const saved = JSON.parse(await readFile(join(c.home, 'catalog.json'), 'utf8'));
    assert.deepEqual(saved.account, { apiKeySource: null, apiProvider: 'firstParty' });

    // The CLI says it is logged out: a recheck invalidates the live value and says why.
    await writeFile(c.claude, script(false));
    await chmod(c.claude, 0o755);
    const after = (await (await c.post('/api/checks', {})).json()) as Checks;
    assert.ok(Array.isArray(after.checks));
    assert.equal(after.checks.find((x) => x.id === 'claude')?.ok, true);
    assert.equal(after.startup.code, 'no-credentials');
    assert.equal(after.startup.block, true);
    assert.equal(after.startup.warnings.length, 0);
  } finally {
    await c.app.close();
    await cleanup();
  }
});


test('a blocked start-up keeps its step waiting; «Ahora no» answers it', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const c = await open(base, { loggedIn: false });
  try {
    const state = (await (await c.get('/api/state')).json()) as AppState;
    assert.equal(state.startup?.code, 'no-credentials');
    assert.equal(state.startup?.block, true);
    assert.equal(state.prepare, true);
    const r = (await (await c.post('/api/prepare', { action: 'skipped' })).json()) as { prepare: boolean };
    assert.equal(r.prepare, false);
    const after = (await (await c.get('/api/state')).json()) as AppState;
    assert.equal(after.prepare, false);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a recheck that unblocks the start-up answers the adaptive step in every tab', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const c = await open(base, { loggedIn: false });
  try {
    const state = (await (await c.get('/api/state')).json()) as AppState;
    assert.equal(state.prepare, true);
    const seen = await readEvents(`${c.url}/api/events`, c.h, '"prepare":false', async () => {
      await writeFile(c.claude, script(true));
      await chmod(c.claude, 0o755);
      const r = await c.post('/api/checks', {});
      assert.equal(r.status, 200);
    });
    assert.match(seen, /"startup":/);
    const after = (await (await c.get('/api/state')).json()) as AppState;
    assert.equal(after.prepare, false, 'the server answered it, not only the tab that rechecked');
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('an Anthropic key becomes the way in; «Probar» uses it without asking the network at start', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const secrets = memorySecrets();
  let calls = 0;
  const fakeFetch: Fetch = async (url, init) => {
    calls++;
    assert.match(String(url), /api\.anthropic\.com\/v1\/models/);
    assert.equal(init?.headers?.['x-api-key'], 'sk-ant-test');
    return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
  };
  const c = await open(base, { loggedIn: false, secrets, fetch: fakeFetch });
  try {
    const noKey = await c.post('/api/claude-auth', { mode: 'key' });
    assert.equal(noKey.status, 400);
    assert.deepEqual(await noKey.json(), { error: 'no-key' });
    const r = (await (await c.post('/api/claude-auth', { mode: 'key', key: 'sk-ant-test' })).json()) as { startup: StartupView; claudeKey: boolean };
    assert.equal(r.claudeKey, true);
    assert.equal(r.startup.code, 'ready-key');
    assert.equal(r.startup.claudeKey, true);
    assert.equal(await secrets.get('claude.key'), 'sk-ant-test');
    const test = (await (await c.post('/api/claude-auth/test', { key: 'sk-ant-test' })).json()) as { ok: boolean };
    assert.deepEqual(test, { ok: true });
    assert.equal(calls, 1);
  } finally {
    await c.app.close();
    await cleanup();
  }
});


test('«Probar» on a key Anthropic refuses says the key is refused, never that there is no key', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  let status = 401;
  const fakeFetch: Fetch = async () => ({ ok: status < 300, status, json: async () => ({}), text: async () => '' });
  const c = await open(base, { loggedIn: false, secrets: memorySecrets(), fetch: fakeFetch });
  try {
    const probe = async () => (await (await c.post('/api/claude-auth/test', { key: 'sk-ant-made-up' })).json()) as { ok: boolean; error?: string };
    for (const refused of [401, 403]) {
      status = refused;
      assert.deepEqual(await probe(), { ok: false, error: 'rejected' }, `${refused}: a key was written, and refused`);
    }
    // Anthropic busy or down says nothing about the key.
    status = 529;
    assert.deepEqual(await probe(), { ok: false, error: 'unreachable' });
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a keychain that cannot be read does not stop Battuta, and the key test says so', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const locked: Secrets = {
    kind: 'keychain',
    async get() { throw Object.assign(new Error('locked'), { code: 'unavailable' }); },
    async set() { throw Object.assign(new Error('locked'), { code: 'unavailable' }); },
    async delete() {},
    async check() { return { ok: false, reason: 'unavailable' }; },
  };
  const c = await open(base, { loggedIn: false, secrets: locked });
  try {
    const state = (await (await c.get('/api/state')).json()) as AppState;
    assert.ok(state.startup, 'the app started');
    const test = (await (await c.post('/api/claude-auth/test', {})).json()) as { ok: boolean; error?: string };
    assert.deepEqual(test, { ok: false, error: 'secrets' });
  } finally {
    await c.app.close();
    await cleanup();
  }
});

/** A CLI whose version is read from a file at each `--version`, and that counts those calls. */
const versionedCli = (versionFile: string, calls: string) => process.platform === 'win32'
  ? `@echo off\r\nif "%1"=="--version" goto version\r\nif "%1"=="auth" goto auth\r\nexit /b 1\r\n:version\r\necho x >> "${calls}"\r\nfor /f "usebackq delims=" %%v in ("${versionFile}") do echo %%v (Claude Code)\r\nexit /b 0\r\n:auth\r\necho {"loggedIn":true,"authMethod":"oauth_token","apiProvider":"firstParty"}\r\nexit /b 0\r\n`
  : `#!/bin/sh
if [ "$1" = "--version" ]; then echo x >> "${calls}"; printf '%s (Claude Code)\\n' "$(cat "${versionFile}")"; exit 0; fi
if [ "$1" = "auth" ]; then printf '%s\\n' '{"loggedIn":true,"authMethod":"oauth_token","apiProvider":"firstParty"}'; exit 0; fi
exit 1
`;
const until = async (ok: () => Promise<boolean>) => { for (const end = Date.now() + UNTIL_MS; !(await ok()) && Date.now() < end;) await new Promise((r) => setTimeout(r, 20)); };
const warningsOf = async (c: { get: (p: string) => Promise<Response> }) => ((await (await c.get('/api/state')).json()) as AppState).startup!.warnings.map((w) => w.code);

test('a retry after a launch with an old Claude Code checks it again: updated meanwhile, the warning goes', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const versionFile = join(base, 'version');
  await writeFile(versionFile, '0.0.1');
  const engine = new FakeEngine();
  const c = await open(base, { cli: versionedCli(versionFile, join(base, 'calls')), engine });
  try {
    assert.ok((await warningsOf(c)).includes('engine-old'));
    engine.launchFails = true;
    const { id } = (await (await c.post('/api/sessions', { cwd: base, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
    await until(async () => ((await (await c.get(`/api/sessions/${id}`)).json()) as { summary: { status: string } }).summary.status === 'closed');
    // Claude Code updates while Battuta runs; «Reintentar» reopens and the next message relaunches.
    await writeFile(versionFile, CLI_VERSION);
    engine.launchFails = false;
    assert.equal((await c.post(`/api/sessions/${id}/reopen`, {})).status, 204);
    assert.equal((await c.post(`/api/sessions/${id}/messages`, { text: 'otra vez', mode: 'now' })).status, 202);
    await until(async () => engine.sessions.length > 0);
    assert.equal(engine.sessions.length, 1, 'it launched');
    assert.deepEqual(await warningsOf(c), [], 'checked again before the launch, without /api/checks');
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a session that ran with the old-version warning checks again on its next launch, even after Estado looked before the update', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const versionFile = join(base, 'version');
  const calls = join(base, 'calls');
  await writeFile(versionFile, '0.0.1');
  const engine = new FakeEngine();
  const c = await open(base, { cli: versionedCli(versionFile, calls), engine });
  const count = async () => (await readFile(calls, 'utf8').catch(() => '')).split('\n').filter(Boolean).length;
  try {
    const { id } = (await (await c.post('/api/sessions', { cwd: base, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
    await until(async () => engine.sessions.length > 0);
    assert.equal((await c.post(`/api/sessions/${id}/close`, {})).status, 204);
    // Estado is opened while the copy is still old, and only then Claude Code is updated.
    await c.post('/api/checks', {});
    assert.ok((await warningsOf(c)).includes('engine-old'));
    await writeFile(versionFile, CLI_VERSION);
    assert.equal((await c.post(`/api/sessions/${id}/reopen`, {})).status, 204);
    assert.equal((await c.post(`/api/sessions/${id}/messages`, { text: 'otra vez', mode: 'now' })).status, 202);
    await until(async () => engine.sessions.length > 1);
    assert.equal(engine.sessions.length, 2);
    assert.deepEqual(await warningsOf(c), []);
    // Now clean: the next relaunch asks no --version at all.
    assert.equal((await c.post(`/api/sessions/${id}/close`, {})).status, 204);
    const before = await count();
    assert.equal((await c.post(`/api/sessions/${id}/reopen`, {})).status, 204);
    assert.equal((await c.post(`/api/sessions/${id}/messages`, { text: 'y otra', mode: 'now' })).status, 202);
    await until(async () => engine.sessions.length > 2);
    assert.equal(await count(), before);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a relaunch after a clean launch does not check Claude Code again', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const versionFile = join(base, 'version');
  const calls = join(base, 'calls');
  await writeFile(versionFile, CLI_VERSION);
  const engine = new FakeEngine();
  const c = await open(base, { cli: versionedCli(versionFile, calls), engine });
  const count = async () => (await readFile(calls, 'utf8').catch(() => '')).split('\n').filter(Boolean).length;
  try {
    assert.deepEqual(await warningsOf(c), []);
    const { id } = (await (await c.post('/api/sessions', { cwd: base, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
    await until(async () => engine.sessions.length > 0);
    assert.equal((await c.post(`/api/sessions/${id}/close`, {})).status, 204);
    const before = await count();
    assert.equal((await c.post(`/api/sessions/${id}/reopen`, {})).status, 204);
    assert.equal((await c.post(`/api/sessions/${id}/messages`, { text: 'otra vez', mode: 'now' })).status, 202);
    await until(async () => engine.sessions.length > 1);
    assert.equal(engine.sessions.length, 2, 'it launched again');
    assert.equal(await count(), before, 'no --version for a session whose launch went well');
  } finally {
    await c.app.close();
    await cleanup();
  }
});
