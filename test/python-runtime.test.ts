import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { chmod, mkdir, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { PythonRuntime, PYTHON_RELEASE, pythonPlatform, type PythonRelease, type PythonRuntimeOptions } from '../src/system/python/index.ts';
import { removeTree } from '../src/system/python/extract-tree.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { tarGzOf, type TarItem } from './archive-fixtures.ts';

/**
 * The Python Battuta brings (plan of Flujos, §3 and P1): downloaded from its pinned release the first
 * time it is needed, checked by size and sha256, taken out as a tree that must be exactly the pinned
 * one, kept read-only in the server's folder, and checked whole (not only the interpreter) before each
 * use. Nothing here reaches the internet: a local server serves test packages.
 */
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const posix = process.platform !== 'win32';
const VERSION_DIR = '3.13.18-20990101';

const interpreter = Buffer.from('#!/bin/sh\necho 3.13.18\n');
const items: TarItem[] = [
  { name: 'python/bin/python3.13', data: interpreter, mode: 0o775 },
  ...(posix ? [{ name: 'python/bin/python3', type: '2', linkname: 'python3.13' }] : []),
  { name: 'python/lib/python3.13/os.py', data: Buffer.from('# os\n'), mode: 0o664 },
  { name: 'python/lib/python3.13/encodings/__init__.py', data: Buffer.from('# encodings\n'), mode: 0o664 },
];
const tgz = tarGzOf(items);

/** The tree's list as the release pins it, worked out here on its own: every path, by path. */
function treeOf(list: TarItem[]): string {
  const rows = new Map<string, unknown[]>();
  for (const it of list) {
    const parts = it.name.split('/');
    for (let i = 1; i < parts.length; i++) { const p = parts.slice(0, i).join('/'); if (!rows.has(p)) rows.set(p, [p, 'd', 0, '']); }
    rows.set(it.name, it.type === '2' ? [it.name, 'l', 0, it.linkname] : [it.name, 'f', it.data!.length, sha(it.data!)]);
  }
  return sha(Buffer.from([...rows.keys()].sort().map((k) => `${JSON.stringify(rows.get(k))}\n`).join('')));
}

const release = (archive = tgz, list = items, over: Partial<PythonRelease['assets'][string]> = {}): PythonRelease => ({
  version: '3.13.18', build: '20990101', base: 'https://github.com/example/python/releases/download/20990101',
  assets: { 'test-os': {
    file: 'cpython-test.tar.gz', size: archive.length, sha256: sha(archive), files: list.length,
    bytes: list.reduce((s, i) => s + (i.data?.length ?? 0), 0), tree: treeOf(list), exe: 'python/bin/python3.13', ...over,
  } },
});

/** A local server for the release's files: what it was asked, and the network as the runtime sees it. */
async function releaseServer(body: () => Buffer, o: { delayMs?: number; cutAt?: number } = {}) {
  const asked: string[] = [];
  const server: Server = createServer((req, res) => {
    asked.push(req.url ?? '');
    setTimeout(() => {
      const b = body();
      res.writeHead(200, { 'content-length': String(b.length), 'content-type': 'application/octet-stream' });
      if (o.cutAt !== undefined) { res.write(b.subarray(0, o.cutAt)); setTimeout(() => res.destroy(), 20); return; }
      res.end(b);
    }, o.delayMs ?? 0);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  // GitHub's address, as the runtime asks for it, served from here.
  const fetch = (url: string, init?: RequestInit) => globalThis.fetch(`http://127.0.0.1:${port}${new URL(url).pathname}`, init);
  return { fetch, asked, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

/** Windows here has no shell script to run: what the interpreter says is given. */
const probe = posix ? {} : { probe: async () => '3.13.18' };

async function world(o: Partial<PythonRuntimeOptions> & { body?: () => Buffer; cutAt?: number; delayMs?: number } = {}) {
  const t = await tempDir();
  const srv = await releaseServer(o.body ?? (() => tgz), { ...(o.cutAt !== undefined ? { cutAt: o.cutAt } : {}), ...(o.delayMs !== undefined ? { delayMs: o.delayMs } : {}) });
  const make = (more: Partial<PythonRuntimeOptions> = {}) => new PythonRuntime({ home: t.dir, release: release(), platform: 'test-os', fetch: srv.fetch, ...probe, ...o, ...more });
  const base = join(t.dir, 'runtimes', 'python');
  const dir = join(base, VERSION_DIR);
  return {
    home: t.dir, base, dir, tree: join(dir, 'tree'), srv, make,
    cleanup: async () => { await srv.close(); await removeTree(join(t.dir, 'runtimes')); await t.cleanup(); },
  };
}

/**
 * A file of the tree changed by hand (it is read-only, as Battuta leaves it), and its folder's and its
 * own modes put back after: only what changed in it can tell.
 */
async function tamper(file: string, write: () => Promise<void>) {
  const folder = join(file, '..');
  // On Windows too: there a mode without write is the file's read-only mark, which refuses the write.
  const before = { folder: (await stat(folder)).mode & 0o7777, file: (await stat(file)).mode & 0o7777 };
  await chmod(folder, 0o700);
  await chmod(file, 0o600);
  await write();
  await chmod(file, before.file).catch(() => {});
  await chmod(folder, before.folder);
}

test('the release: Python 3.13 for the eight systems, each package measured and its tree pinned', () => {
  assert.match(PYTHON_RELEASE.version, /^3\.13\.\d+$/);
  assert.match(PYTHON_RELEASE.build, /^\d{8}$/);
  assert.equal(PYTHON_RELEASE.base, `https://github.com/astral-sh/python-build-standalone/releases/download/${PYTHON_RELEASE.build}`);
  assert.deepEqual(Object.keys(PYTHON_RELEASE.assets).sort(), ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-arm64-musl', 'linux-x64', 'linux-x64-musl', 'windows-arm64', 'windows-x64']);
  for (const [k, a] of Object.entries(PYTHON_RELEASE.assets)) {
    assert.match(a!.sha256, /^[0-9a-f]{64}$/, k);
    assert.match(a!.tree, /^[0-9a-f]{64}$/, k);
    assert.ok(a!.file.startsWith(`cpython-${PYTHON_RELEASE.version}+${PYTHON_RELEASE.build}-`) && a!.file.endsWith('-install_only_stripped.tar.gz'), k);
    assert.ok(a!.size > 15_000_000 && a!.bytes > a!.size && a!.files > 1000, k);
    assert.equal(a!.exe, k.startsWith('windows') ? 'python/python.exe' : 'python/bin/python3.13', k);
  }
  assert.equal(pythonPlatform('freebsd', 'x64', false), null, 'no package for it');
  assert.equal(pythonPlatform('linux', 'x64', true), 'linux-x64-musl');
});

test('the first use downloads, takes out and checks it; the next ones and a restart use it without downloading', async () => {
  const w = await world();
  try {
    const states: string[] = [];
    const r = w.make({ onChange: (s) => states.push(s.state) });
    assert.equal(r.status().state, 'absent');
    const [p1, p2] = await Promise.all([r.ensure(), r.ensure()]);
    assert.equal(p1, p2);
    assert.equal(p1, join(w.tree, 'python', 'bin', 'python3.13'));
    assert.deepEqual(w.srv.asked, ['/example/python/releases/download/20990101/cpython-test.tar.gz']);
    assert.deepEqual(states, ['downloading', 'ready']);
    const s = r.status();
    assert.equal(s.state === 'ready' && s.version, '3.13.18');
    assert.deepEqual(await readdir(w.dir), ['tree'], 'no package nor half folder left');
    assert.deepEqual((await readdir(w.tree)).sort(), ['python', 'tree.txt']);
    if (posix) {
      for (const d of [join(w.home, 'runtimes'), w.base, w.dir]) assert.equal((await stat(d)).mode & 0o777, 0o700, d);
      assert.equal((await stat(p1)).mode & 0o777, 0o500);
      assert.equal((await stat(join(w.tree, 'python/lib/python3.13/os.py'))).mode & 0o777, 0o400);
    }
    assert.equal(await r.ensure(), p1);
    assert.equal(await w.make().ensure(), p1, 'a restart checks it and downloads nothing');
    assert.equal(w.srv.asked.length, 1);
  } finally { await w.cleanup(); }
});

test('a package whose sha256 or size is not the pinned one: failed, said why, nothing kept', async () => {
  // The same size and the same tree inside, other bytes (gzip's time field): only its sha256 tells.
  const other = Buffer.from(tgz);
  other.writeUInt32LE(other.readUInt32LE(4) ^ 0x5a5a5a5a, 4);
  const w = await world({ body: () => other });
  try {
    const r = w.make();
    await assert.rejects(r.ensure(), /^Error: sha256/);
    const s = r.status();
    assert.equal(s.state === 'failed' && s.reason, 'damaged');
    assert.deepEqual(await readdir(w.dir), []);
  } finally { await w.cleanup(); }
  // The same bytes, a size that is not the pinned one.
  const v = await world();
  try {
    await assert.rejects(v.make({ release: release(tgz, items, { size: tgz.length + 1 }) }).ensure(), /size/);
    assert.deepEqual(await readdir(v.dir), []);
  } finally { await v.cleanup(); }
});

test('a package that is the pinned one but whose tree is not: refused, nothing moved into place', async () => {
  const w = await world();
  try {
    const r = w.make({ release: release(tgz, items, { tree: 'f'.repeat(64) }) });
    await assert.rejects(r.ensure(), /taken out is not the pinned one/);
    assert.equal((r.status() as { reason?: string }).reason, 'damaged');
    assert.deepEqual(await readdir(w.dir), []);
  } finally { await w.cleanup(); }
});

test('a download cut halfway: failed, nothing kept; the next try downloads it whole', async () => {
  let cut = true;
  const t = await tempDir();
  const srv = await releaseServer(() => tgz);
  const half = await releaseServer(() => tgz, { cutAt: Math.floor(tgz.length / 2) });
  try {
    const fetch = (u: string, i?: RequestInit) => (cut ? half.fetch(u, i) : srv.fetch(u, i));
    const r = new PythonRuntime({ home: t.dir, release: release(), platform: 'test-os', fetch, ...probe });
    await assert.rejects(r.ensure());
    assert.equal(r.status().state, 'failed');
    assert.deepEqual(await readdir(join(t.dir, 'runtimes', 'python', VERSION_DIR)), []);
    cut = false;
    await r.ensure();
    assert.equal(r.status().state, 'ready');
  } finally { await srv.close(); await half.close(); await removeTree(join(t.dir, 'runtimes')); await t.cleanup(); }
});

test('what a process cut halfway left (a package, a half tree, an old version) is swept at start; nothing else is touched', async () => {
  const w = await world();
  try {
    await mkdir(join(w.dir, '.x-abc.part', 'python', 'lib'), { recursive: true, mode: 0o700 });
    await writeFile(join(w.dir, '.x-abc.part', 'python', 'lib', 'half.py'), 'half');
    if (posix) await chmod(join(w.dir, '.x-abc.part', 'python'), 0o500);
    await writeFile(join(w.dir, '.dl-abc.part'), 'half');
    await mkdir(join(w.base, '3.13.1-20250101', 'tree'), { recursive: true, mode: 0o700 });
    if (posix) await chmod(join(w.base, '3.13.1-20250101', 'tree'), 0o500);
    await writeFile(join(w.base, 'notes.txt'), 'someone\'s');
    const r = w.make();
    await r.peek();
    assert.equal(r.status().state, 'absent', 'a half tree is not Python');
    await r.sweep();
    assert.deepEqual((await readdir(w.base)).sort(), [VERSION_DIR, 'notes.txt']);
    assert.deepEqual(await readdir(w.dir), []);
    await r.ensure();
    assert.equal(r.status().state, 'ready');
  } finally { await w.cleanup(); }
});

test('two processes at once: one download, one tree, both ready', async () => {
  const w = await world({ delayMs: 150 });
  try {
    const alive = new Set([101, 202]);
    const identity = { startOf: async (pid: number) => (alive.has(pid) ? `start-${pid}` : null), bootId: async () => 'boot-1' };
    const a = w.make({ identity, pid: 101, pollMs: 20 });
    const b = w.make({ identity, pid: 202, pollMs: 20 });
    const [pa, pb] = await Promise.all([a.ensure(), b.ensure()]);
    assert.equal(pa, pb);
    assert.equal(w.srv.asked.length, 1, 'downloaded once');
    assert.equal(a.status().state, 'ready');
    assert.equal(b.status().state, 'ready');
    assert.deepEqual((await readdir(w.base)).filter((n) => n.startsWith('.')), [], 'no lock left behind');
  } finally { await w.cleanup(); }
});

test('the interpreter changed after it was checked: downloaded again before use', async () => {
  const w = await world();
  try {
    const r = w.make();
    const exe = await r.ensure();
    await tamper(exe, () => writeFile(exe, Buffer.from('#!/bin/sh\necho 3.13.99\n')));
    assert.equal(await r.ensure(), exe);
    assert.ok((await readFile(exe)).equals(interpreter), 'the pinned one again');
    assert.equal(w.srv.asked.length, 2);
  } finally { await w.cleanup(); }
});

test('a new download does not take the tree away while a step uses it: it waits for the step to end', async () => {
  const w = await world();
  try {
    const r = w.make();
    let release!: () => void;
    const held = new Promise<void>((res) => { release = res; });
    let stepSaw = '';
    const step = r.use(async (exe) => { await held; stepSaw = (await readFile(exe)).toString(); });
    await until(() => w.srv.asked.length === 1 && r.status().state === 'ready', 'the first download');
    const exe = (r.status() as { path: string }).path;
    await tamper(exe, () => writeFile(exe, Buffer.from('#!/bin/sh\necho 3.13.99\n')));
    let again = false;
    const second = r.use(async () => { again = true; });
    // The second use finds the tree changed and downloads it again, but only once the first step is done.
    await new Promise((res) => setTimeout(res, 300));
    assert.equal(again, false, 'the second step ran while the first held the tree');
    assert.ok(existsSync(exe), 'the tree was taken away under a running step');
    release();
    await step;
    await second;
    assert.equal(again, true);
    assert.match(stepSaw, /3\.13\.99/, 'the first step kept the tree it had');
    assert.ok((await readFile(exe)).equals(interpreter), 'the pinned one again after it');
  } finally { await w.cleanup(); }
});

test('a .py of the library changed (same size), or opened to others: downloaded again before use', async () => {
  const w = await world();
  try {
    const r = w.make();
    await r.ensure();
    const os = join(w.tree, 'python/lib/python3.13/os.py');
    await tamper(os, () => writeFile(os, '# oz\n'));
    await r.ensure();
    assert.equal(await readFile(os, 'utf8'), '# os\n');
    assert.equal(w.srv.asked.length, 2);
    if (posix) {
      await chmod(os, 0o444 | 0o002);
      await r.ensure();
      assert.equal(w.srv.asked.length, 3, 'writable by others: not used');
    }
  } finally { await w.cleanup(); }
});

test('a file more in the tree (a sitecustomize.py, a .pth), one missing, or its list changed: downloaded again', async () => {
  const w = await world();
  try {
    const r = w.make();
    await r.ensure();
    const lib = join(w.tree, 'python/lib/python3.13');
    await tamper(join(lib, 'os.py'), () => writeFile(join(lib, 'sitecustomize.py'), 'import evil\n'));
    await r.ensure();
    assert.deepEqual((await readdir(lib)).sort(), ['encodings', 'os.py'], 'the extra file is gone');
    assert.equal(w.srv.asked.length, 2);
    await tamper(join(lib, 'encodings', '__init__.py'), async () => { await chmod(join(lib, 'encodings'), 0o700).catch(() => {}); await writeFile(join(lib, 'encodings', 'x.pth'), 'import evil\n'); });
    await r.ensure();
    assert.equal(w.srv.asked.length, 3, 'deeper too');
    await tamper(join(lib, 'os.py'), () => import('node:fs/promises').then((f) => f.rm(join(lib, 'os.py'))));
    await r.ensure();
    assert.equal(w.srv.asked.length, 4, 'one missing');
    const list = join(w.tree, 'tree.txt');
    await tamper(list, () => writeFile(list, '[]\n'));
    await r.ensure();
    assert.equal(w.srv.asked.length, 5, 'its list is the pinned one or nothing');
    // A file changed and the list rewritten to match it: the tree agrees with its list, the list is not the pinned one.
    const os = join(lib, 'os.py');
    const matching = (await readFile(list, 'utf8')).replace(sha(Buffer.from('# os\n')), sha(Buffer.from('# oz\n')));
    assert.notEqual(matching, await readFile(list, 'utf8'));
    await tamper(os, () => writeFile(os, '# oz\n'));
    await tamper(list, () => writeFile(list, matching));
    await r.ensure();
    assert.equal(await readFile(os, 'utf8'), '# os\n');
    assert.equal(w.srv.asked.length, 6, 'a list rewritten to match a changed file is not believed');
  } finally { await w.cleanup(); }
});

test('its folder must be Battuta\'s own: one others can write, or a link, is not used and nothing is downloaded', { skip: !posix }, async () => {
  const w = await world();
  try {
    await mkdir(w.base, { recursive: true, mode: 0o700 });
    await chmod(w.base, 0o777);
    const r = w.make();
    await assert.rejects(r.ensure(), /folder/);
    assert.equal((r.status() as { reason?: string }).reason, 'folder');
    assert.equal(w.srv.asked.length, 0);
    await chmod(w.base, 0o700);
  } finally { await w.cleanup(); }
  const v = await world();
  try {
    await mkdir(join(v.home, 'elsewhere'), { mode: 0o700 });
    await symlink(join(v.home, 'elsewhere'), join(v.home, 'runtimes'));
    await assert.rejects(v.make().ensure(), /folder/);
    assert.equal(v.srv.asked.length, 0);
  } finally { await v.cleanup(); }
});

test('a disk without room: «disk», nothing downloaded and nothing left', async () => {
  const w = await world({ freeSpace: async () => 1000 });
  try {
    const r = w.make();
    await assert.rejects(r.ensure(), /ENOSPC/);
    assert.equal((r.status() as { reason?: string }).reason, 'disk');
    assert.equal(w.srv.asked.length, 0);
    assert.deepEqual(await readdir(w.dir), []);
  } finally { await w.cleanup(); }
});

test('a system with no package: unsupported, nothing downloaded', async () => {
  const w = await world();
  try {
    for (const platform of [null, 'freebsd-x64']) {
      const r = w.make({ platform });
      assert.equal(r.status().state, 'unsupported');
      await assert.rejects(r.ensure(), /unsupported/);
    }
    assert.equal(w.srv.asked.length, 0);
  } finally { await w.cleanup(); }
});

test('a volume that does not let programs run, or an interpreter that says another version: not kept, said why', async () => {
  const w = await world({ probe: async () => { throw Object.assign(new Error('spawn EACCES'), { code: 'EACCES' }); } });
  try {
    const r = w.make();
    await assert.rejects(r.ensure());
    assert.equal((r.status() as { reason?: string }).reason, 'noexec');
    assert.deepEqual(await readdir(w.dir), []);
  } finally { await w.cleanup(); }
  const v = await world({ probe: async () => '3.12.0' });
  try {
    const r = v.make();
    await assert.rejects(r.ensure(), /3\.12\.0/);
    assert.equal((r.status() as { reason?: string }).reason, 'damaged');
    assert.deepEqual(await readdir(v.dir), []);
  } finally { await v.cleanup(); }
});

test('after a restart, a tree already there and whole is «ready» without downloading anything', async () => {
  const w = await world();
  try {
    await w.make().ensure();
    const again = w.make();
    await again.peek();
    assert.equal(again.status().state, 'ready');
    assert.equal(w.srv.asked.length, 1);
  } finally { await w.cleanup(); }
});

test('looking (Estado, the start\'s sweep) makes no folder where Python was never downloaded', async () => {
  const w = await world();
  try {
    const r = w.make();
    await r.sweep();
    await r.peek();
    assert.equal(r.status().state, 'absent');
    assert.deepEqual(await readdir(w.home), []);
  } finally { await w.cleanup(); }
});
