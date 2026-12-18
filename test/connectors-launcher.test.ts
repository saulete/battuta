import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { Secrets } from '../src/system/secrets.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

const LAUNCHER = fileURLToPath(new URL('./fixtures/test-launcher.mjs', import.meta.url));
const FIXTURE = fileURLToPath(new URL('./fixtures/mcp-echo.mjs', import.meta.url));
const POSIX = process.platform !== 'win32';

async function setup(shared: string, contract: number, extraEnv: Record<string, string> = {}) {
  const secrets: Secrets = { kind: 'env', get: async () => null, set: async () => {}, delete: async () => {}, check: async () => ({ ok: true }) };
  const home = join(shared, 'people', 'ana');
  await mkdir(home, { recursive: true });
  const env = {
    BATTUTA_HOME: join(shared, 'server'), CLAUDE_CONFIG_DIR: join(shared, 'claude'), PATH: process.env.PATH, LANG: 'C',
    BATTUTA_EXTENSION: LAUNCHER, EXT_ID: 'ana', EXT_HOME: home, EXT_SHARED: shared, EXT_CONTRACT: String(contract), ...extraEnv,
  };
  const app = await createApp({ env, port: 0, webRoot: shared, engine: new FakeEngine(), secrets, connectors: { startMs: 60_000 } });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (p: string, b: unknown = {}) => fetch(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(b) });
  const get = (p: string) => fetch(`${base}${p}`, { headers: h });
  const json = async <T>(r: Response | Promise<Response>) => (await (await r).json()) as T;
  return { app, home, shared, post, get, json };
}

interface View { connectors: { name: string; tools: { name: string }[]; enclosed?: boolean }[]; local?: string; enclosure?: { available: boolean; kind?: string; reason?: string; coverage?: { reads: boolean; writes: boolean; network: boolean } } }

test('a local connector starts through the extension\'s launcher, with its own purpose, and never directly', { skip: !POSIX, timeout: 60_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  const s = await setup(dir, 4);
  try {
    const r = await s.post('/api/connectors', { name: 'eco', command: [process.execPath, FIXTURE] });
    assert.equal(r.status, 200);
    const body = await s.json<{ view: View; error?: string }>(r);
    assert.equal(body.error, undefined, JSON.stringify(body));
    assert.deepEqual(body.view.connectors.find((x) => x.name === 'eco')!.tools.map((t) => t.name).sort(), ['echo', 'escape', 'fail']);
    const spawn = (await readFile(join(dir, 'spawns.jsonl'), 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>)[0]!;
    assert.equal(spawn.purpose, 'connector');
    assert.equal(spawn.label, 'connector:eco');
    assert.equal(spawn.program, process.execPath);
    assert.deepEqual(spawn.args, [FIXTURE]);
    assert.ok(!(spawn.envNames as string[]).some((n) => n.startsWith('BATTUTA_')), 'nothing of Battuta\'s own in its environment');
    // It is audited as a connector's start, not as an assistant's.
    const audit = (await readFile(join(dir, 'audit.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map((l) => JSON.parse(l) as { action: string });
    assert.ok(audit.every((a) => !a.action.startsWith('agent.')), 'no assistant was started');
  } finally {
    await s.app.close();
    await cleanup();
  }
});

test('an extension of contract 3 (the data store) does not start local connectors and says so; a remote one is still added', { skip: !POSIX, timeout: 60_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  const s = await setup(dir, 3);
  try {
    const local = await s.post('/api/connectors', { name: 'eco', command: [process.execPath, FIXTURE] });
    assert.equal(local.status, 400);
    assert.match(((await local.json()) as { error: string }).error, /not available/i);
    const view = await s.json<View>(s.get('/api/connectors'));
    assert.equal(view.local, 'extension-old');
    assert.equal((await readFile(join(dir, 'spawns.jsonl'), 'utf8').catch(() => '')).includes('connector'), false, 'the launcher never got a connector');
    // A remote address does not need a process, so it is added (its probe fails and is said). With
    // several people this computer is a private network, so the address is a public name that never answers.
    const remote = await s.post('/api/connectors', { name: 'remote', url: 'https://remote.invalid/mcp' });
    assert.equal(remote.status, 200);
    const added = await s.json<{ view: View; error?: string }>(remote);
    assert.ok(added.view.connectors.some((x) => x.name === 'remote'));
    assert.ok(added.error, 'the probe failure is said');
  } finally {
    await s.app.close();
    await cleanup();
  }
});

test('with a launcher, the enclosure coverage is the launcher\'s, not a local probe; the request carries both fields', { skip: !POSIX, timeout: 60_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  const s = await setup(dir, 6, { EXT_ENCLOSURE: JSON.stringify({ reads: true, writes: true, network: true }) });
  try {
    let view = await s.json<View>(s.get('/api/connectors'));
    assert.equal(view.enclosure?.available, true);
    assert.equal(view.enclosure?.kind, 'launcher');
    assert.deepEqual(view.enclosure?.coverage, { reads: true, writes: true, network: true });
    await s.post('/api/connectors', { name: 'eco', command: [process.execPath, FIXTURE] });
    const on = await s.json<View>(s.post('/api/connectors/eco/enclosed', { enclosed: true, network: false }));
    assert.equal(on.connectors.find((x) => x.name === 'eco')!.enclosed, true);
    // The next probe starts it with the setting: the launcher got both fields.
    await s.post('/api/connectors/eco/probe');
    const spawns = (await readFile(join(dir, 'spawns.jsonl'), 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
    assert.equal(spawns.at(-1)!.enclosed, true);
    assert.equal(spawns.at(-1)!.enclosedNetwork, false);
    // A contract 5 extension cannot cover it, and says so without a local probe.
    const old = await setup(dir, 5, { EXT_ENCLOSURE: JSON.stringify({ reads: true, writes: true, network: true }) });
    try {
      const v = await old.json<View>(old.get('/api/connectors'));
      assert.equal(v.enclosure?.available, false);
      assert.equal(v.enclosure?.reason, 'extension-old');
    } finally { await old.app.close(); }
    // Contract 6 without a declaration is not covered either.
    const none = await setup(dir, 6);
    try {
      const v = await none.json<View>(none.get('/api/connectors'));
      assert.equal(v.enclosure?.available, false);
      assert.equal(v.enclosure?.reason, 'not-covered');
    } finally { await none.app.close(); }
  } finally {
    await s.app.close();
    await cleanup();
  }
});
