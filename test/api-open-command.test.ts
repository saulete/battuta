import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { PACKAGE_FILE } from '../src/system/packaged.ts';
import { tempDir } from './helpers.ts';
import type { Tenancy } from '../src/core/tenancy.ts';

/**
 * The command for the sign-in page rides on the public `GET /api/passkeys/available` that the
 * page already asks for. Its paths carry the system's user name and the page is seen before signing
 * in, so it goes only to a request from this machine — the check of «Mostrar en el Finder» — and
 * never on a server, in a container or with an extension.
 */
type Available = { enabled: boolean; registered: number; app: boolean; openCommand: { text: string; windows: boolean } | null };

/** A raw GET, so the test can set the headers fetch keeps to itself (Host). */
function get(port: number, headers: Record<string, string> = {}): Promise<Available> {
  return new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, path: '/api/passkeys/available', headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let s = '';
      res.on('data', (c) => { s += c; });
      res.on('end', () => { try { resolve(JSON.parse(s) as Available); } catch (e) { reject(e); } });
    });
    r.on('error', reject);
    r.end();
  });
}

async function start(dir: string, extraEnv: Record<string, string> = {}, o: { packaged?: boolean; tenancy?: Tenancy } = {}) {
  const code = join(dir, 'code');
  await mkdir(code, { recursive: true });
  if (o.packaged) await writeFile(join(code, PACKAGE_FILE), JSON.stringify({ version: '1.4.0', commit: 'abc', platform: 'darwin', arch: 'arm64' }));
  return createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8', ...extraEnv },
    port: 0, webRoot: dir, engine: new FakeEngine(), ...(o.tenancy ? { tenancy: o.tenancy } : {}),
    ...(o.packaged ? { selfUpdate: { checkout: code, git: async () => ({ ok: false, out: '', err: 'not-a-repo' }), handOver: async () => ({ ok: true, detail: '' }) } } : {}),
  });
}

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));

test('from this machine: the command with this node, this Battuta and its data folder', async () => {
  const { dir, cleanup } = await tempDir();
  const app = await start(dir);
  try {
    const a = await get(app.port);
    assert.ok(a.openCommand, 'sent to this machine');
    assert.equal(a.openCommand.windows, process.platform === 'win32');
    for (const part of [process.execPath, MAIN, join(dir, 'home')]) assert.ok(a.openCommand.text.includes(part), `${part} in ${a.openCommand.text}`);
    assert.ok(a.openCommand.text.includes('BATTUTA_HOME'));
    assert.ok(a.openCommand.text.endsWith(' open --print'));
    // The page's own requests say so: still this machine.
    assert.ok((await get(app.port, { 'sec-fetch-site': 'same-origin', origin: `http://127.0.0.1:${app.port}` })).openCommand);
    assert.ok((await get(app.port, { 'sec-fetch-site': 'none' })).openCommand);
  } finally { await app.close(); await cleanup(); }
});

test('not this machine for sure: through a proxy, another name, another site or another origin — no command', async () => {
  const { dir, cleanup } = await tempDir();
  const app = await start(dir);
  try {
    const cases: Record<string, string>[] = [
      { 'x-forwarded-for': '10.0.0.2' },
      { forwarded: 'for=10.0.0.2' },
      { 'x-real-ip': '10.0.0.2' },
      { host: `localhost:${app.port}` },
      { host: `evil.example:${app.port}` },
      { origin: 'https://evil.example' },
      { origin: `http://localhost:${app.port}` },
      { 'sec-fetch-site': 'cross-site' },
      { 'sec-fetch-site': 'same-site' },
    ];
    for (const h of cases) {
      // Some are refused before any route (another Host, a foreign Origin); the rest answer without it.
      const a = await get(app.port, h);
      assert.ok(!a.openCommand, JSON.stringify(h));
      assert.ok(!JSON.stringify(a).includes('open --print'), JSON.stringify(h));
    }
  } finally { await app.close(); await cleanup(); }
});

test('on a server or in a container: never, even from the same machine', async () => {
  const { dir, cleanup } = await tempDir();
  for (const env of [{ BATTUTA_PUBLIC_URL: 'https://battuta.example.com' }, { BATTUTA_CONTAINER: '1' }] as Record<string, string>[]) {
    const app = await start(dir, env);
    try { assert.equal((await get(app.port)).openCommand, null, JSON.stringify(env)); } finally { await app.close(); }
  }
  await cleanup();
});

test('with an extension (several people): never', async () => {
  const { dir, cleanup } = await tempDir();
  const file = join(dir, 'extension.mjs');
  await writeFile(file, `export async function createExtension(ctx) {
  const me = { id: 'p1', name: 'Ana' };
  return { tenancy: { identity: { current: () => me }, data: { forPrincipal: () => ctx.env.EXT_HOME }, launcher: { launch: async () => ({ code: 0 }) }, audit: { record: () => {} } } };
}`);
  const app = await start(dir, { BATTUTA_EXTENSION: file, EXT_HOME: join(dir, 'people', 'p1') });
  try { assert.equal((await get(app.port)).openCommand, null); } finally { await app.close(); await cleanup(); }
});

test('with a tenancy handed over in code (no extension module): never either', async () => {
  const { dir, cleanup } = await tempDir();
  const me = { id: 'p1', name: 'Ana' };
  const tenancy = { identity: { current: () => me }, data: { forPrincipal: () => join(dir, 'people', 'p1') }, launcher: { launch: async () => ({ code: 0 }) }, audit: { record: () => {} } } as unknown as Tenancy;
  const app = await start(dir, {}, { tenancy });
  try { assert.equal((await get(app.port)).openCommand, null); } finally { await app.close(); await cleanup(); }
});

test('a data folder with a line break: no command, never an escaped one', { skip: process.platform === 'win32' && 'Windows cannot name a folder with a line break: there is no such data folder' }, async () => {
  const { dir, cleanup } = await tempDir();
  const app = await start(dir, { BATTUTA_HOME: join(dir, 'ho\nme') });
  try { assert.equal((await get(app.port)).openCommand, null); } finally { await app.close(); await cleanup(); }
});

test('the packaged app: its stable entry in Applications; off its place, no command', { skip: process.platform === 'win32' ? 'the packaged app and its icon exist on macOS only' : false }, async () => {
  const { dir, cleanup } = await tempDir();
  const bundle = join(dir, 'Applications', 'Battuta.app');
  await mkdir(bundle, { recursive: true });
  const ok = await start(dir, { BATTUTA_APP: bundle }, { packaged: true });
  try {
    const c = (await get(ok.port)).openCommand;
    assert.ok(c?.text.includes(join(bundle, 'Contents', 'Resources', 'bin', 'battuta')), c?.text ?? 'no command');
    assert.ok(!c?.text.includes('main.ts'));
  } finally { await ok.close(); }
  const off = await start(dir, { BATTUTA_APP: '/private/var/folders/xy/T/AppTranslocation/1F2E/d/Battuta.app' }, { packaged: true });
  try { assert.equal((await get(off.port)).openCommand, null); } finally { await off.close(); }
  const bare = await start(dir, {}, { packaged: true });
  try { assert.equal((await get(bare.port)).openCommand, null, 'without its scripts: open it from its icon'); } finally { await bare.close(); await cleanup(); }
});
