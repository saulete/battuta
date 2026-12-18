import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, cp, mkdir, realpath, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { CLAUDE_MIN } from '../src/system/claude-cli.ts';
import { PYTHON_RELEASE } from '../src/system/python/index.ts';
import { localPrincipal } from '../src/system/single-user.ts';
import type { Secrets } from '../src/system/secrets.ts';
import type { BinaryRelease } from '../src/system/assistant-binary.ts';
import type { BattutaTool } from '../src/engine/engine.ts';
import { zipOf } from './archive-fixtures.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * try_flow through Battuta's wiring (plan of Flujos, P7): every session gets it while Rutinas is
 * on, Claude Code's and OpenCode's alike, with its note; and its doors work on the real pieces:
 * the person's `no` in access.json, a git repository not trusted, and a computer without Battuta's
 * Python. What it runs with Python is tested by its door (flows-try*.test.ts).
 */

const FIXTURE = fileURLToPath(new URL('./fixtures/flows/facturas/', import.meta.url));
/** No package for this system: Battuta's Python is «unsupported», as on a machine without one. */
const NO_PYTHON = { release: PYTHON_RELEASE, platform: null, fetch: async () => { throw new Error('no network in this test'); } };

async function project(dir: string, name: string): Promise<string> {
  const root = join(dir, name);
  await cp(FIXTURE, join(root, '.battuta-project', 'flujos', 'facturas'), { recursive: true });
  await mkdir(join(root, 'facturas'), { recursive: true });
  return realpath(root);
}

async function login(app: { port: number; token: string }) {
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  return {
    post: (p: string, b: unknown = {}) => fetch(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(b) }),
    get: async <T>(p: string) => (await (await fetch(`${base}${p}`, { headers: h })).json()) as T,
  };
}

const ran = async (t: BattutaTool | undefined, input: Record<string, unknown>) => {
  assert.ok(t, 'try_flow is among the session\'s tools');
  const r = await t.run(input);
  return typeof r === 'string' ? { ok: true, text: r } : { ok: false, text: r.text };
};

/** A session of `engine` in `cwd`, launched; its tools as the gateway serves them. */
async function sessionOf(c: Awaited<ReturnType<typeof login>>, engine: FakeEngine, cwd: string, body: Record<string, unknown> = {}) {
  const made = await c.post('/api/sessions', { cwd, text: 'hola', permissionMode: 'default', ...body });
  assert.equal(made.status, 201, await made.clone().text());
  const { id } = (await made.json()) as { id: string };
  await until(() => engine.sessions.some((s) => s.opts.sessionId === id), `launch ${id}`);
  const opts = engine.sessions.find((s) => s.opts.sessionId === id)!.opts;
  return { id, opts, tool: opts.tools?.find((x) => x.name === 'try_flow'), guide: opts.tools?.find((x) => x.name === 'flow_guide') };
}

/** The guide to write a flow from scratch: in the note, and whole from flow_guide. */
async function hasGuide(s: Awaited<ReturnType<typeof sessionOf>>) {
  assert.match(s.opts.startContext ?? '', /flow_guide/);
  assert.match(s.opts.startContext ?? '', /many cases/);
  assert.ok(s.guide, 'flow_guide is among the session\'s tools');
  const g = await s.guide.run({});
  assert.equal(typeof g, 'string');
  assert.match(g as string, /flujo\.json/);
  assert.match(g as string, /esperado\.json/);
}

test('Claude Code: the tool, its note and the guide, the doors of access.json, of an untrusted repository and of Python; gone with Rutinas off', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const engine = new FakeEngine();
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'en_US.UTF-8' }, port: 0, webRoot: dir, engine, pythonDownload: NO_PYTHON });
  try {
    const c = await login(app);
    const plain = await project(dir, 'oficina');
    await c.post('/api/projects', { path: plain });
    const s = await sessionOf(c, engine, plain);
    assert.match(s.opts.startContext ?? '', /flow_guide/);
    await hasGuide(s);
    // A folder with no git: the doors pass, and Python is what is missing here.
    const r = await ran(s.tool, { flow: 'facturas' });
    assert.equal(r.ok, false);
    assert.match(r.text, /Python is not available/);
    // A git repository the person has not trusted: nothing of its code runs from the chat.
    const repo = await project(dir, 'traido');
    await new Promise<void>((res, rej) => execFile('git', ['init', '-q', repo], (e) => (e ? rej(e) : res())));
    await c.post('/api/projects', { path: repo });
    const g = await sessionOf(c, engine, repo);
    const u = await ran(g.tool, { flow: 'facturas' });
    assert.equal(u.ok, false);
    assert.match(u.text, /not trusted/);
    // An invalid flow says so before anything else of the flow is looked at.
    assert.match((await ran(s.tool, { flow: 'no-esta' })).text, /not valid/);
    // Rutinas off: a new session has neither the tool nor its note.
    assert.equal((await c.post('/api/modules', { id: 'routines', on: false })).status, 200);
    const off = await sessionOf(c, engine, plain);
    assert.equal(off.tool, undefined);
    assert.equal(off.guide, undefined);
    assert.doesNotMatch(off.opts.startContext ?? '', /try_flow|flow_guide/);
  } finally {
    await app.close();
    await cleanup();
  }
  // The person's `no` for it by name in access.json: refused before any door.
  const second = await tempDir();
  try {
    const h2 = join(second.dir, 'home');
    await mkdir(h2, { recursive: true });
    await writeFile(join(h2, 'access.json'), JSON.stringify({ version: 1, grants: [{ id: 'g1', actor: { kind: 'person', id: localPrincipal().id }, subject: { kind: 'battuta-tool', id: 'try_flow' }, actions: [], decision: 'no', decidedBy: 'person', at: 1 }] }));
    const e2 = new FakeEngine();
    const app2 = await createApp({ env: { BATTUTA_HOME: h2, CLAUDE_CONFIG_DIR: join(second.dir, 'claude'), PATH: process.env.PATH, LANG: 'en_US.UTF-8' }, port: 0, webRoot: second.dir, engine: e2, pythonDownload: NO_PYTHON });
    try {
      const c2 = await login(app2);
      const p = await project(second.dir, 'oficina');
      await c2.post('/api/projects', { path: p });
      const s2 = await sessionOf(c2, e2, p);
      const r = await ran(s2.tool, { flow: 'facturas' });
      assert.equal(r.ok, false);
      assert.match(r.text, /turned try_flow off/);
    } finally { await app2.close(); }
  } finally { await second.cleanup(); }
});

test('OpenCode: the same tool, the same note, the same guide and the same answer as with Claude Code', async () => {
  const { dir, cleanup } = await tempDir();
  const claude = join(dir, 'claude-cli');
  await writeFile(claude, `#!/bin/sh\nif [ "$1" = "--version" ]; then printf '%s\\n' "${CLAUDE_MIN} (Claude Code)"; exit 0; fi\nif [ "$1" = "auth" ]; then printf '%s\\n' '{"loggedIn":false,"authMethod":"none","apiProvider":"firstParty"}'; exit 1; fi\nexit 1\n`);
  await chmod(claude, 0o755);
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  const exe = Buffer.from('#!/bin/sh\necho opencode 9.9.9\n'.repeat(100));
  const zip = zipOf([{ name: 'opencode', data: exe }]);
  const release: BinaryRelease = {
    id: 'opencode', version: '9.9.9', base: 'https://github.com/example/opencode/releases/download/v9.9.9',
    assets: { 'test-os': { file: 'opencode-test.zip', size: zip.length, sha256: sha(zip), member: 'opencode', binarySize: exe.length, binarySha256: sha(exe) } },
  };
  const secrets: Secrets = { kind: 'env', get: async () => null, set: async () => {}, delete: async () => {}, check: async () => ({ ok: true }) };
  const opencode = new FakeEngine();
  await mkdir(join(dir, 'claude', 'sessions'), { recursive: true });
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), BATTUTA_CLAUDE_PATH: claude, PATH: process.env.PATH, LANG: 'en_US.UTF-8' },
    port: 0, webRoot: dir, engine: new FakeEngine(), secrets, pythonDownload: NO_PYTHON,
    opencodeDownload: { release, platform: 'test-os', fetch: async () => new Response(new Uint8Array(zip), { status: 200, headers: { 'content-length': String(zip.length) } }) },
    opencodeEngine: opencode,
  });
  try {
    const c = await login(app);
    assert.equal((await c.post('/api/assistants/opencode/try')).status, 202);
    await until(async () => (await c.get<{ ready?: string[] }>('/api/state')).ready?.includes('opencode') === true, 'OpenCode ready');
    const plain = await project(dir, 'oficina');
    await c.post('/api/projects', { path: plain });
    const s = await sessionOf(c, opencode, plain, { assistant: 'opencode' });
    assert.match(s.opts.startContext ?? '', /flow_guide/);
    await hasGuide(s);
    const r = await ran(s.tool, { flow: 'facturas' });
    assert.equal(r.ok, false);
    assert.match(r.text, /Python is not available/);
    assert.match((await ran(s.tool, { flow: 'no-esta' })).text, /not valid/);
  } finally {
    await app.close();
    await cleanup();
  }
});
