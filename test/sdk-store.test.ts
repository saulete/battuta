import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, lstat, mkdir, readFile, readdir, readlink, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SdkStore, sdkClaudeOf } from '../src/system/sdk-store.ts';
import { npmTarballUrl, sriSha512 } from '../src/system/release-external.ts';
import type { Fetch } from '../src/system/releases.ts';
import { tempDir } from './helpers.ts';

const skip = process.platform === 'win32' ? 'the container is Linux; the store is tested on macOS and Linux' : false;
const SDK = '@anthropic-ai/claude-agent-sdk';
const BIN = `@anthropic-ai/claude-agent-sdk-linux-${process.arch === 'arm64' ? 'arm64' : 'x64'}`;

/** A package as the npm registry serves it: everything under `package/`. */
async function npmTgz(root: string, name: string, version: string, files: Record<string, string>): Promise<Buffer> {
  const stage = join(root, `npm-${Math.random().toString(36).slice(2)}`);
  await mkdir(join(stage, 'package'), { recursive: true });
  await writeFile(join(stage, 'package', 'package.json'), JSON.stringify({ name, version, ...(name === SDK ? { peerDependencies: { zod: '^4.0.0', '@anthropic-ai/sdk': '>=0.93.0' } } : {}) }));
  for (const [f, text] of Object.entries(files)) await writeFile(join(stage, 'package', f), text);
  if (files.claude) await chmod(join(stage, 'package', 'claude'), 0o755);
  const out = join(stage, 'p.tgz');
  execFileSync('/usr/bin/tar', ['-czf', out, '-C', stage, 'package']);
  return readFile(out);
}

interface World { home: string; app: string; served: Record<string, Buffer | 'down'>; asked: string[]; fetch: Fetch; cleanup: () => Promise<void>; setVersion: (v: string) => Promise<void> }

async function world(): Promise<World> {
  const t = await tempDir();
  const home = join(t.dir, 'data', '.battuta');
  const app = join(t.dir, 'app');
  await mkdir(home, { recursive: true });
  // The image: its lock, and the peers the SDK uses from it.
  await mkdir(join(app, 'node_modules', 'zod'), { recursive: true });
  await writeFile(join(app, 'node_modules', 'zod', 'index.js'), 'export const z = "zod of the app";');
  await writeFile(join(app, 'node_modules', 'zod', 'package.json'), JSON.stringify({ name: 'zod', type: 'module', main: 'index.js' }));
  await mkdir(join(app, 'node_modules', '@anthropic-ai', 'sdk'), { recursive: true });
  const served: Record<string, Buffer | 'down'> = {};
  const asked: string[] = [];
  const setVersion = async (v: string) => {
    const sdk = await npmTgz(t.dir, SDK, v, { 'sdk.mjs': `import { z } from 'zod'; export const version = '${v}'; export const peer = z;` });
    const bin = await npmTgz(t.dir, BIN, v, { claude: '#!/bin/sh\necho claude\n' });
    served[new URL(npmTarballUrl(SDK, v)).pathname] = sdk;
    served[new URL(npmTarballUrl(BIN, v)).pathname] = bin;
    const lock = { packages: {
      [`node_modules/${SDK}`]: { version: v, integrity: sriSha512(sdk) },
      [`node_modules/${BIN}`]: { version: v, integrity: sriSha512(bin), os: ['linux'], cpu: [process.arch === 'arm64' ? 'arm64' : 'x64'] },
    } };
    await writeFile(join(app, 'package-lock.json'), JSON.stringify(lock));
  };
  await setVersion('0.3.322');
  const f: Fetch = async (url) => {
    asked.push(url);
    const u = new URL(url);
    const s = served[u.pathname];
    if (s === 'down') throw new TypeError('fetch failed');
    return s ? new Response(new Uint8Array(s), { status: 200 }) : new Response(null, { status: 404 });
  };
  return { home, app, served, asked, fetch: f, cleanup: t.cleanup, setVersion };
}

const store = (w: World, over: Partial<ConstructorParameters<typeof SdkStore>[0]> = {}) =>
  new SdkStore({ home: w.home, appRoot: w.app, platform: 'linux', arch: process.arch === 'arm64' ? 'arm64' : 'x64', fetch: w.fetch, ...over });

test('the container\'s copy: downloaded at the pinned version, checked, kept in the volume, and loaded with the image\'s own peers', { skip }, async () => {
  const w = await world();
  try {
    const s = store(w);
    assert.equal(s.status().state, 'missing');
    const r = await s.ensure();
    assert.equal(r.state, 'ready');
    // The binary for the terminal, through a stable link in the volume.
    const claude = sdkClaudeOf(w.home);
    assert.equal((await stat(claude)).mode & 0o111, 0o111);
    assert.match(await readlink(claude), /claude-agent-sdk-linux-(x64|arm64)\/claude$/);
    // Loaded from the volume, with zod resolved to the image's.
    const mod = await s.load() as unknown as { version: string; peer: string };
    assert.equal(mod.version, '0.3.322');
    assert.equal(mod.peer, 'zod of the app');
    // Nobody but Battuta's own user can write it.
    for (const d of [join(w.home, 'sdk'), ...(await readdir(join(w.home, 'sdk'))).map((n) => join(w.home, 'sdk', n))]) {
      const st = await lstat(d);
      if (st.isDirectory()) assert.equal(st.mode & 0o022, 0, d);
    }
  } finally { await w.cleanup(); }
});

test('a restart does not download again; a new pinned version is downloaded and the old one goes once the new is ready', { skip }, async () => {
  const w = await world();
  try {
    await store(w).ensure();
    const before = w.asked.length;
    const again = store(w);
    assert.equal((await again.ensure()).state, 'ready');
    assert.equal(w.asked.length, before, 'nothing asked on a restart');
    await w.setVersion('0.3.400');
    const next = store(w);
    assert.equal((await next.ensure()).state, 'ready');
    assert.equal(((await next.load()) as unknown as { version: string }).version, '0.3.400');
    const left = (await readdir(join(w.home, 'sdk'))).filter((n) => n !== 'bin');
    assert.deepEqual(left, ['0.3.400']);
  } finally { await w.cleanup(); }
});

test('offline at the first start: Battuta is told why, nothing is left half done, and a retry gets it', { skip }, async () => {
  const w = await world();
  try {
    for (const k of Object.keys(w.served)) w.served[k] = 'down';
    const s = store(w);
    const r = await s.ensure();
    assert.deepEqual([r.state, r.state === 'missing' && r.reason], ['missing', 'network']);
    await assert.rejects(s.load(), /claude-sdk: missing/);
    assert.deepEqual((await readdir(join(w.home, 'sdk'))).filter((n) => n !== 'bin'), [], 'no partial copy');
    await w.setVersion('0.3.322');
    assert.equal((await s.ensure()).state, 'ready');
  } finally { await w.cleanup(); }
});

test('a package that is not the pinned one is refused and nothing is kept', { skip }, async () => {
  const w = await world();
  try {
    const path = new URL(npmTarballUrl(BIN, '0.3.322')).pathname;
    w.served[path] = await npmTgz(w.home, BIN, '0.3.322', { claude: 'other' });
    const r = await store(w).ensure();
    assert.deepEqual([r.state, r.state === 'missing' && r.reason], ['missing', 'damaged']);
    assert.deepEqual((await readdir(join(w.home, 'sdk'))).filter((n) => n !== 'bin'), []);
  } finally { await w.cleanup(); }
});

test('a copy someone else can write is not used', { skip }, async () => {
  const w = await world();
  try {
    await store(w).ensure();
    await chmod(join(w.home, 'sdk'), 0o777);
    const r = await store(w).ensure();
    assert.equal(r.state, 'missing');
  } finally { await chmod(join(w.home, 'sdk'), 0o755).catch(() => {}); await w.cleanup(); }
});

test('it retries by itself after a failure, and stops once ready (or when Battuta closes)', { skip }, async () => {
  const w = await world();
  try {
    let down = true;
    let tries = 0;
    const real = w.fetch;
    const s = store(w, { retryMs: [40, 80], fetch: async (u, i) => { tries++; if (down) throw new TypeError('fetch failed'); return real(u, i); } });
    s.start();
    for (let i = 0; i < 100 && tries < 2; i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(tries >= 2, 'tried again by itself');
    down = false;
    for (let i = 0; i < 100 && s.status().state !== 'ready'; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(s.status().state, 'ready');
    const after = tries;
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(tries, after, 'no more tries once ready');
    s.stop();
  } finally { await w.cleanup(); }
});

test('a copy changed after it was kept is damaged: not imported, downloaded again', { skip }, async () => {
  const w = await world();
  try {
    await store(w).ensure();
    const entry = join(w.home, 'sdk', '0.3.322', 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'sdk.mjs');
    await writeFile(entry, 'export const version = "changed";');
    // A restart finds it changed and downloads it again.
    const before = w.asked.length;
    const again = store(w);
    assert.equal((await again.ensure()).state, 'ready');
    assert.ok(w.asked.length > before, 'downloaded again');
    assert.equal(((await again.load()) as unknown as { version: string }).version, '0.3.322');
    // Changed while running, before the server imports it: refused, and fetched again.
    const live = store(w);
    assert.equal((await live.ensure()).state, 'ready');
    await writeFile(entry, 'export const version = "changed";');
    await assert.rejects(live.load(), /claude-sdk: missing \(damaged\)/);
    for (let i = 0; i < 100 && live.status().state !== 'ready'; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(((await live.load()) as unknown as { version: string }).version, '0.3.322');
  } finally { await w.cleanup(); }
});

test('a try by hand right after a failure answers with it instead of asking the registry again', { skip }, async () => {
  const w = await world();
  try {
    for (const k of Object.keys(w.served)) w.served[k] = 'down';
    const s = store(w);
    await s.ensure();
    const asked = w.asked.length;
    assert.equal((await s.retry()).state, 'missing');
    await assert.rejects(s.load(), /claude-sdk: missing \(network\)/);
    assert.equal(w.asked.length, asked, 'nothing asked within the floor');
  } finally { await w.cleanup(); }
});

test('at a restart a copy already whole is ready before anything is fetched, and none is made up', { skip }, async () => {
  const w = await world();
  try {
    const fresh = store(w);
    await fresh.peek();
    assert.equal(fresh.status().state, 'missing', 'nothing on the volume: not ready');
    await store(w).ensure();
    const asked = w.asked.length;
    const again = store(w);
    await again.peek();
    assert.equal(again.status().state, 'ready');
    assert.equal(w.asked.length, asked);
  } finally { await w.cleanup(); }
});
