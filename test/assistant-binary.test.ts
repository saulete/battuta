import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AssistantBinary, type BinaryRelease } from '../src/system/assistant-binary.ts';
import { platformKey } from '../src/system/download-place.ts';
import { OPENCODE_RELEASE } from '../src/system/opencode-release.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { tarGzOf, zipOf } from './archive-fixtures.ts';

/**
 * An assistant's program, downloaded the first time it is used: from its pinned release, the
 * archive and its executable both checked by size and sha256, kept in Battuta's own folder that only
 * its user can write, and checked again before each use.
 */
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const exe = Buffer.from('#!/bin/sh\necho opencode 9.9.9\n'.repeat(100));
const zip = zipOf([{ name: 'opencode', data: exe }]);
const tgz = tarGzOf([{ name: 'opencode', data: exe }]);
const release = (archive = zip, file = 'opencode-test.zip', bin = exe): BinaryRelease => ({
  id: 'opencode', version: '9.9.9', base: 'https://github.com/example/opencode/releases/download/v9.9.9',
  assets: { 'test-os': { file, size: archive.length, sha256: sha(archive), member: 'opencode', binarySize: bin.length, binarySha256: sha(bin) } },
});
const posix = process.platform !== 'win32';

function fakeFetch(body: Buffer) {
  const asked: string[] = [];
  const fetch = async (url: string) => { asked.push(url); return new Response(new Uint8Array(body), { status: 200, headers: { 'content-length': String(body.length) } }); };
  return { fetch, asked };
}

test('platforms: the release\'s own names, musl apart; an unknown one has none', () => {
  assert.equal(platformKey('darwin', 'arm64', false), 'darwin-arm64');
  assert.equal(platformKey('darwin', 'x64', false), 'darwin-x64');
  assert.equal(platformKey('linux', 'x64', false), 'linux-x64');
  assert.equal(platformKey('linux', 'x64', true), 'linux-x64-musl');
  assert.equal(platformKey('linux', 'arm64', true), 'linux-arm64-musl');
  assert.equal(platformKey('win32', 'x64', false), 'windows-x64');
  assert.equal(platformKey('win32', 'arm64', false), 'windows-arm64');
  assert.equal(platformKey('freebsd', 'x64', false), null);
  assert.equal(platformKey('linux', 'ia32', false), null);
});

test('OpenCode\'s manifest: one pinned version, each platform\'s archive and executable measured', () => {
  assert.match(OPENCODE_RELEASE.version, /^\d+\.\d+\.\d+$/);
  assert.equal(OPENCODE_RELEASE.base, `https://github.com/anomalyco/opencode/releases/download/v${OPENCODE_RELEASE.version}`);
  const keys = Object.keys(OPENCODE_RELEASE.assets).sort();
  assert.deepEqual(keys, ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-arm64-musl', 'linux-x64', 'linux-x64-musl', 'windows-arm64', 'windows-x64']);
  for (const [k, a] of Object.entries(OPENCODE_RELEASE.assets)) {
    assert.match(a!.sha256, /^[0-9a-f]{64}$/, k);
    assert.match(a!.binarySha256, /^[0-9a-f]{64}$/, k);
    assert.ok(a!.size > 10_000_000 && a!.binarySize > a!.size, k);
    assert.equal(a!.member, k.startsWith('windows') ? 'opencode.exe' : 'opencode', k);
    assert.ok(a!.file.endsWith(k.startsWith('linux') ? '.tar.gz' : '.zip'), k);
  }
});

test('the first use downloads and checks it; the next ones use it without downloading; two at once download once', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const f = fakeFetch(zip);
    const states: string[] = [];
    const b = new AssistantBinary({ home: dir, release: release(), platform: 'test-os', fetch: f.fetch, onChange: (s) => states.push(s.state) });
    assert.equal(b.status().state, 'absent');
    const [p1, p2] = await Promise.all([b.ensure(), b.ensure()]);
    assert.equal(p1, p2);
    assert.equal(p1, join(dir, 'assistants', 'opencode', '9.9.9', 'opencode'));
    assert.deepEqual(f.asked, ['https://github.com/example/opencode/releases/download/v9.9.9/opencode-test.zip']);
    assert.ok((await readFile(p1)).equals(exe));
    if (posix) {
      assert.equal((await stat(p1)).mode & 0o777, 0o700);
      for (const d of [join(dir, 'assistants'), join(dir, 'assistants', 'opencode'), join(dir, 'assistants', 'opencode', '9.9.9')]) assert.equal((await stat(d)).mode & 0o777, 0o700, d);
    }
    assert.deepEqual(await readdir(join(dir, 'assistants', 'opencode', '9.9.9')), ['opencode'], 'no archive nor half file left');
    assert.deepEqual(states, ['downloading', 'ready']);
    assert.equal(await b.ensure(), p1);
    const again = new AssistantBinary({ home: dir, release: release(), platform: 'test-os', fetch: f.fetch });
    assert.equal(await again.ensure(), p1, 'a restart checks it and downloads nothing');
    assert.equal(f.asked.length, 1);
  } finally { await cleanup(); }
});

test('while it downloads, its state says the bytes received of the total; listeners hear only the changes of state', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    let push!: (b: Uint8Array | null) => void;
    const body = new ReadableStream<Uint8Array>({ start(c) { push = (b) => { if (b) c.enqueue(b); else c.close(); }; } });
    const fetch = async () => new Response(body, { status: 200, headers: { 'content-length': String(zip.length) } });
    const states: string[] = [];
    const b = new AssistantBinary({ home: dir, release: release(), platform: 'test-os', fetch, onChange: (s) => states.push(s.state) });
    const bytes = () => { const s = b.status(); return s.state === 'downloading' ? s : null; };
    const done = b.ensure();
    await until(() => bytes()?.total === zip.length, 'the total once the download begins');
    assert.equal(bytes()?.received, 0);
    const half = Math.floor(zip.length / 2);
    push(new Uint8Array(zip.subarray(0, half)));
    await until(() => bytes()?.received === half, 'half of it received');
    push(new Uint8Array(zip.subarray(half)));
    push(null);
    await done;
    assert.equal(b.status().state, 'ready');
    assert.deepEqual(states, ['downloading', 'ready'], 'each chunk is not a change of state');
  } finally { await cleanup(); }
});

test('a tar.gz (Linux) the same way', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const b = new AssistantBinary({ home: dir, release: release(tgz, 'opencode-test.tar.gz'), platform: 'test-os', fetch: fakeFetch(tgz).fetch });
    assert.ok((await readFile(await b.ensure())).equals(exe));
  } finally { await cleanup(); }
});

test('an archive that is not the manifest\'s, or whose executable is not: failed, said why, nothing kept', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const other = zipOf([{ name: 'opencode', data: Buffer.from('evil') }]);
    const b = new AssistantBinary({ home: dir, release: release(), platform: 'test-os', fetch: fakeFetch(other).fetch });
    await assert.rejects(b.ensure());
    const s = b.status();
    assert.equal(s.state, 'failed');
    assert.equal(s.state === 'failed' && s.reason, 'damaged');
    assert.deepEqual(await readdir(join(dir, 'assistants', 'opencode', '9.9.9')), []);
    // The archive is the manifest's but the executable inside is not.
    const r = release(zip, 'opencode-test.zip', Buffer.from('another'));
    const c = new AssistantBinary({ home: dir, release: r, platform: 'test-os', fetch: fakeFetch(zip).fetch });
    await assert.rejects(c.ensure(), /sha256|size/);
    assert.deepEqual(await readdir(join(dir, 'assistants', 'opencode', '9.9.9')), []);
  } finally { await cleanup(); }
});

test('a platform the release has no program for: unsupported, nothing downloaded', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const f = fakeFetch(zip);
    const b = new AssistantBinary({ home: dir, release: release(), platform: null, fetch: f.fetch });
    assert.equal(b.status().state, 'unsupported');
    await assert.rejects(b.ensure(), /unsupported/);
    assert.equal(f.asked.length, 0);
  } finally { await cleanup(); }
});

test('its folder must be Battuta\'s own: one others can write, or a link, is not used', { skip: !posix }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    await mkdir(join(dir, 'assistants', 'opencode'), { recursive: true, mode: 0o700 });
    await chmod(join(dir, 'assistants', 'opencode'), 0o777);
    const f = fakeFetch(zip);
    const b = new AssistantBinary({ home: dir, release: release(), platform: 'test-os', fetch: f.fetch });
    await assert.rejects(b.ensure(), /folder/);
    assert.equal((b.status() as { reason?: string }).reason, 'folder');
    assert.equal(f.asked.length, 0, 'nothing downloaded into it');
  } finally { await cleanup(); }
  const linked = await tempDir();
  try {
    await mkdir(join(linked.dir, 'elsewhere'), { mode: 0o700 });
    await mkdir(join(linked.dir, 'assistants'), { mode: 0o700 });
    await symlink(join(linked.dir, 'elsewhere'), join(linked.dir, 'assistants', 'opencode'));
    const b = new AssistantBinary({ home: linked.dir, release: release(), platform: 'test-os', fetch: fakeFetch(zip).fetch });
    await assert.rejects(b.ensure(), /folder/);
    // Nor does the sweep follow the link: what is there stays.
    await mkdir(join(linked.dir, 'elsewhere', '1.0.0'), { mode: 0o700 });
    await b.sweep();
    assert.deepEqual(await readdir(join(linked.dir, 'elsewhere')), ['1.0.0']);
  } finally { await linked.cleanup(); }
  // The server's folder itself, when others can write it: someone could swap what is under it.
  const open = await tempDir();
  try {
    await chmod(open.dir, 0o777);
    const b = new AssistantBinary({ home: open.dir, release: release(), platform: 'test-os', fetch: fakeFetch(zip).fetch });
    await assert.rejects(b.ensure(), /folder/);
  } finally { await chmod(open.dir, 0o700); await open.cleanup(); }
});

test('an executable it cannot read, or a folder in its place: downloaded again, not stuck', { skip: !posix }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const f = fakeFetch(zip);
    const b = new AssistantBinary({ home: dir, release: release(), platform: 'test-os', fetch: f.fetch });
    const p = await b.ensure();
    await chmod(p, 0o300);
    const again = new AssistantBinary({ home: dir, release: release(), platform: 'test-os', fetch: f.fetch });
    assert.ok((await readFile(await again.ensure())).equals(exe));
    await rm(p);
    await mkdir(p, { mode: 0o700 });
    await writeFile(join(p, 'x'), 'x');
    assert.ok((await readFile(await again.ensure())).equals(exe));
    assert.equal(f.asked.length, 3);
  } finally { await cleanup(); }
});

test('an executable changed, replaced by a link, or opened up after it was checked: downloaded again before use', { skip: !posix }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const f = fakeFetch(zip);
    const p = await new AssistantBinary({ home: dir, release: release(), platform: 'test-os', fetch: f.fetch }).ensure();
    await writeFile(p, Buffer.concat([exe.subarray(0, exe.length - 1), Buffer.from('X')]));
    const b = new AssistantBinary({ home: dir, release: release(), platform: 'test-os', fetch: f.fetch });
    assert.ok((await readFile(await b.ensure())).equals(exe), 'changed: downloaded again');
    assert.equal(f.asked.length, 2);
    // The same process that checked it: a change since is seen too (size, time and inode).
    await writeFile(p, exe.subarray(1));
    await b.ensure();
    assert.equal(f.asked.length, 3);
    await chmod(p, 0o777);
    await b.ensure();
    assert.equal(f.asked.length, 4, 'writable by others: not used');
    assert.equal((await stat(p)).mode & 0o777, 0o700);
  } finally { await cleanup(); }
});

test('sweep: half downloads and other versions go; nothing else is touched', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const base = join(dir, 'assistants', 'opencode');
    await mkdir(join(base, '9.9.9'), { recursive: true, mode: 0o700 });
    await mkdir(join(base, '1.0.0'), { mode: 0o700 });
    await writeFile(join(base, '1.0.0', 'opencode'), 'old');
    await writeFile(join(base, '9.9.9', '.dl-abc.part'), 'half');
    await writeFile(join(base, 'notes.txt'), 'someone\'s');
    const b = new AssistantBinary({ home: dir, release: release(), platform: 'test-os', fetch: fakeFetch(zip).fetch });
    await b.sweep();
    assert.deepEqual((await readdir(base)).sort(), ['9.9.9', 'notes.txt']);
    assert.deepEqual(await readdir(join(base, '9.9.9')), []);
  } finally { await cleanup(); }
});

test('a server folder that is a link to Battuta\'s own (moved to another disk) works', { skip: !posix }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    await mkdir(join(dir, 'disk'), { mode: 0o700 });
    await symlink(join(dir, 'disk'), join(dir, 'home'));
    const b = new AssistantBinary({ home: join(dir, 'home'), release: release(), platform: 'test-os', fetch: fakeFetch(zip).fetch });
    assert.ok((await readFile(await b.ensure())).equals(exe));
  } finally { await cleanup(); }
});

test('after a restart, a program already there and whole is «ready» without downloading anything', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const f = fakeFetch(zip);
    await new AssistantBinary({ home: dir, release: release(), platform: 'test-os', fetch: f.fetch }).ensure();
    const again = new AssistantBinary({ home: dir, release: release(), platform: 'test-os', fetch: f.fetch });
    assert.equal(again.status().state, 'absent');
    await again.peek();
    assert.equal(again.status().state, 'ready');
    assert.equal(f.asked.length, 1, 'nothing downloaded again');
    const none = await tempDir();
    try {
      const empty = new AssistantBinary({ home: none.dir, release: release(), platform: 'test-os', fetch: f.fetch });
      await empty.peek();
      assert.equal(empty.status().state, 'absent', 'nothing there: still absent, and nothing downloaded');
      assert.equal(f.asked.length, 1);
    } finally { await none.cleanup(); }
  } finally { await cleanup(); }
});
