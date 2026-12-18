import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { Secrets } from '../src/system/secrets.ts';
import { tempDir, opencodeChosen } from './helpers.ts';

/**
 * OpenCode started by an extension's launcher (contract 2), end to end with the test
 * launcher (test/fixtures/test-launcher.mjs) and a fake ACP agent as the program: the key only in the
 * environment; the way to the program and to the person's folders open (0711), everything beside it
 * closed; the person's folders as the launcher prepared them; audit lines for the start and the end; the
 * place in the shared register by the launcher's reference; a launcher that fails never shows the key;
 * two people with one group refused.
 */
const posix = process.platform !== 'win32';
const KEY = 'sk-launcher-test-key-123456';
const LAUNCHER = join(import.meta.dirname, 'fixtures', 'test-launcher.mjs');
const AGENT = join(import.meta.dirname, 'fixtures', 'acp-stdio-agent.ts');
const until = async (ok: () => Promise<boolean> | boolean, ms = 15_000) => { const end = Date.now() + ms; while (!(await ok()) && Date.now() < end) await new Promise((r) => setTimeout(r, 50)); return ok(); };

async function setup(shared: string, who: string, more: Record<string, string> = {}, launcherLimitMs?: number) {
  const secrets: Secrets = { kind: 'env', get: async (n) => (n === 'provider.openai' ? KEY : null), set: async () => {}, delete: async () => {}, check: async () => ({ ok: true }) };
  const program = join(shared, 'opencode-fake');
  await writeFile(program, `#!/bin/sh\nexec "${process.execPath}" "${AGENT}"\n`, { mode: 0o755 });
  // The language fixed: its texts are compared in Spanish, whatever the machine's LANG.
  const env = { BATTUTA_HOME: join(shared, 'server'), CLAUDE_CONFIG_DIR: join(shared, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8', BATTUTA_EXTENSION: LAUNCHER, EXT_ID: who, EXT_HOME: join(shared, 'people', who), EXT_SHARED: shared, BATTUTA_OPENCODE: 'allow', ...more };
  await opencodeChosen(env.EXT_HOME);
  const app = await createApp({ env, port: 0, webRoot: shared, engine: new FakeEngine(), secrets, opencodeProgram: async () => program, ...(launcherLimitMs ? { launcherLimitMs } : {}) });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (p: string, b: unknown) => fetch(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(b) });
  const get = async (p: string) => (await fetch(`${base}${p}`, { headers: h })).json() as Promise<{ summary: { status: string; state: string }; items: { kind: string; text?: string; blocks?: { text?: string }[] }[] }>;
  const work = join(shared, `work-${who}`);
  await mkdir(work, { recursive: true });
  assert.equal((await post('/api/providers', { preset: 'openai' })).status, 201);
  return { app, post, get, work, program };
}
/** The launcher's silence, as the chat says it (Spanish, the default). */
const SILENT = 'no respondió';
const lines = async (p: string) => (await readFile(p, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);

test('a session through the launcher: the key only in the environment, the ways open and the rest closed, audited, its place by reference', { skip: !posix, timeout: 60_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  const s = await setup(dir, 'ana');
  try {
    const { id } = await (await s.post('/api/sessions', { cwd: s.work, text: 'hello', permissionMode: 'default', assistant: 'opencode', model: 'openai/gpt-6' })).json() as { id: string };
    assert.ok(await until(async () => JSON.stringify((await s.get(`/api/sessions/${id}`)).items).includes('Hola')), 'the agent answered through the launcher');
    const [spawn] = await lines(join(dir, 'spawns.jsonl'));
    assert.equal(spawn!.program, s.program);
    assert.deepEqual(spawn!.args, ['acp']);
    assert.equal(spawn!.purpose, 'opencode');
    assert.equal(spawn!.keyInEnv, true, 'the key in the environment');
    assert.equal(spawn!.signal, true);
    assert.ok(!JSON.stringify([spawn!.args, spawn!.cwd, spawn!.label]).includes(KEY), 'never anywhere else');
    assert.ok(!(spawn!.envNames as string[]).some((n) => n.startsWith('BATTUTA_')), 'nothing of Battuta\'s own');
    const gitConfig = spawn!.gitConfig as [string, string][];
    assert.deepEqual(gitConfig.at(-1), ['user.useConfigOnly', 'true'], 'its git commits take the author only from git\'s config, after what was there');
    assert.ok(gitConfig.some(([k, v]) => k === 'credential.helper' && v === ''), 'nor the administrator\'s git credentials');
    assert.ok(String(spawn!.xdgConfig).startsWith(join(dir, 'people', 'ana', 'assistants', 'opencode')), 'the person\'s own folders');
    const mode = async (p: string) => (await stat(p)).mode & 0o777;
    assert.equal(await mode(join(dir, 'server')), 0o711);
    assert.equal(await mode(join(dir, 'server', 'assistants')), 0o711);
    assert.equal(await mode(join(dir, 'people', 'ana')), 0o711);
    assert.equal(await mode(join(dir, 'people', 'ana', 'assistants', 'opencode')), 0o711);
    assert.equal(await mode(join(dir, 'people', 'ana', 'assistants', 'opencode', 'config')), 0o750);
    assert.equal(await mode(join(dir, 'server', 'settings.json')), 0o600, 'Battuta\'s own data files stay its own');
    assert.equal(await mode(join(dir, 'people', 'ana', 'sessions.json')), 0o600);
    // Its place in the shared register, by the launcher's reference.
    const places = (await readdir(join(dir, 'server', 'run', 'opencode-slots'))).filter((n) => n.endsWith('.json'));
    const place = JSON.parse(await readFile(join(dir, 'server', 'run', 'opencode-slots', places[0]!), 'utf8')) as { launcher?: { ref: string } };
    assert.match(place.launcher!.ref, /^ana:1:\d+$/);
    // Closed: the launcher's assistant ends, its place goes, and both are audited, never the key.
    await s.post(`/api/sessions/${id}/close`, {});
    assert.ok(await until(async () => (await readdir(join(dir, 'server', 'run', 'opencode-slots'))).filter((n) => n.endsWith('.json')).length === 0), 'its place freed');
    const audit = await lines(join(dir, 'audit.jsonl'));
    const actions = audit.filter((a) => String(a.action).startsWith('agent.')).map((a) => a.action);
    assert.deepEqual(actions, ['agent.start', 'agent.end']);
    assert.ok(!JSON.stringify(audit).includes(KEY));
    // Something beside the way opened later: OpenCode does not start, and it says what.
    await chmod(join(dir, 'server', 'settings.json'), 0o644);
    const again = await (await s.post('/api/sessions', { cwd: s.work, text: 'hello', permissionMode: 'default', assistant: 'opencode', model: 'openai/gpt-6' })).json() as { id: string };
    assert.ok(await until(async () => JSON.stringify((await s.get(`/api/sessions/${again.id}`)).items).includes('settings.json')), 'said, with the file');
  } finally { await s.app.close(); await cleanup(); }
});

test('a launcher\'s error says no mail nor key it read elsewhere, as any other detail (SEC-08)', { skip: !posix, timeout: 60_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  const s = await setup(dir, 'ana', { EXT_FAIL: 'detail' });
  try {
    const { id } = await (await s.post('/api/sessions', { cwd: s.work, text: 'hello', permissionMode: 'default', assistant: 'opencode', model: 'openai/gpt-6' })).json() as { id: string };
    assert.ok(await until(async () => JSON.stringify((await s.get(`/api/sessions/${id}`)).items).includes('could not start')), 'its error said');
    const said = JSON.stringify((await s.get(`/api/sessions/${id}`)).items);
    assert.doesNotMatch(said, /abcd1234efgh5678/, 'never the key');
    assert.doesNotMatch(said, /ana@example\.com/, 'never the mail');
    assert.match(said, /API key: …/);
  } finally { await s.app.close(); await cleanup(); }
});

test('a launcher that fails: a clear error in the chat, never the key; its place freed', { skip: !posix, timeout: 60_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  const s = await setup(dir, 'ana', { EXT_FAIL: '1' });
  try {
    const { id } = await (await s.post('/api/sessions', { cwd: s.work, text: 'hello', permissionMode: 'default', assistant: 'opencode', model: 'openai/gpt-6' })).json() as { id: string };
    assert.ok(await until(async () => JSON.stringify((await s.get(`/api/sessions/${id}`)).items).includes('could not start')), 'its error said');
    const v = await s.get(`/api/sessions/${id}`);
    assert.ok(!JSON.stringify(v).includes(KEY), 'never the key');
    assert.ok(await until(async () => (await readdir(join(dir, 'server', 'run', 'opencode-slots')).catch(() => [])).filter((n) => n.endsWith('.json')).length === 0));
  } finally { await s.app.close(); await cleanup(); }
});

test('two people the launcher gives one group: the second refused (its config could be read by the first)', { skip: !posix, timeout: 60_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  const ana = await setup(dir, 'ana', { EXT_GID: String(process.getgid!()) });
  const bea = await setup(dir, 'bea', { EXT_GID: String(process.getgid!()) });
  try {
    const a = await (await ana.post('/api/sessions', { cwd: ana.work, text: 'hello', permissionMode: 'default', assistant: 'opencode', model: 'openai/gpt-6' })).json() as { id: string };
    assert.ok(await until(async () => JSON.stringify((await ana.get(`/api/sessions/${a.id}`)).items).includes('Hola')));
    const b = await (await bea.post('/api/sessions', { cwd: bea.work, text: 'hello', permissionMode: 'default', assistant: 'opencode', model: 'openai/gpt-6' })).json() as { id: string };
    assert.ok(await until(async () => JSON.stringify((await bea.get(`/api/sessions/${b.id}`)).items).includes('otra persona')), 'said');
    // What each one got is their own: no path of the other's.
    for (const sp of await lines(join(dir, 'spawns.jsonl'))) assert.ok(String(sp.xdgConfig).includes(join('people', String(sp.person))));
  } finally { await ana.app.close(); await bea.app.close(); await cleanup(); }
});

test('a launcher without prepareAgentHome: OpenCode starts through it, its folders stay Battuta\'s user\'s alone', { skip: !posix, timeout: 60_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  const s = await setup(dir, 'ana', { EXT_NO_HOME: '1' });
  try {
    const { id } = await (await s.post('/api/sessions', { cwd: s.work, text: 'hello', permissionMode: 'default', assistant: 'opencode', model: 'openai/gpt-6' })).json() as { id: string };
    assert.ok(await until(async () => JSON.stringify((await s.get(`/api/sessions/${id}`)).items).includes('Hola')), 'it answered');
    const mode = async (p: string) => (await stat(p)).mode & 0o777;
    for (const sub of ['config', 'data', 'tmp']) assert.equal(await mode(join(dir, 'people', 'ana', 'assistants', 'opencode', sub)), 0o700, sub);
    assert.equal(await mode(join(dir, 'people', 'ana')), 0o700, 'the person\'s folder not opened: nobody else needs to pass');
  } finally { await s.app.close(); await cleanup(); }
});

test('a launcher that never prepares the folders: given up after its limit, said, its place freed', { skip: !posix, timeout: 60_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  const s = await setup(dir, 'ana', { EXT_HANG_HOME: '1' }, 500);
  try {
    const { id } = await (await s.post('/api/sessions', { cwd: s.work, text: 'hello', permissionMode: 'default', assistant: 'opencode', model: 'openai/gpt-6' })).json() as { id: string };
    assert.ok(await until(async () => JSON.stringify((await s.get(`/api/sessions/${id}`)).items).includes(SILENT)), 'said');
    assert.ok(await until(async () => (await readdir(join(dir, 'server', 'run', 'opencode-slots')).catch(() => [])).filter((n) => n.endsWith('.json')).length === 0), 'its place freed');
  } finally { await s.app.close(); await cleanup(); }
});

test('a launcher that answers after its limit: the late assistant stopped, never left running without a place', { skip: !posix, timeout: 60_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  const s = await setup(dir, 'ana', { EXT_SLOW_SPAWN: '1500' }, 300);
  try {
    const { id } = await (await s.post('/api/sessions', { cwd: s.work, text: 'hello', permissionMode: 'default', assistant: 'opencode', model: 'openai/gpt-6' })).json() as { id: string };
    assert.ok(await until(async () => JSON.stringify((await s.get(`/api/sessions/${id}`)).items).includes(SILENT)), 'said');
    const alive = async () => {
      // The launcher's file may be caught mid-write: that is not an answer yet, and the wait goes on.
      try { return JSON.parse(await readFile(join(dir, 'alive.json'), 'utf8')) as Record<string, boolean>; } catch { return {}; }
    };
    assert.ok(await until(async () => { const a = await alive(); return Object.keys(a).length === 1 && Object.values(a).every((v) => v === false); }), 'started late, then stopped');
  } finally { await s.app.close(); await cleanup(); }
});

test('a launcher that says its assistants see the same files: a read inside the folder needs no card', { skip: !posix, timeout: 60_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  const s = await setup(dir, 'ana', { EXT_SAME_TREE: '1' });
  try {
    await writeFile(join(s.work, 'in.txt'), 'x');
    const { id } = await (await s.post('/api/sessions', { cwd: s.work, text: 'readhere', permissionMode: 'default', assistant: 'opencode', model: 'openai/gpt-6' })).json() as { id: string };
    assert.ok(await until(async () => JSON.stringify((await s.get(`/api/sessions/${id}`)).items).includes('LEIDO')), 'answered by Battuta');
    assert.ok(!(await s.get(`/api/sessions/${id}`)).items.some((i) => i.kind === 'ask'), 'no card');
  } finally { await s.app.close(); await cleanup(); }
});

test('a launcher that does not say so (a container could see other files): even a read inside the folder is a card', { skip: !posix, timeout: 60_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  const s = await setup(dir, 'ana');
  try {
    await writeFile(join(s.work, 'in.txt'), 'x');
    const { id } = await (await s.post('/api/sessions', { cwd: s.work, text: 'readhere', permissionMode: 'default', assistant: 'opencode', model: 'openai/gpt-6' })).json() as { id: string };
    assert.ok(await until(async () => (await s.get(`/api/sessions/${id}`)).items.some((i) => i.kind === 'ask')), 'a card');
  } finally { await s.app.close(); await cleanup(); }
});
