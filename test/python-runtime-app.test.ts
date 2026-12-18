import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { removeTree } from '../src/system/python/extract-tree.ts';
import type { PythonRelease } from '../src/system/python/index.ts';
import type { PythonRuntimeView } from '../src/shared/api.ts';
import { tarGzOf, type TarItem } from './archive-fixtures.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * The Python of the routines' steps of code in the whole Battuta: Estado reads its state and
 * «Descargar ahora» downloads it, only with Rutinas on; never its path on disk; what a process cut
 * halfway left is swept at start. A made-up release, served by a fake network.
 */
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const items: TarItem[] = [
  { name: 'python/bin/python3.13', data: Buffer.from('#!/bin/sh\necho 3.13.18\n'), mode: 0o775 },
  { name: 'python/lib/python3.13/os.py', data: Buffer.from('# os\n'), mode: 0o664 },
];
const tgz = tarGzOf(items);
const tree = sha(Buffer.from(['python', 'python/bin', 'python/lib', 'python/lib/python3.13'].map((p) => `${JSON.stringify([p, 'd', 0, ''])}\n`)
  .concat(items.map((i) => `${JSON.stringify([i.name, 'f', i.data!.length, sha(i.data!)])}\n`)).sort().join('')));
const release: PythonRelease = {
  version: '3.13.18', build: '20990101', base: 'https://github.com/example/python/releases/download/20990101',
  assets: { 'test-os': { file: 'cpython-test.tar.gz', size: tgz.length, sha256: sha(tgz), files: items.length, bytes: items.reduce((s, i) => s + i.data!.length, 0), tree, exe: 'python/bin/python3.13' } },
};

async function start(home?: string) {
  const { dir, cleanup } = await tempDir();
  const net = { asked: 0 };
  const fetch = async () => { net.asked++; return new Response(new Uint8Array(tgz), { status: 200, headers: { 'content-length': String(tgz.length) } }); };
  const battutaHome = home ?? join(dir, 'home');
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: battutaHome, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine(),
    pythonDownload: { release, platform: 'test-os', fetch, ...(process.platform === 'win32' ? { probe: async () => '3.13.18' } : {}) },
  });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await globalThis.fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await globalThis.fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  return {
    home: battutaHome, net,
    get: (p: string) => globalThis.fetch(`${base}${p}`, { headers: h }),
    post: (p: string, b: unknown) => globalThis.fetch(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(b) }),
    stop: async (keep = false) => { await app.close(); if (!keep) { await removeTree(join(battutaHome, 'runtimes')); await cleanup(); } },
  };
}

test('Estado: absent, then «Descargar ahora» to ready; never its path on disk', async () => {
  const s = await start();
  try {
    assert.equal((await s.post('/api/modules', { id: 'routines', on: true })).ok, true);
    const first = await s.get('/api/routines/python');
    assert.equal(first.status, 200);
    const { steps, ...absent } = await first.json() as PythonRuntimeView;
    assert.deepEqual(absent, { state: 'absent', version: '3.13.18' });
    // Whether this computer encloses the steps of code: fully, in part (macOS) or not at all; before Python, what the system says.
    assert.ok(['full', 'partial', 'none'].includes(String(steps?.coverage)), JSON.stringify(steps));
    if (process.platform === 'darwin') assert.notEqual(steps?.coverage, 'full');
    assert.equal(s.net.asked, 0, 'nothing downloaded by looking');
    const asked = await s.post('/api/routines/python/download', {});
    assert.equal(asked.status, 202);
    const v = await until(async () => { const got = await (await s.get('/api/routines/python')).json() as PythonRuntimeView; return got.state === 'ready' && got; }, 'Python ready');
    assert.deepEqual({ ...v, steps: undefined }, { state: 'ready', version: '3.13.18', steps: undefined });
    // The Python of this test is a shell script that cannot prove the enclosure: never said to enclose.
    assert.equal(v.steps?.coverage, 'none');
    assert.ok(!JSON.stringify(v).includes(s.home), 'no path');
    assert.equal(s.net.asked, 1);
  } finally { await s.stop(); }
});

test('with Rutinas off: neither its state nor «Descargar ahora» answer, and nothing is downloaded', async () => {
  const s = await start();
  try {
    assert.equal((await s.post('/api/modules', { id: 'routines', on: false })).ok, true);
    assert.deepEqual(await (await s.get('/api/routines/python')).json(), { error: 'module_disabled', module: 'routines' });
    assert.equal((await s.post('/api/routines/python/download', {})).status, 404);
    assert.equal(s.net.asked, 0);
  } finally { await s.stop(); }
});

test('at start, what a process cut halfway left is swept, and a whole tree is «ready» after a restart', async () => {
  const t = await tempDir();
  const home = join(t.dir, 'home');
  try {
    const one = await start(home);
    await one.post('/api/modules', { id: 'routines', on: true });
    await one.post('/api/routines/python/download', {});
    await until(async () => ((await (await one.get('/api/routines/python')).json()) as PythonRuntimeView).state === 'ready', 'Python ready');
    await one.stop(true);
    const dir = join(home, 'runtimes', 'python', '3.13.18-20990101');
    await mkdir(join(dir, '.x-cut.part', 'python'), { recursive: true, mode: 0o700 });
    await writeFile(join(dir, '.dl-cut.part'), 'half');
    const two = await start(home);
    try {
      assert.deepEqual(await readdir(dir), ['tree']);
      const { steps: _steps, ...ready } = await (await two.get('/api/routines/python')).json() as PythonRuntimeView;
      assert.deepEqual(ready, { state: 'ready', version: '3.13.18' });
      assert.equal(two.net.asked, 0, 'nothing downloaded again');
    } finally { await two.stop(true); }
  } finally { await removeTree(join(home, 'runtimes')); await t.cleanup(); }
});
