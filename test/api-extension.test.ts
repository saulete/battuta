import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { detachedRoots } from '../src/system/files.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/** A module as the contract says: one function, one object. */
const MODULE = `
import { appendFile } from 'node:fs/promises';
export async function createExtension(ctx) {
  const { EXT_HOME, EXT_MARKER, EXT_AUDIT } = ctx.env;
  await appendFile(EXT_MARKER, 'load\\n');
  const me = { id: 'p1', name: 'Ana' };
  return {
    tenancy: {
      identity: { current: () => me },
      data: { forPrincipal: (p) => { if (p.id !== me.id) throw new Error('one person'); return EXT_HOME; } },
      launcher: { launch: async () => ({ code: 0 }) },
      audit: { record: (e) => appendFile(EXT_AUDIT, JSON.stringify(e) + '\\n') },
    },
    auth: { people: async () => ({ id: 'p1', name: 'Quien entra' }), onePersonSignIn: true },
    routes: [
      { method: 'GET', path: '/api/extension/hello', access: 'public', handler: ({ res }) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ hello: 'extension' })); } },
      { method: 'GET', path: '/api/extension/who', access: 'session-or-master', handler: ({ res }) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); } },
      // The same route as the core's: the core's wins (contract).
      { method: 'GET', path: '/api/state', access: 'public', handler: ({ res }) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ hijacked: true })); } },
    ],
    state: async () => ({ extensionState: { ok: true } }),
    shutdown: async () => { await appendFile(EXT_MARKER, 'shutdown\\n'); },
  };
}
`;

async function setup(dir: string, moduleText = MODULE): Promise<{ file: string; env: Record<string, string | undefined>; marker: string; audit: string }> {
  const file = join(dir, 'extension.mjs');
  await writeFile(file, moduleText);
  const marker = join(dir, 'marker.txt');
  const audit = join(dir, 'audit.jsonl');
  const env = {
    HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH,
    BATTUTA_EXTENSION: file, EXT_HOME: join(dir, 'people', 'p1'), EXT_MARKER: marker, EXT_AUDIT: audit,
  };
  return { file, env, marker, audit };
}

const lines = async (p: string): Promise<string[]> => (await readFile(p, 'utf8')).split('\n').filter(Boolean);

test('an extension mounts: loaded once, its routes audited, its state in /api/state, its shutdown on close', async () => {
  const { dir, cleanup } = await tempDir();
  const { env, marker, audit } = await setup(dir);
  const app = await createApp({ env, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    assert.deepEqual(await lines(marker), ['load']);
    assert.equal(app.principal.id, 'p1');
    assert.equal(app.paths.battutaHome, join(dir, 'people', 'p1'));

    // Its routes answer, behind the core's own auth, and every one leaves its line.
    const hello = await fetch(`${base}/api/extension/hello`);
    assert.equal(hello.status, 200);
    assert.deepEqual(await hello.json(), { hello: 'extension' });
    assert.equal((await fetch(`${base}/api/extension/who`, { headers: { 'x-battuta-token': app.token } })).status, 200);

    // The page's way in (the extension allows it) and /api/state with the opaque block, core first.
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const state = (await (await fetch(`${base}/api/state`, { headers: { 'x-battuta-session': session } })).json()) as Record<string, unknown>;
    assert.deepEqual(state.extensionState, { ok: true });
    assert.deepEqual(state.dataStore, { available: false, engine: null, backups: null });
    assert.ok('modules' in state && 'capabilities' in state);
    // Its route with the core's own path and method never answers: the core's wins.
    assert.ok(!('hijacked' in state));

    // Everything happened, written by the extension's own sink (the public one is not waited for).
    const eventsNow = async () => (await lines(audit)).map((l) => JSON.parse(l) as { principal: string; action: string });
    await until(async () => (await eventsNow()).some((e) => e.action === 'GET /api/extension/hello'));
    const events = await eventsNow();
    assert.ok(events.some((e) => e.action === 'GET /api/extension/hello' && e.principal === 'anonymous'), JSON.stringify(events));
    // The master token signs as the server, also on a session-or-master route; a page session is
    // who the extension's sign-in says it is.
    assert.ok(events.some((e) => e.action === 'GET /api/extension/who' && e.principal === 'server'), JSON.stringify(events));
    assert.ok(events.some((e) => e.action === 'GET /api/state' && e.principal === 'p1'), JSON.stringify(events));
    await assert.rejects(stat(join(dir, 'people', 'p1', 'store.sqlite')), /ENOENT/, 'no store file when no module asks for one');
  } finally {
    await app.close();
  }
  assert.deepEqual(await lines(marker), ['load', 'shutdown']);
  await cleanup();
});

test('an extension may bring the store: it is mounted and closed by the core', async () => {
  const STORE_MODULE = `
import { appendFile } from 'node:fs/promises';
export async function createExtension(ctx) {
  await appendFile(ctx.env.EXT_MARKER, 'load\\n');
  const me = { id: 'p1', name: 'Ana' };
  const store = {
    kind: 'postgres', backups: 'admin',
    open: async () => {}, batch: async () => [], insert: async () => [], find: async () => [], count: async () => 0,
    update: async () => {}, delete: async () => 0, trim: async () => 0,
    close: async () => { await appendFile(ctx.env.EXT_MARKER, 'store-close\\n'); },
  };
  return {
    tenancy: {
      identity: { current: () => me },
      data: { forPrincipal: () => ctx.env.EXT_HOME },
      launcher: { launch: async () => ({ code: 0 }) },
      audit: { record: () => {} },
    },
    dataStore: async () => store,
    state: async () => ({}),
  };
}
`;
  const { dir, cleanup } = await tempDir();
  const { env, marker } = await setup(dir, STORE_MODULE);
  const app = await createApp({ env, port: 0, webRoot: dir, engine: new FakeEngine() });
  try {
    const { code } = (await (await fetch(`http://127.0.0.1:${app.port}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`http://127.0.0.1:${app.port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const state = (await (await fetch(`http://127.0.0.1:${app.port}/api/state`, { headers: { 'x-battuta-session': session } })).json()) as { dataStore: unknown };
    assert.deepEqual(state.dataStore, { available: true, engine: 'postgres', backups: 'admin' });
  } finally {
    await app.close();
  }
  assert.deepEqual(await lines(marker), ['load', 'store-close']);
  await cleanup();
});

test('an extension store that is down does not stop the start: the store is unavailable and says why', async () => {
  const FAIL_MODULE = `
export async function createExtension(ctx) {
  const me = { id: 'p1', name: 'Ana' };
  return {
    tenancy: {
      identity: { current: () => me },
      data: { forPrincipal: () => ctx.env.EXT_HOME },
      launcher: { launch: async () => ({ code: 0 }) },
      audit: { record: () => {} },
    },
    dataStore: async () => { throw new Error('postgres down'); },
  };
}
`;
  const { dir, cleanup } = await tempDir();
  const { env } = await setup(dir, FAIL_MODULE);
  const app = await createApp({ env, port: 0, webRoot: dir, engine: new FakeEngine() });
  try {
    const { code } = (await (await fetch(`http://127.0.0.1:${app.port}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`http://127.0.0.1:${app.port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const state = (await (await fetch(`http://127.0.0.1:${app.port}/api/state`, { headers: { 'x-battuta-session': session } })).json()) as { dataStore: unknown };
    assert.deepEqual(state.dataStore, { available: false, engine: null, backups: null, error: 'unavailable' });
  } finally {
    await app.close();
  }
  await cleanup();
});

test('an extension store that never answers does not block the start', async () => {
  const SLOW_MODULE = `
export async function createExtension(ctx) {
  const me = { id: 'p1', name: 'Ana' };
  return {
    tenancy: {
      identity: { current: () => me },
      data: { forPrincipal: () => ctx.env.EXT_HOME },
      launcher: { launch: async () => ({ code: 0 }) },
      audit: { record: () => {} },
    },
    dataStore: async () => await new Promise(() => {}),
  };
}
`;
  const { dir, cleanup } = await tempDir();
  const { env } = await setup(dir, SLOW_MODULE);
  const app = await createApp({ env, port: 0, webRoot: dir, engine: new FakeEngine(), dataStoreWaitMs: 50 });
  try {
    const { code } = (await (await fetch(`http://127.0.0.1:${app.port}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`http://127.0.0.1:${app.port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const state = (await (await fetch(`http://127.0.0.1:${app.port}/api/state`, { headers: { 'x-battuta-session': session } })).json()) as { dataStore: unknown };
    assert.deepEqual(state.dataStore, { available: false, engine: null, backups: null, error: 'timeout' });
  } finally {
    await app.close();
  }
  await cleanup();
});

test('fail closed: a module that is missing, exports nothing or does not fit stops the start', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const missing = join(dir, 'nothing.mjs');
    await assert.rejects(createApp({ env: { BATTUTA_HOME: join(dir, 'h1'), CLAUDE_CONFIG_DIR: join(dir, 'c'), PATH: process.env.PATH, BATTUTA_EXTENSION: missing }, port: 0, webRoot: dir, engine: new FakeEngine() }), /extension: cannot load/);

    const bare = join(dir, 'bare.mjs');
    await writeFile(bare, 'export const other = 1;\n');
    await assert.rejects(createApp({ env: { BATTUTA_HOME: join(dir, 'h2'), CLAUDE_CONFIG_DIR: join(dir, 'c'), PATH: process.env.PATH, BATTUTA_EXTENSION: bare }, port: 0, webRoot: dir, engine: new FakeEngine() }), /does not export createExtension/);

    const empty = join(dir, 'empty.mjs');
    await writeFile(empty, 'export function createExtension() { return {}; }\n');
    await assert.rejects(createApp({ env: { BATTUTA_HOME: join(dir, 'h3'), CLAUDE_CONFIG_DIR: join(dir, 'c'), PATH: process.env.PATH, BATTUTA_EXTENSION: empty }, port: 0, webRoot: dir, engine: new FakeEngine() }), /has no tenancy/);

    const broken = join(dir, 'broken.mjs');
    await writeFile(broken, 'export function createExtension() { throw new Error("boom"); }\n');
    await assert.rejects(createApp({ env: { BATTUTA_HOME: join(dir, 'h4'), CLAUDE_CONFIG_DIR: join(dir, 'c'), PATH: process.env.PATH, BATTUTA_EXTENSION: broken }, port: 0, webRoot: dir, engine: new FakeEngine() }), /createExtension failed: boom/);

    // Every shape the contract asks for is checked, and `/api/` is not optional.
    const ten = `const me = { id: 'p1', name: 'Ana' };\nconst tenancy = { identity: { current: () => me }, data: { forPrincipal: () => ctx.env.EXT_HOME }, launcher: { launch: async () => ({ code: 0 }) }, audit: { record: () => {} } };`;
    const shapes: [string, string, RegExp][] = [
      ['string.mjs', '"no"', /did not return an object/],
      ['auth.mjs', '{ tenancy, auth: {} }', /auth without people/],
      ['admin.mjs', '{ tenancy, auth: { people: async () => null, administers: true } }', /auth.administers that is not a function/],
      ['routes.mjs', '{ tenancy, routes: {} }', /routes that are not an array/],
      ['outside.mjs', '{ tenancy, routes: [{ method: "GET", path: "/hello", access: "public", handler() {} }] }', /outside \/api\//],
      ['access.mjs', '{ tenancy, routes: [{ method: "GET", path: "/api/x", access: "nope", handler() {} }] }', /unknown access/],
      ['handler.mjs', '{ tenancy, routes: [{ method: "GET", path: "/api/x", access: "public" }] }', /without a handler/],
      ['state.mjs', '{ tenancy, state: 5 }', /state that is not a function/],
      ['shutdown.mjs', '{ tenancy, shutdown: 5 }', /shutdown that is not a function/],
    ];
    let n = 5;
    for (const [name, body, re] of shapes) {
      const file = join(dir, name);
      await writeFile(file, `export function createExtension(ctx) {\n${ten}\nreturn ${body};\n}\n`);
      await assert.rejects(createApp({ env: { HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, `h${n++}`), CLAUDE_CONFIG_DIR: join(dir, 'c'), PATH: process.env.PATH, BATTUTA_EXTENSION: file, EXT_HOME: join(dir, 'people', 'p1') }, port: 0, webRoot: dir, engine: new FakeEngine() }), re, name);
    }
  } finally {
    await cleanup();
  }
});

/** The state block may be written three ways: the page must survive all of them. */
test('state may be async, a plain object or throw: /api/state always answers', async () => {
  const { dir, cleanup } = await tempDir();
  const ten = `const me = { id: 'p1', name: 'Ana' };\nconst tenancy = { identity: { current: () => me }, data: { forPrincipal: () => ctx.env.EXT_HOME }, launcher: { launch: async () => ({ code: 0 }) }, audit: { record: () => {} } };`;
  const quiet = console.error;
  const said: string[] = [];
  console.error = (...a: unknown[]) => { if (String(a[0]).startsWith('extension state:')) said.push(String(a[0])); };
  try {
    const cases: [string, string, boolean][] = [['async', 'async () => ({ block: "async" })', true], ['object', '() => ({ block: "object" })', true], ['throw', '() => { throw new Error("state boom"); }', false]];
    let n = 0;
    for (const [name, state, block] of cases) {
      const file = join(dir, `${name}.mjs`);
      await writeFile(file, `export function createExtension(ctx) {\n${ten}\nreturn { tenancy, state: ${state} };\n}\n`);
      const app = await createApp({ env: { HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, `home-${n}`), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_EXTENSION: file, EXT_HOME: join(dir, 'people', `p${n++}`) }, port: 0, webRoot: dir, engine: new FakeEngine() });
      try {
        const base = `http://127.0.0.1:${app.port}`;
        const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
        const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
        const res = await fetch(`${base}/api/state`, { headers: { 'x-battuta-session': session } });
        assert.equal(res.status, 200, name);
        const got = (await res.json()) as Record<string, unknown>;
        assert.equal('block' in got, block, name);
      } finally {
        await app.close();
      }
    }
    assert.equal(said.length, 1);
  } finally {
    console.error = quiet;
    await cleanup();
  }
});

/**
 * `people` that does not know the request: anonymous in the audit, and nothing of the core's;
 * the master token still signs as `server`.
 */
test('people that does not know the request leaves it anonymous and gets a 404; the master token is server', async () => {
  const { dir, cleanup } = await tempDir();
  const module = `
import { appendFile } from 'node:fs/promises';
export async function createExtension(ctx) {
  const { EXT_HOME, EXT_AUDIT } = ctx.env;
  const me = { id: 'p1', name: 'Ana' };
  return {
    tenancy: { identity: { current: () => me }, data: { forPrincipal: () => EXT_HOME }, launcher: { launch: async () => ({ code: 0 }) }, audit: { record: (e) => appendFile(EXT_AUDIT, JSON.stringify(e) + '\\n') } },
    auth: { people: async () => null, onePersonSignIn: true },
  };
}
`;
  const { env, audit } = await setup(dir, module);
  const app = await createApp({ env, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    assert.equal((await fetch(`${base}/api/state`, { headers: { 'x-battuta-session': session } })).status, 404);
    const eventsNow = async () => (await lines(audit)).map((l) => JSON.parse(l) as { principal: string; action: string });
    await until(async () => (await eventsNow()).some((e) => e.action === 'GET /api/state'));
    const events = await eventsNow();
    assert.ok(events.some((e) => e.action === 'GET /api/state' && e.principal === 'anonymous'), JSON.stringify(events));
    assert.ok(events.some((e) => e.action === 'POST /api/open-code' && e.principal === 'server'), JSON.stringify(events));
  } finally {
    await app.close();
    await cleanup();
  }
});

/** A sign-in lookup that hangs is inside the audit's cap, and the door's: closed, not hung. */
test('an extension whose people never answers cannot hang a signed request: the 2 s cap applies, and it is a 404', async () => {
  const { dir, cleanup } = await tempDir();
  const module = `
export async function createExtension(ctx) {
  const me = { id: 'p1', name: 'Ana' };
  return {
    tenancy: { identity: { current: () => me }, data: { forPrincipal: () => ctx.env.EXT_HOME }, launcher: { launch: async () => ({ code: 0 }) }, audit: { record: () => {} } },
    auth: { people: () => new Promise(() => {}), onePersonSignIn: true },
  };
}
`;
  const { env } = await setup(dir, module);
  const app = await createApp({ env, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  const real = console.error;
  console.error = (...a: unknown[]) => { if (!String(a[0]).startsWith('audit:')) real(...a); };
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const t0 = Date.now();
    const res = await fetch(`${base}/api/state`, { headers: { 'x-battuta-session': session } });
    const ms = Date.now() - t0;
    assert.equal(res.status, 404);
    assert.ok(ms < 5000, `waited ${ms} ms`);
  } finally {
    console.error = real;
    await app.close();
    await cleanup();
  }
});

/** The server's files stay in BATTUTA_HOME; only the person's data goes in forPrincipal. */
test('with an extension the server keeps token and settings; the person root keeps only their data', async () => {
  const { dir, cleanup } = await tempDir();
  const { env } = await setup(dir);
  const app = await createApp({ env, port: 0, webRoot: dir, engine: new FakeEngine() });
  try {
    const server = join(dir, 'home');
    const person = join(dir, 'people', 'p1');
    await stat(join(server, 'token'));
    await stat(join(server, 'settings.json'));
    await assert.rejects(stat(join(person, 'token')), { code: 'ENOENT' });
    await assert.rejects(stat(join(person, 'settings.json')), { code: 'ENOENT' });
    await stat(join(person, 'library'));
  } finally {
    await app.close();
    await cleanup();
  }
});

test('detached roots: the server and the people root are forbidden; the same root adds nothing', () => {
  assert.deepEqual(detachedRoots('/srv/people/p1', '/srv/server'), [resolve('/srv/server'), resolve('/srv/people')]);
  assert.deepEqual(detachedRoots('/Users/ana/.battuta', '/Users/ana/.battuta'), []);
});
